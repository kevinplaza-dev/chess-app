# Environment variables

Every setting the app reads, where it is set, and what each environment
expects. The API settings come from `backend/app/config.py` (`Settings`);
this table lists every field there. Deployment steps are in
[DEPLOY_FREE.md](DEPLOY_FREE.md) (the live site) and [DEPLOY.md](DEPLOY.md) (the paid layout).

## How the API reads settings

- Names are the field names in upper case (`app_env` is `APP_ENV`).
  pydantic-settings matches them without regard to case.
- Sources, highest first: process environment, then a `.env` file in the
  working directory (`/app` in the containers), then the defaults below.
  `backend/.dockerignore` keeps `.env` and `.env.*` out of every image, so
  a `backend/.env` is seen only where `./backend` is bind-mounted over
  `/app`: the development `api` service in `compose.yaml` (and test runs
  that mount it the same way). The production image and Render never read
  one. Compose passes the repo-root `.env` in as environment variables
  (`env_file: .env` for `migrate` and `api` in `compose.yaml`).
- List values (`CORS_ORIGINS`, `TRUSTED_PROXY_IPS`) must be JSON lists,
  for example `["https://a.example"]`. An empty `TRUSTED_PROXY_IPS=` means
  `[]` (as a blank Render prompt sets it); an empty `CORS_ORIGINS=` still
  stops the API ("error parsing value for field cors_origins").
- Any invalid value stops the API at startup. Error messages leave the value
  out (`hide_input_in_errors`).
- `APP_ENV` changes the rules: `test` allows fewer bcrypt rounds;
  `production` adds the checks marked "production" below, hides `/docs` and
  `/openapi.json`, and makes the refresh cookie `__Host-chess_refresh` with
  `Secure` (otherwise `chess_refresh`).

## API settings (`backend/app/config.py`)

"Set in" lists where the repo sets the variable: `.env` (from
`.env.example`), `compose` (`compose.yaml`), `e2e` (`compose.e2e.yaml`),
`CI` (`.github/workflows/ci.yml`), `image` (`backend/Dockerfile`),
`render` (`render.yaml`, the paid layout). The live site's Blueprint, `deploy/render-free/render.yaml`,
sets `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGINS` and `TRUSTED_PROXY_IPS` the same way, except that the
last one has its real value in the file; its image sets `APP_ENV=production`.

