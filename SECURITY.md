# Security

Chess Room is a portfolio project, not a production service. The live site,
<https://chess-room-vudp.onrender.com>, runs on a free server. Please do not load-test it.

If you find a vulnerability, please report it privately through
[GitHub security advisories](https://github.com/kevinplaza-dev/chess-app/security/advisories/new)
rather than opening a public issue.

This file describes the protections in the code today. The Phase 14 review
that produced most of them is in [`docs/PHASE14.md`](docs/PHASE14.md); the
Phase 15 hardening and abuse measurements are in
[`docs/PHASE15.md`](docs/PHASE15.md).

## Threat model summary

**Assets.** Account credentials and sessions, ratings and the leaderboard,
private game history and imports, chat, spectator links, avatars, the JWT
signing key and database credentials, and the availability of live games.

**Actors.** Anonymous visitors, signed-in players (including someone with
several accounts), spectators holding a watch link, scripted clients that
skip the frontend, and anyone who can read the public repository.

**Trust boundaries.**

| Boundary | What crosses it | What is trusted |
| --- | --- | --- |
| Browser to nginx | Static files, `/api` requests, WebSocket upgrades | Nothing from the browser. nginx caps body sizes and times and sets the security headers. |
| nginx to API | Proxied HTTP and WebSockets with `X-Forwarded-For` | The header only when the peer is listed in `TRUSTED_PROXY_IPS`. |
| API (HTTP) | JSON bodies, multipart avatars, PGN text | Every body is size-capped. JSON bodies are parsed by strict schemas (`extra="forbid"`). Authorisation is checked per route. |
| API (WebSocket) | Auth frame, then game frames | Origin, token and session are checked, and that the user plays in the game or holds its watch key, before any write. |
| API to PostgreSQL | Parameterised queries | The database enforces CHECK constraints on stored values. Rate-limit keys are HMAC hashes, never raw addresses or emails. |
| CI | Pull requests, the dependency locks | Workflows have `contents: read`, use no secrets, and checkouts do not keep the token. |

## Authentication and sessions

- **Access tokens** are HS256 JWTs with `iss`, `aud`, `sub`, `sid`, `jti`,
  `token_type`, `exp`, `iat` and `nbf` all required. The algorithm is pinned
  on encode and decode, so `alg: none` is refused. They live 300 s by
  default (`ACCESS_TOKEN_SECONDS`, at most 900) and are kept in memory only.
  Every request rechecks the token's session family (defined below), so
  logout and revocation take effect at once.
- **Refresh tokens** sit in an HttpOnly, `SameSite=Lax`, `Path=/` cookie with
  no `Domain`. In production it is `Secure` and named `__Host-chess_refresh`.
  A session family is one sign-in and every refresh token rotated from it.
  Each refresh rotates the token. Presenting a used or revoked refresh token
  revokes the whole family. Sign-in and registration always start a new
  family. Signing in deletes that user's expired refresh rows.
- **CSRF.** Register, login, refresh and logout need an exact allowed
  `Origin` and an `X-CSRF-Token` header. The client gets the token from
  `GET /auth/csrf` just before each of these requests. It is a timestamp, a
  nonce and an HMAC over them and the hash of the refresh cookie the request
  carried (an empty value before any cookie exists, as at register and
  login). It is valid for one hour and only with that same cookie. Every
  other route uses the `Authorization` header only.
- **Passwords** are 1 to 72 UTF-8 bytes with no NUL character (72 bytes is
  all bcrypt reads), and registration also needs at least 12 characters. The server enforces the rule
  (422) and the form checks bytes before sending. The field has no
  `maxLength`, so a pasted password is never cut short without a message.
  Hashing is bcrypt with at least 12 rounds outside tests.
- **Login limits.** Three buckets, all counted before the account lookup:
  per address (`login`), per address and email (`email-address`) and per
  email across all addresses (`email`). The numbers are in the Rate limits
  table. Once `TRUSTED_PROXY_IPS` is set, the pair bucket means one address
  cannot lock the owner out, and the per-email bucket caps guessing spread
  over many addresses. Until then every client shares one address, so the
  pair bucket acts as a per-email limit and one sender can lock an account
  out for its window. A failed login gives one generic message, and an
  unknown email still runs bcrypt against a dummy hash.

## Client addresses and proxies

Per-address limits use `client_address()` in
`backend/app/api/dependencies.py`.

- **Default (`TRUSTED_PROXY_IPS` unset, empty or `[]`).** The address is the TCP
  peer, and forwarding headers are ignored. Behind nginx or a hosting proxy
  every visitor then shares one address, so each per-address limit is a
  site-wide budget. This is why `public-read` is 600 per minute.
- **`TRUSTED_PROXY_IPS`** is a JSON list of IPs or CIDR networks. When the
  peer is listed, uvicorn's `ProxyHeadersMiddleware` walks
  `X-Forwarded-For` from the right and takes the first address that is not
  listed. Values a client puts on the left are ignored. Entries are
  validated at startup; `*`, hostnames, networks with host bits set and
  `/0` are refused. nginx appends
  its peer with `$proxy_add_x_forwarded_for`. List every proxy hop between
  the visitor and the API, and nothing else. When trust is set, the API
  must be reachable only through those proxies: do not publish its port.
- **On one Docker host (compose)**, list nginx's exact container address,
  not the bridge network: a network would also trust every other container
  and the bridge gateway, which is where a host-published API port arrives
  from.
- **Behind Render, paid two-service layout (unverified, never deployed).** The
  intended chain is visitor, Cloudflare, Render's load balancer, nginx, then
  the API as a private service.
  Render's docs do not describe the header layout or address ranges; the
  layout used here comes from public reports and has not been checked on a
  real deploy. Private addresses change between deploys, so an exact nginx
  address cannot be listed. The value the tests model is `10.0.0.0/8` plus
  every Cloudflare range from <https://www.cloudflare.com/ips/>
  (`backend/tests/integration/test_render_proxy_chain.py`). Trusting
  `10.0.0.0/8` alone is a trap: the key becomes the Cloudflare edge, which
  many visitors share. Trusting the Cloudflare ranges has its own limit
  (see Known limits). The [deploy guide](docs/DEPLOY.md#7-confirm-the-proxy-chain-then-set-trusted_proxy_ips)
  checks the chain with a forged `X-Forwarded-For` before the value is set;
  until someone runs that check on a real deploy, the layout stays
  unconfirmed.
- **Behind Render, live site (checked).** The free layout runs nginx and the
  API in one container. On 20 Dec 2026 a request with a forged
  `X-Forwarded-For` showed the chain: the forged value, the real client, a
  Cloudflare address, a `10.x.x.x` address. nginx's peer and the API's peer are
  both `127.0.0.1`. `TRUSTED_PROXY_IPS` is therefore set to `127.0.0.1`,
  `10.0.0.0/8` and Cloudflare's ranges in
  [`deploy/render-free/render.yaml`](deploy/render-free/render.yaml); the API
  then keyed on the real client and ignored the forged value
  ([details](docs/DEPLOY_FREE.md#trusted-proxies)).
- **IPv6.** An IPv6 client counts as its /64, so rotating addresses inside
  one allocation does not reset a limit. An IPv4-mapped IPv6 address counts
  as the IPv4 address.
- uvicorn runs with `--no-proxy-headers` (so its own `FORWARDED_ALLOW_IPS`
  default never applies) and `--no-server-header`.

## Rate limits

The live site sets `TRUSTED_PROXY_IPS`, so a limit keyed by address counts per
visitor. In a deployment behind a proxy that leaves it empty, every such limit
below, and the unauthenticated socket cap, is one budget shared by the whole
site (see Known limits).

Limits are stored in PostgreSQL (`auth_throttles`), keyed by an HMAC of the
bucket and identifier, and use a fixed window. A refusal is 429 with
`Retry-After`. "Address" means `client_address()` above.

| Bucket | Key | Limit | Window |
| --- | --- | --- | --- |
| `register` | address | `REGISTER_RATE_LIMIT_PER_HOUR` (10; production refuses more) | 1 hour |
| `login` | address | 30 | 60 s |
| `email-address` | address and email | 10 | 5 min |
| `email` | email | 100 | 15 min |
| `refresh` | address | 120 | 60 s |
| `board` (practice positions) | address | 120 | 60 s |
| `create-game` (rooms, computer games, rematches) | user | 10 | 1 hour |
| `game-ticket` | user | 60 | 60 s |
| `ws-open` (game and watch sockets) | address | 60 | 60 s |
| `ws-message` | user | 120 frames | 60 s |
| `chat` | user | 5 | 10 s (also 60 per game) |
| `game-action` (draw, rematch, watch-link changes) | user | 20 | 60 s |
| `matchmaking` | user | 90 | 60 s |
| `pgn-user` | user | 5 | 60 s |
| `pgn-ip` | address | 20 | 60 s |
| `pgn-day` (stored imports only) | user | 50 | 24 hours |
| `avatar-user` (uploads, rejected ones count) | user | 10 | 1 hour |
| `avatar-remove` | user | 30 | 1 hour |
| `public-read` (leaderboard, profiles, rating history) | address | 600 | 60 s |

Not limited: the avatar download, `GET /auth/me`, `GET /auth/csrf`, logout,
history reads and health checks. Each is a cheap indexed read or needs a
valid session.

## WebSockets

- **First-frame auth.** The token is sent in the first frame within 5 s,
  never in the URL. That frame is at most 5,000 characters and must be
  exactly `{"type": "auth", ...}` with the expected string fields, or the
  socket closes with 1008. The game page gets the token for that frame from
  `GET /games/{id}/ticket` just before it connects. The route answers 404
  unless the caller plays in that game, and returns the access token the
  request carried, so the client's usual refresh on a 401 hands the socket a
  current token. It is not a one-use ticket and grants nothing the caller
  did not already hold. The watch page sends its in-memory token directly.
- **Origin check.** Both sockets refuse a missing `Origin` or one not in
  `CORS_ORIGINS` before accepting. Production origins must be HTTPS.
- **Connection caps.** Every cap is counted in memory per API process: 128
  sockets, 4 per user (player and watch sockets together), 64 spectator
  sockets, and 8 unauthenticated sockets per address. The Dockerfile runs
  one uvicorn process; with more, each keeps its own counts. Over a cap the
  socket closes with 1013.
- **Computer searches.** Each API process runs at most 8 pending computer
  searches, and at most 2 for games of one user. A refused turn waits and is
  retried on that game's next 5 s sync.
- **Frame limits.** uvicorn caps frames at 8 KiB with a queue of 8. Game
  frames over 1,024 bytes close the socket. A later frame that fails
  validation gets an `invalid` error frame and the socket stays open.
  Spectators may send nothing after auth.
- **Flood limit.** More than 120 frames a minute from one user gets an
  error frame with code `rate_limited`, then a 1008 close.
- **After the flag.** A move sent after the player's clock ran out gets an
  error frame with code `ended` for that `request_id`, then the final state.
  The flag wins and the move is not stored.
- **Live revocation.** The session is rechecked at least every 5 s and
  before every write. Logout, refresh-token reuse, family expiry or a
  deactivated account close the socket with 4401.

## Fair play limits

- **Repeat pairs.** The rated queue does not pair two accounts that already
  have `REPEAT_PAIR_LIMIT` (3) rated games together, in either colour,
  created within `REPEAT_PAIR_WINDOW_HOURS` (24). Each can still be paired
  with anyone else. Private rooms and rematches are unrated and unlimited.
- **Abort cooldown.** In a new timed game each side has 30 s to make its
  first move (the first-move window, `FIRST_MOVE_WINDOW` in
  `backend/app/services/clocks.py`); if either side misses it, the game
  aborts. A rated queue game aborted this way records who caused it in
  `games.aborted_by`: the side to move. Resigning before both first moves
  are made also aborts the game (a resign-abort). Then it is the resigner
  only when it was their turn; resigning while the opponent stalls blames
  nobody. After `ABORT_LIMIT` (3) aborts blamed on that player in games
  created within the last `ABORT_WINDOW_MINUTES` (15),
  starting a new rated search answers 429 with `Retry-After` until the oldest
  of those games leaves the window.

## HTTP headers and CSP

nginx (`frontend/security-headers.conf`) adds these to every response:

- `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`
- `Strict-Transport-Security: max-age=31536000`
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`,
  `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`

The built app needs no inline script, eval or inline style: zod runs in
jitless mode and fonts are always separate files. `data:` images are the
small piece SVGs Vite inlines; `blob:` is the avatar preview.
`server_tokens` is off.

The API (`backend/app/middleware.py`) also sets headers itself, so a client
that reaches it without nginx still gets them. It adds `nosniff`, `Referrer-Policy`,
`X-Frame-Options: DENY` and, under `/api/v1/`, `Content-Security-Policy:
default-src 'none'; frame-ancestors 'none'` unless the route sets its own,
plus `Cache-Control: no-store` unless the route sets its own. Unhandled
exceptions get the same headers on their 500 (a catch-all handler in
`backend/app/main.py`). nginx hides the API's copies of the three headers
it also sends, so each is sent once; the API's stricter CSP is kept
alongside nginx's, and browsers enforce both. nginx gzips static files but
not `/api` responses, which can mix secrets such as the CSRF token with
attacker-chosen input (BREACH). POST bodies are
capped per path (16 KiB by default, 512 KiB for PGN import, the avatar limit
plus 64 KiB for uploads) with a read timeout.

## Production config checks

Each check below applies only with `APP_ENV=production` unless it says
otherwise. The production stage of `backend/Dockerfile` sets
`APP_ENV=production`, so the image runs these checks even when the deploy
forgets the variable; an explicit `APP_ENV` still overrides it. Outside
that image (`uvicorn` run by hand, compose's development target) the
default is `development`, which skips the checks, serves `/docs` and sends
the refresh cookie without `Secure`. The [deploy guide](docs/DEPLOY.md) sets `APP_ENV`
explicitly anyway.

The API refuses to start when any of these holds:

- `JWT_SECRET` contains `e2e-only`, `test-only` or `never-use`. Every key
  published in this repository (compose, CI, tests) carries one of them, except
  the throwaway key in `scripts/nginx_redeploy_check.sh`: that script runs the
  production image, which would refuse a marked key. Never use it elsewhere.
- `JWT_SECRET` is shorter than 32 bytes (every environment).
- any `CORS_ORIGINS` entry is not HTTPS. An entry that is not an exact
  origin is refused in every environment.
- `REGISTER_RATE_LIMIT_PER_HOUR` is above 10.
- `BCRYPT_ROUNDS` is below 12 (every environment except `test`).
- a `TRUSTED_PROXY_IPS` entry is not an IP or network, or trusts everything
  (every environment).

Production also serves no `/docs`, `/redoc` or `/openapi.json`, and the
refresh cookie becomes `Secure` with the `__Host-` prefix.

## Supply chain

- `.github/workflows/security.yml` runs on pushes to `main`, pull requests,
  manual runs and weekly: `pip-audit --strict` on `backend/requirements.lock` and
  `backend/requirements-dev.lock`,
  `npm audit --audit-level=high` (dev dependencies included, because the
  Vite dev server listens on all interfaces in compose), and gitleaks
  v8.30.1, pinned by digest, over the full history.
- `.github/dependabot.yml` checks pip, npm, GitHub Actions and Docker base
  images weekly, one grouped update per ecosystem.
- Every GitHub Action is pinned to a commit SHA, with the version tag in a
  comment.
- Both pip locks carry a SHA-256 hash for every file PyPI publishes for
  each pin, and the Dockerfile, CI and `pip-audit` use `--require-hashes`.
  The `pip-audit` tool itself is pinned by version in `security.yml`, not
  by hash.
- Licences: the piece-set licence and attribution files are copied into the
  build at `/licenses/pieces-<set>.txt` and linked from the Appearance page, next to
  the Manrope and Phosphor notices. A test fails if a copy is missing or
  differs from its source.

## Avatar uploads

Avatars are the only user-supplied files the server stores. They are handled
as untrusted input (see [`docs/PHASE12.md`](docs/PHASE12.md) for details):

- **Type from magic bytes only.** PNG, JPEG, WebP and GIF are accepted by
  their first bytes. The uploaded `Content-Type` and filename are ignored.
  Pillow is pinned to the one sniffed decoder. SVG and every other format are
  refused with 415.
- **Limits before decoding.** Upload size is capped at `AVATAR_MAX_BYTES`
  (2 MiB by default), with the whole request body capped by the API middleware
  (limit + 64 KiB, 30 s) and by nginx (3 MiB, 30 s). Pixel dimensions are read
  from the header and must be 32 to 2048 per side and at most 2048 x 2048
  pixels (4,194,304) before any pixel is decoded; Pillow's decompression-bomb
  check is a second guard. JPEGs with more than 32 scans are refused before
  decoding. This stops progressive-JPEG "scan bombs": thousands of tiny
  scans, each of which makes the decoder walk the whole image again.
- **Sign-in and rate limit before parsing.** The upload route authenticates
  and charges the rate limit before it parses the multipart body, and then
  accepts one file part and one small field (`request.form(max_files=1,
  max_fields=1, max_part_size=1024)`). Anonymous or throttled requests never
  reach the multipart parser or write a temporary file.
- **Re-encoded, metadata stripped.** The first frame is cropped and resized to
  256 x 256 and saved as a fresh WebP. EXIF (including GPS), ICC, XMP and
  comments are dropped. The original bytes are never stored or served. A
  database CHECK caps the stored image at 256 KiB.
- **Served safely.** Avatar responses carry `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox` and
  `Content-Disposition: inline; filename="avatar.webp"`. The `ETag` is the
  hash of the bytes actually sent, and upload and delete lock the user row,
  so a cached `?v=` URL always matches its picture. A 304 or 404 is answered
  from the stored version key (`users.avatar_key`) without reading the image.
- **Private caching.** The current `?v=` URL is
  `private, max-age=31536000, immutable`; any other URL is
  `private, no-cache`. Shared caches (a CDN or proxy) must not store an
  avatar, so none can keep serving it after the owner removes it. After a
  removal every avatar URL answers 404 with `no-store`. A viewer's own
  browser may still hold a copy it already loaded, and anyone who saved the
  picture keeps it.
- **Rate and work limits.** Uploads and removals have separate buckets
  (`avatar-user` and `avatar-remove` in the Rate limits table), so a spent
  upload budget never blocks removing a picture. One image decodes at a time per API process, off the
  event loop. The download has no rate limit on purpose: without
  `TRUSTED_PROXY_IPS` a per-address limit would be one site-wide budget, and
  a few leaderboard pages of avatars would then fail for everyone. A
  download is cheap (304 and 404 come from the stored key) and the browser
  caches it.

## Known limits

- **An empty `TRUSTED_PROXY_IPS` behind a proxy.** The live site sets it. In a
  deployment that does not, every per-address limit is a site-wide
  budget. Then 10 wrong guesses by anyone lock an email out of new sign-ins for up to 5 minutes,
  and 30 sign-in attempts a minute by anyone block every sign-in on the
  site (both reproduced in Phase 15).
- **Socket opens are then one site-wide budget too.** While
  `TRUSTED_PROXY_IPS=[]`, every socket open comes from nginx's address, so
  the whole site gets 60 game and watch socket opens per minute and 8
  unauthenticated handshakes at once (checked locally through nginx:
  opens 1 to 60 accepted, 61 to 65 refused with 403). An API deploy closes
  every socket at once (code 1012), so with more than about 60 open games
  some reconnects are refused for up to a minute; the client retries with
  backoff. Setting `TRUSTED_PROXY_IPS` ([deploy guide](docs/DEPLOY.md#7-confirm-the-proxy-chain-then-set-trusted_proxy_ips) step 7) fixes it.
- **Trusting Cloudflare's ranges trusts Cloudflare Workers.** Anyone can
  run a Worker that fetches the site with a forged `X-Forwarded-For`;
  Cloudflare then appends the Worker's address, which is inside a trusted
  range, so the API keys the request on the forged value. With the
  Cloudflare ranges trusted, one person can therefore act as many
  addresses, which weakens every per-address limit, including the
  private-room and login-lockout numbers below. The per-email login cap still holds. Having
  nginx take `CF-Connecting-IP` instead would avoid this; it is a proposal
  that needs the real chain confirmed first (see `docs/PHASE15.md`).
- **`APP_ENV` outside the Docker image.** The production image sets
  `APP_ENV=production`; any other way of running the API defaults to
  `development` and skips every production-only check.
- **Socket slots can be held open.** Socket caps are per process: 128 in
  total, 4 per account, 64 spectators. Nothing caps signed-in sockets per
  address and an idle socket that answers heartbeats stays open (computer games
  are untimed). About 32 accounts holding 4 silent sockets each fill every slot
  until they disconnect, and new game or watch sockets get 1013; a rated player
  who drops then may not get back in before the 60 s grace. Pending
  unauthenticated handshakes also count. Not fixed in this release; watch the
  socket counts after deploy (final review SA-1).
- **Private room spam.** Anyone can open an unrated room against any active
  username: 10 per hour per creator, nothing per target, and with fresh
  accounts about 90 per hour from one address (registration allows 10
  accounts per address per hour). The target is not notified, and their
  ratings, rated search and public profile are unaffected, but each room
  aborts after the first-move window and appears in their private history.
- **Per-email lockout by many addresses.** Even with trust set, addresses
  working together can fill the 100 per 15 minutes per-email bucket: 4
  addresses lock the owner out of new sign-ins for about the last third of
  each window, and about 10 lock them out for the whole window. Sessions
  that are already signed in keep working, because refresh is not keyed by
  email. The same bucket caps guessing at 400 per hour per account however
  many addresses are used. Removing the limit would allow unbounded
  distributed guessing.
- **Repeat-pair farming with many accounts** is bounded to 3 rated games a
  day per pair, not prevented.
- **No password-change or "sign out everywhere" endpoint.** If one is added
  it must revoke the session family so open sockets close.
- **One signing key.** `JWT_SECRET` signs access and refresh tokens and
  has no key ID, so rotating it signs everyone out.
- **Logins share the bcrypt slots.** Every login and sign-up runs bcrypt in
  a small fixed number of slots per API process
  (`backend/app/services/security.py`). One check at 12 rounds takes about
  0.3 s of a full CPU core, but about 3 s on the live site's tenth of a CPU
  (measured locally with that limit). There, a handful of sign-ins at the same
  moment is enough to push some past the client's 10 s timeout, and one address
  can send that many within its limit. Design decision: weaker hashes would be
  worse.
- **Sign-up reveals taken names.** `POST /auth/register` answers 409 for a
  taken email or username, so it shows that an account exists. Accepted
  product choice; the register rate limit bounds how fast anyone can probe.
