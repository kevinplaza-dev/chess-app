# Architecture

How Chess Room runs, checked against the code in Phase 16 and again in the final review. Paths are
relative to the repository root. For the security reasoning behind each piece, see
[SECURITY.md](../SECURITY.md).

## Runtime components

One FastAPI process does everything server-side: REST routers, the two WebSocket endpoints, two
background tasks started in its lifespan (the `LISTEN` connection and the clock worker,
`backend/app/main.py`), and one computer-player worker process that starts with the API. PostgreSQL holds all
state, including rate-limit counters, and carries the wakeups between processes. There is no
Redis, queue or separate worker service.

```mermaid
flowchart LR
    browser["Browser: React SPA (frontend/src)"]
    subgraph front ["Front door (one of)"]
        nginx["nginx production image: static SPA, proxies /api/ (frontend/nginx.conf.template)"]
        vite["Vite dev server: proxies /api with ws: true (frontend/vite.config.ts)"]
    end
    subgraph apiProcess ["FastAPI process (backend/app/main.py)"]
        rest["REST routers /api/v1/* (backend/app/api)"]
        gameWs["Game socket /api/v1/games/{id}/ws"]
        watchWs["Watch socket /api/v1/games/{id}/watch"]
        clock["Clock worker, every 0.5 s (services/clocks.py)"]
        computer["Computer player: 1-process search pool, started with the API (services/computer.py)"]
        listener["Notification listener: LISTEN chess_games (services/notifications.py)"]
    end
    pg[("PostgreSQL 17: tables, auth_throttles rate limits, clock_timestamp()")]

    browser -->|"HTTPS / WSS, same origin"| nginx
    browser -->|"HTTP / WS in development"| vite
    nginx --> rest
    nginx --> gameWs
    nginx --> watchWs
    vite --> rest
    vite --> gameWs
    vite --> watchWs
    rest -->|"SQL"| pg
    gameWs -->|"SQL, row locks, pg_notify"| pg
    watchWs -->|"SQL"| pg
    clock -->|"flags, forfeits, pg_notify"| pg
    computer -->|"commits engine move"| pg
    pg -.->|"NOTIFY chess_games"| listener
    listener -.->|"wakes subscribed sockets"| gameWs
    listener -.->|"wakes subscribed sockets"| watchWs
```

- **Browser SPA.** React 19 + React Router (`frontend/src/App.tsx`). Home, login and register are
  in the entry chunk; every other page is `React.lazy` and prefetched when the browser is idle.
  All API calls are same-origin `fetch('/api/v1/...')` (`frontend/src/api/client.ts`).
- **nginx** (`frontend/Dockerfile` target `production`, `nginxinc/nginx-unprivileged`, port
  `$PORT`, default 8080) serves `dist/` and proxies `/api/` to `$API_UPSTREAM` with WebSocket
  upgrade headers and `X-Forwarded-For`. It looks that name up again every 10 s (`resolver` plus
  `server ... resolve` in an `upstream` block), so a new API address is picked up without a restart. It caps request bodies (16 KiB; 512 KiB for PGN import;
  3 MiB for avatars), adds the security headers in `frontend/security-headers.conf`, and turns
  gzip off for API responses.
- **Vite** is the development front door (`compose.yaml` service `frontend`, `compose.e2e.yaml`
  service `frontend_e2e`), proxying `/api` to `API_PROXY_TARGET`.
- **REST routers** (`backend/app/api`): `auth`, `board` (practice-board validation), `games`
  (create, computer game, socket ticket), `matchmaking`, `history` (list, active games, PGN import/export),
  `watch` (spectator links), `avatars`, `leaderboard`, `players`.
- **Game socket** (`backend/app/api/games.py`, `game_socket`) carries moves, chat, draw, resign
  and rematch for the two players. **Watch socket** (`backend/app/api/watch.py`) is read-only
  for a signed-in spectator holding the game's watch key; spectators of one game share each
  state load after a commit (`shared_public_state`, a mitigation for large rooms; with 0-1
  spectators it saves nothing). Both share the handshake and slot
  limits in `backend/app/api/sockets.py` (128 sockets per process, 4 per user, 8 unauthenticated
  per address).
- **Clock worker** (`clock_worker` in `backend/app/services/clocks.py`) sweeps every 0.5 s:
  flags games whose time or first-move deadline passed, forfeits rated players who left
  (`sweep_forfeits`), and deletes stale presence rows. Rows are taken with `SKIP LOCKED`, so
  several API processes can sweep without double results. Each flagged or forfeited game gets
  its own savepoint, so one that fails is logged and left for the next sweep without holding
  back the others; any other error in a sweep is logged and the worker carries on.