| Variable | Default | Rules | What it does | Set in |
| --- | --- | --- | --- | --- |
| `APP_ENV` | `development` (the `production` image stage sets `production`) | `development`, `test` or `production` | Selects the rule set above | `.env`, compose test, e2e (`development`), CI (`test`), image, render (`production`) |
| `DATABASE_URL` | none, required | PostgreSQL URL with host, database and user. `postgres://` and `postgresql://` are rewritten to `postgresql+psycopg://`; any other driver is refused | Database for the API, the LISTEN connection and Alembic | `.env`, compose test, e2e, CI, render (`fromDatabase`) |
| `JWT_SECRET` | none, required | At least 32 bytes. Production refuses a value containing `e2e-only`, `test-only` or `never-use` (the published repo keys) | Signs access tokens, refresh/CSRF values and throttle keys | `.env` (`scripts/configure_env.py` writes 64 hex characters), compose test, e2e, CI, render (`generateValue`: 44 base64 characters) |
| `JWT_ISSUER` | `chess-api` | 1 to 200 characters | `iss` claim of issued tokens | nowhere (default) |
| `JWT_AUDIENCE` | `chess-web` | 1 to 200 characters | `aud` claim of issued tokens | nowhere (default) |
| `ACCESS_TOKEN_SECONDS` | `300` | 30 to 900 | Access token lifetime | nowhere (default) |
| `REFRESH_TOKEN_DAYS` | `30` | 1 to 90 | Refresh session lifetime | nowhere (default) |
| `BCRYPT_ROUNDS` | `12` | 4 to 14; at least 12 unless `APP_ENV=test` | Password hash cost | compose test, CI (`4`, test only) |
| `CORS_ORIGINS` | `["http://localhost:5173"]` | JSON list, at least one entry; each an exact `http(s)` origin with no path, trailing slash, wildcard, user info or spaces; duplicates dropped; production: every entry `https://` | CORS allow-list, and the `Origin` check on sign-in, refresh, logout and both WebSockets. A wrong value means 403 on sign-in | `.env`, e2e, render (`sync: false`) |
| `FORFEIT_GRACE_SECONDS` | `60` | 1 to 3600 | How long a rated player may be absent before losing by abandonment | nowhere (default) |
| `AVATAR_MAX_BYTES` | `2097152` (2 MiB) | 1024 to 3000000 | Largest avatar upload; nginx allows 3 MiB for the whole body | `.env.example` (commented) |
| `REPEAT_PAIR_LIMIT` | `3` | 1 to 100 | Rated games between the same two accounts per window before the queue stops pairing them | `.env.example` (commented) |
| `REPEAT_PAIR_WINDOW_HOURS` | `24` | 1 to 720 | Window for `REPEAT_PAIR_LIMIT` | `.env.example` (commented) |
| `ABORT_LIMIT` | `3` | 1 to 100 | Aborted queue games per window before a player's rated search pauses | `.env.example` (commented) |
| `ABORT_WINDOW_MINUTES` | `15` | 1 to 1440 | Window for `ABORT_LIMIT` | `.env.example` (commented) |
| `REGISTER_RATE_LIMIT_PER_HOUR` | `10` | 1 to 10000; production refuses more than 10 | Sign-ups per client address per hour | e2e (`1000`), `.env.example` (commented) |
| `TRUSTED_PROXY_IPS` | `[]` | JSON list of IPs or CIDR networks; `0.0.0.0/0` and `::/0` refused | Proxies whose `X-Forwarded-For` is honoured; the API uses the right-most entry not in the list. Empty: the TCP peer is the client, so behind nginx every address-keyed limit is one site-wide budget | `.env.example` (commented), render (`sync: false`, see [DEPLOY.md](DEPLOY.md) step 7) |

## Other API process variables