- **Computer player** (`backend/app/services/computer.py`) runs the search in a
  `ProcessPoolExecutor` (1 spawned process at `nice` 10, started with the API, a 30 s timeout on every search, at most
  8 pending games and 2 per user) and commits the reply through the same `play()` as a human move. Hard is limited by
  time (1.5 s), so how deep it searches depends on the CPU. The worker shares the instance's
  CPU with the event loop: with the API limited to 0.5 CPU (a local `docker --cpus` test), live
  moves in other games took up to about 145 ms during a Hard search. Measurements are in
  [perf/ENGINE_AI.md](perf/ENGINE_AI.md).
- **Notifications** (`backend/app/services/notifications.py`): every state change runs
  `pg_notify('chess_games', <game id>)` inside its transaction, so it fires only on commit. A
  dedicated psycopg connection `LISTEN`s and sets an `asyncio.Event` for each socket subscribed
  to that game. The payload is only a game id; sockets reload committed state. After a listener
  reconnect every subscriber is woken to resync, and sockets also poll every 5 s.
- **Rate limits** (`backend/app/services/rate_limit.py`) are rows in `auth_throttles`, upserted
  with `INSERT ... ON CONFLICT`, keyed by an HMAC of scope plus user id or client address. The
  client address is the ASGI client after uvicorn's `ProxyHeadersMiddleware`, which honours
  `X-Forwarded-For` only from `TRUSTED_PROXY_IPS` (`backend/app/main.py`,
  `client_address` in `backend/app/api/dependencies.py`).
- **Chess engine** (`backend/app/chess`) is the project's own: move generation, rules and
  outcomes (`engine.py`), SAN (`notation.py`), PGN (`pgn.py`), and the computer search
  (`search.py`). No third-party chess library.

### Live layout: one free container

<https://chess-room-vudp.onrender.com> is a single free Render web service built from
[`deploy/render-free/Dockerfile`](../deploy/render-free/Dockerfile): nginx listens on `$PORT` and
proxies `/api/` to uvicorn on `127.0.0.1:8000` in the same container, with a free Render Postgres
beside it. `start.sh` runs the migrations, starts the API and opens nginx only once the API
answers. The service sleeps after 15 idle minutes. See [DEPLOY_FREE.md](DEPLOY_FREE.md).

```mermaid
flowchart LR
    visitor["Visitor browser"] -->|"HTTPS / WSS"| edge["Cloudflare and Render's proxy"]
    edge --> nginx
    subgraph box ["Free web service: one container"]
        nginx["nginx"] -->|"127.0.0.1:8000"| api["FastAPI and the computer worker"]
    end
    api -->|"DATABASE_URL"| db[("Render Postgres, free")]
```

### Paid layout: two services (not deployed)

The larger layout in the docs is a free nginx web service in front of a paid
private API service (plan `0.5c-512mb`, formerly called "starter"; see
[`render.yaml`](../render.yaml)). Nothing in this part has been deployed. Cloudflare in front of
Render comes from Render's [DDoS protection](https://render.com/docs/ddos-protection) page;
where TLS ends and the proxy header layout are unconfirmed (see [SECURITY.md](../SECURITY.md), "Client addresses and proxies").

```mermaid
flowchart LR
    visitor["Visitor browser"] -->|"HTTPS / WSS"| cf["Cloudflare (per Render docs)"]
    cf --> lb["Render load balancer (TLS ends here: unconfirmed)"]
    lb --> web["nginx web service, free plan (frontend/Dockerfile target production)"]
    web -->|"private network, API_UPSTREAM"| api["API private service, paid 0.5c-512mb (backend/Dockerfile target production)"]
    api -->|"DATABASE_URL"| db[("Render Postgres")]
```

- The backend `production` image sets `APP_ENV=production` itself (`backend/Dockerfile`), which
  turns on the `__Host-` Secure cookie, hides `/docs` and `/openapi.json`, and enables the
  production config checks in `backend/app/config.py`.
- Uvicorn runs with `--no-proxy-headers`; forwarded addresses are handled only by the
  middleware above. `TRUSTED_PROXY_IPS` choices for this chain are discussed in SECURITY.md and
  modelled in `backend/tests/integration/test_render_proxy_chain.py` and
  `backend/tests/test_render_proxy_sockets.py`.
- Migrations: locally the one-shot `migrate` service runs `alembic upgrade head` before the API
  starts (`compose.yaml`). On Render, `render.yaml` runs the same command as `chess-api`'s
  `preDeployCommand` (paid services only); not yet run on a real deploy.
- nginx re-resolves `API_UPSTREAM` every 10 s (`resolver` from `/etc/resolv.conf`,
  `server ... resolve`), so an API redeploy's new private address is picked up without
  restarting `chess-web`, and nginx starts even if the API's name does not exist yet. Checked
  locally with `scripts/nginx_redeploy_check.sh`; see [DEPLOY.md](DEPLOY.md).

[Editable version (FigJam)](https://www.figma.com/board/SPM8gr42p5aKbGfrpqAILK) of the
production layout, generated from the same components.

## A move, end to end

```mermaid
sequenceDiagram
    participant W as White's browser
    participant A as API: White's game socket
    participant P as PostgreSQL
    participant L as API: LISTEN connection
    participant S as API: Black's game socket
    participant B as Black's browser

    W->>A: GET /games/{id}/ticket (Bearer), returns access token
    W->>A: WS open, Origin checked, then first frame: auth + token
    A->>P: Validate session row, load and send state
    W->>A: move: version, request_id, uci
    A->>P: BEGIN, SELECT game FOR UPDATE, load moves
    A->>A: Same request_id: no-op. Wrong version or turn: error frame
    A->>A: Own engine: SAN, legality, outcome, claimable draw
    A->>P: clock_timestamp() for clocks, INSERT move, version+1 or finish, pg_notify
    A->>P: COMMIT
    P-->>L: NOTIFY chess_games, game id
    L-->>S: Set subscriber event
    S->>P: Reload committed state
    S-->>B: state frame
    A-->>W: state frame
```

- **Auth in the first frame.** The URL carries no credential. The player fetches its current
  access token from `GET /api/v1/games/{id}/ticket` (`frontend/src/pages/GamePage.tsx`,
  `backend/app/api/games.py`) and sends `{"type": "auth", "token": ...}` as the first frame
  within 5 s (`read_auth_frame`, `backend/app/api/sockets.py`;
  `frontend/src/api/gameSocket.ts`). The socket re-checks the session row before every write.
- **Versioned, idempotent moves.** `MoveMessage` requires `version`, a UUID `request_id` and a
  UCI string (`backend/app/api/games.py`). `play()` in `backend/app/services/games.py` treats a
  repeated `request_id` from the same player with the same move as already done, and rejects a
  stale `version` with 409.
- **Server-side validation.** The move is replayed and applied with `backend/app/chess` on a
  worker thread (`advance` in `play()`), using the per-process `EngineCache`
  (`backend/app/services/engine_cache.py`).
- **Database-time clocks.** Remaining time, increments and deadlines use PostgreSQL
  `clock_timestamp()` (`database_now` in `backend/app/services/clocks.py`), never the API host's
  clock, so several processes agree. Engine validation time is not charged to the opponent.
- **Delivery.** If both players are on the same process, the mover's handler also calls
  `notifications.notify()` directly after commit. Across processes the `LISTEN` connection does
  it.
- **The 100 ms check.** `backend/scripts/delivery_smoke.py` plays 30 random moves between two
  real sockets (optionally on two workers via `SMOKE_PEER_URL`) and asserts the slowest
  send-to-opponent-state time is under 100 ms. It is a local gate, not a CI step (shared runners
  are too noisy, per `.github/workflows/ci.yml`); it is run by hand. Its moves come from a fixed
  seed (`random.Random(17)`), so every run plays the same game. Recorded in the Phase 15
  verification run (in a 4-vCPU cloud container; `/mnt/project-files/phase15/VERIFICATION.md`
  rows 7b to 7d, outside the repository), 7 runs gave a maximum of 32.9 to 51.3 ms: e2e stack
  one worker 32.9, 34.1, 36.5 ms; two workers 33.4, 40.6 ms; development stack 51.3, 49.5 ms.
  The final review found the check sensitive to host CPU load (it also fails on the base code
  when the host is busy) and measured about 3 to 9.5 ms per spectator per move (4, 16 and 48
  spectators); see
  [perf/DATABASE_WEBSOCKET.md](perf/DATABASE_WEBSOCKET.md).

## Authentication

- **Access token**: a short-lived JWT (`ACCESS_TOKEN_SECONDS`, default 300) returned in the JSON
  body of login, register and refresh, kept only in memory (`frontend/src/auth/session.ts`) and
  sent as `Authorization: Bearer`. Every authenticated request re-checks the user and the
  refresh-session row in the database (`load_session_user`, `backend/app/api/dependencies.py`).
- **Refresh cookie**: `HttpOnly`, `SameSite=Lax`, `Path=/`; in production it is `Secure` and
  named `__Host-chess_refresh` (`chess_refresh` otherwise; `backend/app/config.py`). Lifetime
  `REFRESH_TOKEN_DAYS`, default 30. Each refresh consumes the presented token and issues a new
  one in the same family; presenting an already consumed token revokes the whole family
  (`refresh` in `backend/app/services/auth.py`).
- **CSRF**: only the four cookie-using endpoints (`register`, `login`, `refresh`, `logout`)
  need it (`require_csrf`). They check that `Origin` is in `CORS_ORIGINS` and that
  `X-CSRF-Token` is a token from `GET /api/v1/auth/csrf`: `timestamp.nonce.HMAC`, bound to the
  hash of the current refresh cookie and valid for one hour (`backend/app/services/security.py`).
  Other mutations authenticate by the Bearer header, which a cross-site page cannot set. The SPA
  fetches the CSRF token and sends the mutation inside one Web Lock so tabs do not race the
  cookie (`frontend/src/api/auth.ts`).
- **WebSockets** check `Origin` against `CORS_ORIGINS` before accepting, then authenticate with
  the first frame as above.

## Data model

Tables from `backend/app/db/models.py`; schema history in `backend/alembic/versions`
(`0001_initial` to `0010_rename_offensive_test_account`). Queries and their plans are reviewed in
[perf/DATABASE_WEBSOCKET.md](perf/DATABASE_WEBSOCKET.md).

| Table | Holds |
| --- | --- |
| `users` | Account, bcrypt password hash, avatar key, active flag |
| `user_avatars` | Processed avatar image bytes, one per user |
| `refresh_sessions` | One row per refresh token: family, token hash, expiry, consumed and revoked times |
| `user_ratings` | Rating and win/loss/draw counts per user and speed |
| `games` | Players or computer level, time control, current FEN, `version` and `activity_version`, clocks, deadlines, result, draw and rematch offers, watch-key hash |
| `moves` | Each ply: `client_request_id`, UCI, SAN, FEN after, both clocks |
| `game_messages` | In-game chat |
| `game_presence` | One row per live socket connection, `last_seen` refreshed every 10 s |
| `matchmaking_tickets` | Queue entries per time control |
| `rating_changes` | Before and after rating per rated game and player |
| `imported_games` | PGN imports with parsed headers and moves |
| `auth_throttles` | Rate-limit counters: key, attempts, window expiry |

## Tests and CI

| Suite | Location | Runs with |
| --- | --- | --- |
| Backend unit tests | `backend/tests/*.py` | `pytest` (testpaths in `backend/pyproject.toml`) |
| Backend integration tests (real PostgreSQL) | `backend/tests/integration` | same `pytest` run |
| Engine tests, perft | `backend/engine_tests` (`test_perft.py`) | depths 0 to 3 in the same `pytest` run; start position depth 5 = 4,865,609 in its own CI step on every run; the other deep trees only with `--runslow` (weekly `perft-slow` job) |
| Frontend unit and component tests | `frontend/src/test` | Vitest (`npm test`) |
| Browser tests | `frontend/e2e` | Playwright against `compose.e2e.yaml` |
| Network smokes | `backend/scripts/*_smoke.py` | run inside the e2e API container |
| Environment and deploy-config helpers | `scripts/test_*.py` | `python -m unittest discover -s scripts -p 'test_*.py'` |

`.github/workflows/ci.yml`:

- **backend**: PostgreSQL 17 service with a non-UTC timezone, `alembic upgrade head` and
  `alembic check`, Ruff, strict mypy, `pytest -q --cov`, start position perft depth 5, and
  the environment-helper tests in `scripts/`.
- **frontend**: `npm run test:coverage`, `npm run build` (typecheck and Vite build), bundle
  budget (`npm run size`), doc link check (`npm run docs:links`), e2e typecheck.
- **e2e**: starts `compose.e2e.yaml`, runs Playwright in Chromium, then the `wire`, `history`,
  `computer` and `matchmaking` smokes. `delivery_smoke.py` is deliberately left out.
- **nginx-image**: builds the production images. `scripts/free_image_check.sh` starts the one the
  live site runs and checks that the API answers as soon as the page does;
  `scripts/nginx_redeploy_check.sh` checks the two-service nginx.
- **perft-slow**: weekly or manual, `pytest engine_tests --runslow`.

`.github/workflows/security.yml`: `pip-audit` on both hashed lock files, `npm audit
--audit-level=high`, and a gitleaks scan of the full history. Actions in both workflows are
pinned to commit SHAs.