| Variable | Default | Where | What it does |
| --- | --- | --- | --- |
| `PORT` | `8000` (`${PORT:-8000}` in the Dockerfile `CMD`) | render sets `8000` on `chess-api` | Port uvicorn binds (in the free image uvicorn is fixed to `127.0.0.1:8000` and `PORT` is nginx's). Compose's port mapping and health check assume 8000, so do not set it in `.env` |
| `UVICORN_RELOAD` | unset | compose `api` (`true`) | Development auto-reload through uvicorn's own env var |
| `PYTHONDONTWRITEBYTECODE`, `PYTHONUNBUFFERED`, `PIP_NO_CACHE_DIR` | `1` | image | Image hygiene; not app settings |

## Database container (compose only)

| Variable | Where | What it does |
| --- | --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `.env` (compose fails if unset), e2e and CI hard-code test values | Create the local PostgreSQL user and database. They must match `DATABASE_URL`. On Render the database is created by the Blueprint (`databaseName`, `user`) and the password is generated |

## Frontend and nginx

| Variable | Default | Where | What it does |
| --- | --- | --- | --- |
| `API_PROXY_TARGET` | `http://127.0.0.1:8000` | compose `frontend` (`http://api:8000`), e2e (`http://api_e2e:8000`) | Vite dev server only: where `/api` (HTTP and WebSocket) is proxied. Not used by the production image |
| `API_UPSTREAM` | `api:8000` (`frontend/Dockerfile`) | render (`fromService ... hostport`) | nginx production image: `host:port` of the API, no scheme (the template adds `http://`). nginx's resolver ignores `/etc/resolv.conf` search domains, so at start `frontend/docker-entrypoint.d/16-api-upstream-fqdn.envsh` sets `API_UPSTREAM_FQDN` (below); `API_UPSTREAM` itself is used unchanged |
| `API_UPSTREAM_FQDN` | set by `16-api-upstream-fqdn.envsh`, not by you | image | `backup` server of the nginx upstream, used only while `API_UPSTREAM` has no working address: a bare host (no dot) with the first search domain added (`chess-api:8000` gives `chess-api.<domain>:8000`), otherwise `API_UPSTREAM` again. Nothing is looked up at start, so it works when the API starts after nginx |
| `PORT` | `8080` (`frontend/Dockerfile`) | Render web services set `10000` | Port nginx listens on |
| `NGINX_ENTRYPOINT_LOCAL_RESOLVERS` | `1` (`frontend/Dockerfile`) | image | The nginx image's entrypoint copies the `nameserver` lines of `/etc/resolv.conf` into `NGINX_LOCAL_RESOLVERS`, which the template uses as `resolver`, so nginx re-resolves `API_UPSTREAM` every 10 s (an API redeploy can change its address) |
| `NGINX_ENVSUBST_FILTER` | `^(PORT\|API_UPSTREAM\|API_UPSTREAM_FQDN\|NGINX_LOCAL_RESOLVERS)$` | `frontend/Dockerfile` | Only these four names are substituted into `nginx.conf.template`; any other `${...}` stays literal |

The built frontend reads no environment variables: it calls relative
`/api/v1/...` URLs and opens `wss://<same host>/api/v1/...`.

## Test and smoke variables

| Variable | Default | Used by | What it does |
| --- | --- | --- | --- |
| `TEST_DATABASE_URL` | none (database tests are skipped) | `backend/tests` | Database the integration tests truncate; its name must end in `_test`. Compose test and CI set it |
| `E2E_BASE_URL` | `http://127.0.0.1:5180` | Playwright | Site under test; non-loopback refused unless `E2E_ALLOW_REMOTE=1` |
| `E2E_ALLOW_REMOTE` | unset | Playwright | `1` allows a non-loopback `E2E_BASE_URL` |
| `E2E_SCREENSHOTS` | unset | Playwright | `1` saves review screenshots under `frontend/test-results/` |
| `APPEARANCE` | unset | Playwright contrast specs | A saved appearance JSON to test one theme ([THEMES.md](THEMES.md)) |
| `SMOKE_MASKED_WORD` | a built-in word | `frontend/e2e/social.spec.ts` | Word the profanity-mask test types |
| `CHROMIUM_PATH` | unset | Playwright | Use this Chromium binary instead of Playwright's download |
| `CI` | unset | Playwright | Set by GitHub Actions: forbids `.only`, adds the GitHub reporter |
| `SMOKE_API_URL`, `SMOKE_PEER_URL` | `http://127.0.0.1:8000`, then `SMOKE_API_URL` | `backend/scripts/wire_smoke.py` | API the network smoke talks to; loopback only unless `SMOKE_ALLOW_REMOTE=1` |
| `SMOKE_ORIGIN` | first `CORS_ORIGINS` entry | `backend/scripts/wire_smoke.py` | `Origin` header the smoke sends |
| `SMOKE_ALLOW_REMOTE` | unset | smokes | `1` allows non-loopback smoke targets; only for a disposable server you own |
| `SMOKE_WAIT_EXPIRY` | unset | `backend/scripts/delivery_smoke.py` | `1`: after the timing run, waits 31 s and checks one more move still reaches both players |
| `COMPOSE_PROJECT_NAME`, `COMPOSE_FILE` | unset | Docker Compose | Override the project name or files; the e2e commands pin `-p chess-e2e` for this reason |

## `.env.example` and `scripts/configure_env.py`

`scripts/configure_env.py` copies `.env.example` to `.env`, adds any key
missing from an existing `.env`, and fills an empty `JWT_SECRET` with
`secrets.token_hex(32)` (64 characters, above the 32-byte minimum). It never
overwrites a value that is set.

`.env.example` does not list `JWT_ISSUER`, `JWT_AUDIENCE`,
`ACCESS_TOKEN_SECONDS`, `REFRESH_TOKEN_DAYS`, `BCRYPT_ROUNDS` or
`FORFEIT_GRACE_SECONDS`; they keep their defaults unless you add them.
`PORT`, `UVICORN_RELOAD` and `POSTGRES_*` are not `Settings` fields.
