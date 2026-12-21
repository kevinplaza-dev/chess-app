# Deploy Chess Room on Render (paid, two services)

The live site does **not** use this layout; it runs on the free one in
[DEPLOY_FREE.md](DEPLOY_FREE.md). This layout has never been applied. This
guide and [`render.yaml`](../render.yaml) are written and checked on paper only; every step that needs a real deploy
is marked **UNCONFIRMED**. Applying the Blueprint creates one **paid**
service. Settings are listed in [ENVIRONMENT.md](ENVIRONMENT.md).

Dashboard button, tab and menu names below (**New > Blueprint**,
**Logs**, **Environment**, **Shell**, **Manual Deploy**, **Connect** >
**Internal**, **Rollback**) come from Render's docs, not from a real
dashboard, and are **UNCONFIRMED**; Render may label them differently.

## What gets created

```
visitor --HTTPS--> Render (Cloudflare per Render's docs, then Render's load balancer, which ends TLS)
        --> chess-web   (nginx, public web service, FREE)
        --private network--> chess-api (FastAPI, private service, PAID)
        --> chess-db    (PostgreSQL 17, FREE, expires after 30 days)
```

The browser only talks to `chess-web`. nginx serves the React build and
forwards `/api/` (HTTP and WebSocket) to `chess-api`, which has no public
address. One public origin keeps the `__Host-` refresh cookie working.
"Render's load balancer terminates SSL for inbound HTTPS requests" and
forwards plain HTTP ([web services](https://render.com/docs/web-services)),
so nginx sees `$scheme` = `http`; the app builds no absolute URLs from it.

Why the API is paid: Render's free web services can send private-network
traffic but cannot receive it, and private services have no free plan
([private network](https://render.com/docs/private-network),
[free instances](https://render.com/docs/free)).

## Cost

Prices from [render.com/pricing](https://render.com/pricing), accessed
2026-12-20. **Check the page again before you apply; prices change.**

| Resource | Plan in `render.yaml` | Price | Limits |
| --- | --- | --- | --- |
| `chess-web` (web service) | `free` | $0 | Spins down after 15 min without traffic, about 1 min to wake; 750 free instance hours per workspace per month; Render "might restart a Free web service at any time"; no shell |
| `chess-api` (private service) | `0.5c-512mb` (less than 1 CPU, 512 MB; formerly called "starter") | $7/month, billed per second | Never spins down; shell and pre-deploy command available |
| `chess-db` (PostgreSQL) | `free` | $0 | 256 MB RAM, 100 connections, 1 GB storage, **expires 30 days after creation** (14-day grace to upgrade), no backups, one per workspace |
| `chess-db` if upgraded | `0.1c-256mb` | $6/month plus storage ($0.30/GB) | 256 MB RAM, 100 connections; paid plans have backups; see [Database expiry](#database-expiry-and-backups) |
| Workspace (Hobby) | | $0 + compute | 5 GB outbound bandwidth included per month, then $0.15/GB |

Total as written: **$7/month**, about $13/month with a paid 1 GB database.
Sources, accessed 2026-12-20: [pricing](https://render.com/pricing)
("`0.5c-512mb` ... $7/month", Postgres "`0.1c-256mb` ... $6/month", "100
connections", "Compute plans are set at a per-service basis, and billing is
prorated to the second"), [free instances](https://render.com/docs/free)
("Free Render Postgres databases expire 30 days after creation", "After a
Free database expires, you have a grace period of 14 days to upgrade it").

Plan names: the [Blueprint spec](https://render.com/docs/blueprint-spec)
lists `0.5c-512mb` ("Render uses `0.5c-512mb` for a new web service,
private service, ...") and `0.1c-256mb`; Render's JSON schema
(<https://render.com/schema/render.yaml.json>) accepts both and the legacy
`starter` and `basic-256mb`. `render.yaml` was not run through Render's own
validator (`render blueprints validate`, which needs a Render account).
Check the price shown before confirming.

## 1. Before you start

1. A Render account with a payment method (the API is a paid service).
2. The repo on GitHub, with `render.yaml` at the root of the branch you will
   deploy. **Push that branch first**: Render reads the file from GitHub,
   not from your Mac. Render reads `render.yaml` at the repo root by default
   ([Blueprints](https://render.com/docs/infrastructure-as-code)).
3. Render connected to GitHub: in the Render Dashboard, sign in with GitHub
   or connect your GitHub account, and allow Render's GitHub app access to
   this repository (all repositories or just this one).
4. The Mac Terminal (Command + Space, type **Terminal**). Every command
   below uses `curl`, which macOS already has.
5. Optional: the local gate passes ([DOCKER_MAC.md](DOCKER_MAC.md), step 6).

## 2. Apply the Blueprint

1. In the Render Dashboard, click **New > Blueprint**.
2. Click **Connect** next to the repo, give the Blueprint a name, and pick
   the branch.
3. Review the list of resources: `chess-web`, `chess-api`, `chess-db`.
   Check that `chess-api` shows the paid plan and the other two show free.
4. Render asks for the two `sync: false` values (it asks only now, at
   creation):
   - `CORS_ORIGINS`: `["https://chess-web.onrender.com"]`. This is a guess:
     if the name is taken Render adds a suffix. Step 4 fixes it.
   - `TRUSTED_PROXY_IPS`: leave it blank or type `[]` (both mean "trust no
     proxy"; step 7 sets the real value).
5. Click **Deploy Blueprint**.

`render.yaml` sets the rest: `APP_ENV=production`, `PORT=8000`, a random
`JWT_SECRET` (`generateValue`: a base64 256-bit value, 44 characters, above
the 32-byte minimum), `DATABASE_URL` from the database, and `API_UPSTREAM`
from the API's private `host:port`.

## 3. First deploy: what to look for

Open each service's **Logs**.

1. `chess-api`, pre-deploy: `alembic upgrade head` runs before the new
   version starts (`preDeployCommand`, paid services only). Expect Alembic
   `Running upgrade ... -> ...` lines and no traceback. If it fails, the
   deploy fails; read the error before retrying.
2. `chess-api`, start: `Application startup complete.` A settings error
   (for example a CORS origin that is not `https://`) stops it here with a
   message naming the field.
3. `chess-web`: nginx starts; the health check (`/`) turns the service
   live. If `/etc/resolv.conf` has a search domain, the first lines include
   `16-api-upstream-fqdn.envsh: backup upstream chess-api-xxxx.<domain>:8000`
   (see "After a `chess-api` deploy" below). nginx starts even if
   `chess-api` is not up yet (all three resources are created at once): it
   logs `... could not be resolved` and answers `502` on `/api/` until a
   name resolves, then recovers by itself, usually within 10 to 20 s, with or
   without a search domain (locally verified in Docker with the API started
   20 s after nginx; on Render **UNCONFIRMED**). While one of the two names
   never resolves, nginx keeps logging `<name> could not be resolved` about
   every 10 s; that line is expected and harmless.

The health check only proves nginx is up. It cannot see the API (private
services take no HTTP health check), so a live `chess-web` with a broken
API is possible. Check the API yourself:

```bash
SITE=https://chess-web.onrender.com     # your real chess-web URL
curl -s -o /dev/null -w '%{http_code}\n' "$SITE/api/v1/leaderboard"
```

- `200`: nginx reached the API and the API reached the database.
- `502`: nginx could not reach the API. Read the `chess-api` logs. If they
  show a healthy API (`Application startup complete.`, no errors) and the
  `502` lasts more than a minute, see "After a `chess-api` deploy" below.
- `503` with `{"detail":"Service temporarily unavailable"}`: the API is up
  but its database query failed; read the `chess-api` logs.
- `504`: nginx reached the API but it did not answer in time; read the
  `chess-api` logs.
- `429`: the address limit is in effect (step 7 explains why it is shared
  at first); wait a minute.

### After a `chess-api` deploy

A `chess-api` deploy (a push, an environment change, a rollback) starts a
new instance. Render's docs say the private network "uses stable internal
hostnames and IPs that dynamically map to individual instance addresses
(which can change between deploys)"
([private network](https://render.com/docs/private-network)), and ask for
lookups that apply "necessary DNS configuration (such as rules defined in
`/etc/resolv.conf`)". Render keeps the old instance serving until the new
one is up, and sends it `SIGTERM` 60 s later
([deploys](https://render.com/docs/deploys)).

What nginx does with that, by environment:

- **Locally verified (Docker, `scripts/nginx_redeploy_check.sh`, also run
  in CI):** nginx looks `API_UPSTREAM` up again every 10 s (`resolver`
  from the container's `/etc/resolv.conf`, `server ... resolve` in
  `frontend/nginx.conf.template`), so it moves to a new API address. A
  name resolved once at start (the image before the final review) kept the
  old address and answered `502` until `chess-web` restarted. In a hard
  cut-over with no overlap, nginx answered `502` for about 7 s and `200`
  again within 10 s.
- **Locally verified (Docker with `--dns-search` and `ndots:1`, where the
  API answers only to its full name):** nginx's own resolver ignores
  search domains, so the bare name Render's `hostport` gives
  (`chess-api-xxxx:8000`) answered `502` on every `/api/` request.
  The upstream now has two servers: `API_UPSTREAM` as given, and a
  `backup` with the first search domain added
  (`frontend/docker-entrypoint.d/16-api-upstream-fqdn.envsh` writes it at
  start without looking anything up; with no search domain, or a dotted
  name or an IP, the backup is `API_UPSTREAM` again). nginx re-resolves
  both every 10 s and uses the backup only while `API_UPSTREAM` has no
  working address, so whichever name the nameserver answers is used, also
  when the API comes up after nginx; the same check answers `200`. Names
  only in `/etc/hosts` (`--add-host`, `extra_hosts`) never work, because
  nginx's resolver uses DNS only. A Render community
  thread reports this nginx failure on Render and the full-name fix
  (<https://community.render.com/t/unable-to-resolve-private-service/2637>).
- **UNCONFIRMED on Render:** whether `chess-web`'s `/etc/resolv.conf` has
  a search domain, whether Render's DNS answers the bare name to nginx,
  and whether the address behind the name changes on a deploy at all
  ("stable ... IPs" suggests it may not; the Docker stale-address failure
  may not happen on Render). Both cases work with the current image as far
  as Docker can model them.

If `/api/` answers `502` while `chess-api`'s logs look healthy, read the
first lines of `chess-web`'s log for the backup name it added, then
restart `chess-web` (**Manual Deploy** > **Deploy latest commit**) and
report it.

Every open game socket closes when the old instance stops (uvicorn sends
close code `1012`, checked locally); browsers reconnect by themselves.

The database URL Render provides starts with `postgresql://`; `config.py`
rewrites it to `postgresql+psycopg://`, so no change is needed.

## 4. Fix `CORS_ORIGINS`

1. Open `chess-web` and copy its URL (top of the page).
2. If it is not exactly `https://chess-web.onrender.com`, open `chess-api` >
   **Environment**, set `CORS_ORIGINS` to `["https://<your URL>"]`, no
   trailing slash, and save (the API redeploys).

A wrong value makes sign-in, refresh, logout and every game socket fail
with 403 "Request origin is not allowed." Add a custom domain the same way:
`["https://chess-web.onrender.com","https://chess.example.com"]`.

## 5. Use the site once

Open the URL, register, play the computer, open a private room from a
second browser (a private window counts), and load the leaderboard. The
first visit after 15 idle minutes takes about a minute while `chess-web`
wakes.

## 6. Check that `APP_ENV=production` took effect

The production stage of `backend/Dockerfile` sets `APP_ENV=production` and
`render.yaml` sets it again. Check the result, not the setting:

1. `chess-api` > **Environment** lists `APP_ENV` = `production`.
2. Sign in, then open Safari or Chrome developer tools > Storage (Safari) or
   Application (Chrome) > Cookies. The refresh cookie must be named
   `__Host-chess_refresh` and marked `Secure`. Outside production it is
   `chess_refresh`.
3. In `chess-api` > **Shell** (paid services):

   ```bash
   cd /app && python -c "from app.config import get_settings; print(get_settings().app_env)"
   cd /app && python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/docs')"
   ```

   Expect `production`, then `urllib.error.HTTPError: HTTP Error 404`.
   Production hides `/docs` and `/openapi.json`.

Do not test `/docs` through the public URL: nginx forwards only `/api/`, so
`$SITE/docs` returns the React app with `200` in every environment.

## 7. Confirm the proxy chain, then set `TRUSTED_PROXY_IPS`

Until this step every address-based limit (sign-in, sign-up, refresh,
practice board, socket opens) is **one budget for the whole site**: the API
sees nginx as the only client. That is safe but means one noisy visitor
can rate-limit everyone. See "Behind Render" in
[SECURITY.md](../SECURITY.md).

The header layout below comes from a Render founder's comment, a
third-party write-up and Cloudflare's docs, not from Render's docs. The free
site showed the same client and Cloudflare part ([DEPLOY_FREE.md](DEPLOY_FREE.md#trusted-proxies)),
but this layout has one more hop and is **UNCONFIRMED**. Check it before
trusting anything.

1. Note your public IP:

   ```bash
   curl -s https://api.ipify.org; echo
   ```

2. Send a request with a forged header:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -A chess-proxy-check \
     -H 'X-Forwarded-For: 192.0.2.1' "$SITE/api/v1/leaderboard"
   ```

   Expect `200`. The `-A chess-proxy-check` user agent makes the line easy
   to find in the logs.

3. In `chess-web` > **Logs**, search for `chess-proxy-check`. nginx's
   default log line starts with the peer address and ends with the user
   agent and then the received `X-Forwarded-For`, both in quotes. Expect:

   ```
   10.x.x.x ... "chess-proxy-check" "192.0.2.1, <your IP>, <Cloudflare address>"
   ```

   - The first address must be in `10.0.0.0/8`.
   - The last quoted address must be in a Cloudflare range
     (<https://www.cloudflare.com/ips/>).
   - **If the shape differs, stop.** Leave `TRUSTED_PROXY_IPS` at `[]` and
     report what you saw; the value below would be wrong. The site keeps
     working with `[]` (one shared address budget, as above). Copy the
     nginx log line, replace your own IP with `<my IP>`, and open a GitHub
     issue (or send it to whoever maintains the deploy) so the trusted
     list can be worked out for that shape. Skip steps 5 to 7 below; in
     section 8 expect the "before step 7" results.

4. In `chess-api` > **Logs**, the matching uvicorn access line shows nginx's
   private address. Check it is in `10.0.0.0/8`. Redeploy `chess-web` once
   (**Manual Deploy**) and check again, since private addresses change per
   deploy.
5. Set `chess-api` > **Environment** > `TRUSTED_PROXY_IPS` to this one line
   (Render's private range plus Cloudflare's ranges as of 2023-09-28, the
   date on Cloudflare's page; recheck it) and save:

   ```
   ["10.0.0.0/8","173.245.48.0/20","103.21.244.0/22","103.22.200.0/22","103.31.4.0/22","141.101.64.0/18","108.162.192.0/18","190.93.240.0/20","188.114.96.0/20","197.234.240.0/22","198.41.128.0/17","162.158.0.0/15","104.16.0.0/13","104.24.0.0/14","172.64.0.0/13","131.0.72.0/22","2400:cb00::/32","2606:4700::/32","2803:f800::/32","2405:b500::/32","2405:8100::/32","2a06:98c0::/29","2c0f:f248::/32"]
   ```

   Never set only `["10.0.0.0/8"]`: the API would then key every limit on
   the Cloudflare edge, which many visitors share.

6. Saving redeploys `chess-api`. Repeat step 2. The uvicorn line must now show **your IP**, not `192.0.2.1` and
   not the Cloudflare address.
7. If you have IPv6 (`curl -6 -s https://api64.ipify.org`), repeat with
   `curl -6`. The API counts an IPv6 client as its /64.

Known limit of this value: anyone can run a Cloudflare Worker whose
requests carry a forged `X-Forwarded-For`; Cloudflare appends the Worker's
address, which is inside a trusted range, so the forged value becomes the
key. The per-email sign-in cap still holds. A tighter nginx change
(`real_ip_header CF-Connecting-IP`) is proposed in
[PHASE15.md](PHASE15.md) ("Client addresses behind Render"), not applied.

## 8. Check rate limits per visitor

The practice board (`POST /api/v1/board/position`) allows 120 requests per
address per 60 s and needs no account, so it is the safe one to test. Never
test the sign-in limit on a real account: ten wrong passwords from one
address lock that account out of new sign-ins from it for up to 5 minutes.

1. From your Mac:

   ```bash
   for i in $(seq 121); do
     curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' \
       -d '{}' "$SITE/api/v1/board/position"
   done | sort | uniq -c
   ```

   Expect `120 200` and `1 429`. The 60 s window starts at the first
   request. The loop sends one request at a time (121 round trips to
   Render; not timed here). If it takes over a minute (for example while
   `chess-web` wakes up), the window resets part-way and you see no `429`.
   Run it once to wake the site, wait a minute, and run it again.

2. Within the same minute, run it again with a forged address:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' \
     -H 'X-Forwarded-For: 198.51.100.7' -d '{}' "$SITE/api/v1/board/position"
   ```

   Expect `429`: a forged header does not buy a fresh budget.

3. Within the same minute, from a different network (a phone hotspot, with
   the Mac moved onto it, or a second computer), send one request without
   the forged header.
   - After step 7: expect `200` (separate budgets per visitor).
   - Before step 7: expect `429` (one budget for the site). That is the
     "before" result; keep it.

Wait 60 s and everything returns to `200`.

## 9. Check WebSockets

1. Sign in as two accounts in two browsers (one in a private window).
2. Start a private room from one and join from the other.
3. In developer tools > Network > WS (Chrome) or Network (Safari), the
   socket is `wss://<your URL>/api/v1/games/<id>/ws` with status `101`.
4. Make moves on both sides; each move appears on the other board without
   a reload. Leave the game idle for two minutes: it stays connected (the
   server sends a heartbeat every 15 s; nginx closes a socket after 75 s
   with no frames; checked locally through nginx for 100 s).

The 100 ms opponent-delivery check (`backend/scripts/delivery_smoke.py`)
runs locally only, directly or through the production nginx image (see
[the table](#verified-locally-vs-needs-a-live-render-deploy)). Delivery time on Render, which adds internet
round trips, is **UNCONFIRMED**. A deploy closes every socket; the client
reconnects on its own.

## 10. Roll back

1. Open the service > **Deploys**, find the last good deploy, click
   **Rollback**, then **Rollback to this deploy**
   ([rollbacks](https://render.com/docs/rollbacks)).
2. A dashboard rollback **turns off auto-deploy** for that service. Turn it
   back on in **Settings** once fixed.
3. A rollback does not undo database migrations. An older API version
   against a newer schema is not tested. To undo one migration, run
   `cd /app && alembic downgrade -1` in the `chess-api` Shell, only after reading that
   migration's `downgrade()`: a downgrade can drop data.

## Database expiry and backups

**The free database expires 30 days after creation.** Then it is
inaccessible until upgraded; after a further 14 days Render deletes it with
all accounts, games and ratings. Free databases have no backups
([free instances](https://render.com/docs/free), accessed 2026-12-20).

For a portfolio link that must outlive a month, change one line in
`render.yaml` and sync the Blueprint (or pick a plan on `chess-db` >
**Settings** in the dashboard):

```yaml
    plan: 0.1c-256mb # was: free ($6/month as of 2026-12-20)
```

Render's docs do not say whether a free database keeps its data when
upgraded (**UNCONFIRMED**). Take a dump first:
follow part 1 of [Before the database expires](DEPLOY_FREE.md#before-the-database-expires)
(suspend `chess-api` instead of `chess-room`), which also tests that the dump
restores.

## Stop paying

Suspend or delete `chess-api` in its **Settings**. The site then answers
`502` on every `/api/` request. Delete `chess-db` there too if you want the
data gone.

## Health checks and migrations

| Piece | What happens | Source / evidence |
| --- | --- | --- |
| `chess-web` health check | HTTP GET `/` (nginx returns `index.html`); must answer 2xx/3xx within 5 s. It does not reach the API on purpose: a failing API would otherwise restart nginx, which cannot fix it | [health checks](https://render.com/docs/health-checks): "Render considers a check successful if the instance responds with a `2xx` or `3xx` status code within five seconds." |
| `chess-api` health check | TCP only: "Private services only support default TCP checks." A TCP check succeeds "if the instance accepts the attempted TCP connection within five seconds". uvicorn opens its port after application startup, so the check passes once the app has started, **even if the database is down** (checked locally: `/health/live` 200, `/health/ready` 503) | [health checks](https://render.com/docs/health-checks); `migrations.txt` in the final-review evidence |
| `/health/live`, `/health/ready` | Not used by Render. `/health/ready` runs `SELECT 1` with a 3 s timeout (503 on failure); Compose uses it for the `api` health check | `backend/app/main.py` |
| Migrations | `preDeployCommand: alembic upgrade head` "executes on a separate instance from your running service", after the build and before the new instance starts. "If any command fails or times out, the entire deploy fails" and the service "continues running its most recent successful deploy". Timeout 30 min | [deploys](https://render.com/docs/deploys) |
| Migration failure | Each run is one transaction (PostgreSQL DDL is transactional), so a failed migration leaves the schema as it was. Locally: a wrong password or an unreachable host makes `alembic upgrade head` exit 1 (so a bad `DATABASE_URL` stops the deploy before the API starts); a second run on a migrated database exits 0 and changes nothing | local Docker runs |
| Old code, new schema | Zero-downtime deploys keep the old instance serving for about 60 s after the new one is up, against the already-migrated schema. Of the nine migrations, most only add tables, columns and indexes. The exceptions: 0003 runs `UPDATE games SET rated=false WHERE status='aborted'` before adding a check constraint, 0006 drops and recreates two check constraints (widened for the new columns and terminations), and 0009 drops `ix_rating_changes_user_id`, a duplicate that `ix_rating_changes_user_speed_created` covers and no code names. 0003 and 0006 are history (any deploy today runs 0008 code against them already applied); for the current release only 0009 runs, and the old code keeps working without that index, so this is safe today. Keep future migrations additive (expand, deploy, then contract in a later deploy) | `backend/alembic/versions/` |
| Concurrent migrations | One instance and one pre-deploy run per deploy. Alembic takes no lock, so two deploys of `chess-api` running at once could race; do not start a second deploy while one is in progress | |

## Edge limits and connection handling

| Limit | Value | Where |
| --- | --- | --- |
| Request body | 16 KiB (PGN import 512 KiB, avatar upload 3 MiB); nginx answers 413 before the API sees it (checked locally: 17 kB login and 600 kB import both 413) | `frontend/nginx.conf.template`, mirrored in `backend/app/middleware.py` |
| Body read timeout | 10 s (avatar 30 s) | nginx and middleware |
| Proxy read timeout | 75 s; the API sends a heartbeat frame every 15 s, so idle game sockets stay open (checked locally: 100 s idle through nginx, 6 heartbeats, socket still answering) | `frontend/nginx.conf.template`, `backend/app/api/games.py` |
| WebSocket frame size and queue | 8 KiB per frame (larger closes with 1009, checked), 8 queued frames | uvicorn flags in `backend/Dockerfile` |
| WebSocket slots per API process | 128 total, 4 per account, 8 not yet authenticated per address | `backend/app/api/sockets.py` |
| Socket opens | 60 per address per minute, DB-backed | `backend/app/api/games.py` |
| Origin check | Socket handshakes from an origin not in `CORS_ORIGINS`, or with no origin, get HTTP 403 (checked through nginx) | `backend/app/api/games.py` |
| Database connections | Per API process: pool 5 + overflow 5 + 1 `LISTEN` connection. During a deploy two instances plus the pre-deploy run use at most 23 of the free plan's 100 | `backend/app/db/session.py`, [pricing](https://render.com/pricing) |

nginx has no `limit_req` or `limit_conn` of its own; rate limits live in the
API (PostgreSQL-backed, so they hold across instances). Render puts
Cloudflare's DDoS protection in front of every service
([DDoS protection](https://render.com/docs/ddos-protection)).

**Until step 7 sets `TRUSTED_PROXY_IPS`, the socket limits are site-wide.**
Every visitor reaches the API from nginx's address, so the whole site gets
60 socket opens per minute and 8 unauthenticated handshakes at once
(checked locally through nginx: opens 1 to 60 accepted, 61 to 65 refused
with 403). A `chess-api` deploy closes every game socket at once; with more
than about 60 open games, part of the reconnects are refused until the
minute passes (the client keeps retrying with backoff).

## Operational risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Free database expires after 30 days | Site down, then all data deleted 14 days later | Upgrade to `0.1c-256mb` or take a dump first ([Database expiry](#database-expiry-and-backups)) |
| No backups on the free database | Any mistake or migration bug loses data | Paid plan; `pg_dump` before risky changes |
| One API instance | A crash or deploy drops every game socket; clocks keep running in the database | Clients reconnect; forfeit grace (60 s) restarts after an API restart |
| `chess-web` spins down after 15 idle min | First visit takes about a minute | Expected on free; a paid web plan avoids it |
| `TRUSTED_PROXY_IPS` left at `[]` | Every per-address limit (sign-in, sign-up, sockets) is one budget for the whole site | Step 7 |
| `TRUSTED_PROXY_IPS` set from a wrong header shape | Clients could forge their address and dodge per-address limits | Step 7 says to stop if the log shape differs |
| Cloudflare ranges change | A new edge range is keyed as the client | Recheck <https://www.cloudflare.com/ips/> when you change the setting |
| Socket slots held open (128 per process, 4 per account) | About 32 accounts with idle sockets can refuse every new game or watch socket (1013) | Watch socket counts; see SECURITY.md Known limits |
| `JWT_SECRET` leaked | Anyone can sign tokens | Rotate it (runbook below) |
| Render's private DNS behaves differently from Docker's | `/api/` answers `502` (bare name not resolved, or an old address kept) | nginx also tries the bare name with the search domain (backup server); check `curl $SITE/api/v1/leaderboard` right after the first apply and after each API deploy (section 3) |
| `0.5c-512mb` is half a CPU, shared by the event loop and the engine worker | While a computer game searches at Hard, live moves of other games slow down: locally with `docker update --cpus 0.5` on the API, 25 to 248 ms per live move (first search after start the slowest), above the 100 ms target; unthrottled, 35 to 40 ms | A 1-CPU plan measured 31 to 77 ms in the same test. Render's real CPU behaviour needs a live check (final review, engine evidence) |

## Runbook

**Deploy.** Push to the branch the Blueprint tracks; each service redeploys
itself (auto-deploy). Watch `chess-api` > **Logs**: pre-deploy Alembic lines,
then `Application startup complete.` Then run the `curl` check in section 3.

**Roll back.** Section 10. A rollback does not run downgrades; the old
code runs on the newer schema, which is safe while migrations stay additive.

**Migrations.** They run on every `chess-api` deploy. To see the state, in
`chess-api` > **Shell**: `cd /app && alembic current` (expect `(head)`).
To retry a failed one, fix the cause and redeploy; nothing was applied.

**Rotate `JWT_SECRET`.** It signs access and refresh tokens, keys the CSRF
token and the rate-limit buckets, and there is one key, so rotating it
**signs every user out** (and starts every rate-limit window afresh).

1. `chess-api` > **Environment** > `JWT_SECRET` > edit, paste a new value
   from `python3 -c "import secrets; print(secrets.token_urlsafe(48))"`
   (64 characters; at least 32 bytes are required), save.
2. Saving redeploys `chess-api`. Old tokens now fail; open game sockets
   close with the deploy, and their reconnect needs a new sign-in.
3. Sign in once to check. Nothing else needs changing.

**Restart nginx.** `chess-web` > **Manual Deploy** > **Deploy latest commit**.

## Verified locally vs needs a live Render deploy

Local runs: production images built from `backend/Dockerfile` and
`frontend/Dockerfile` (`--target production`, the last stage, as Render
builds them; built from copies that only add the build proxy's CA), `postgres:17`,
one private Docker network, `APP_ENV=production`, an HTTPS `CORS_ORIGINS`.
TLS, Cloudflare and Render's balancer were not simulated.

| Behaviour | Locally verified | Needs a live Render deploy |
| --- | --- | --- |
| Migrations run, re-run as a no-op, and exit 1 on a bad database URL | Yes | That `preDeployCommand` fails the deploy and keeps the old version (Render docs say so) |
| API starts in production mode and serves through nginx | Yes | |
| Empty `TRUSTED_PROXY_IPS` means `[]` | Yes (test and image) | |
| nginx follows an API redeploy to a new address; starts before the API exists; reaches an API whose bare name resolves only through a search domain | Yes, in Docker (`scripts/nginx_redeploy_check.sh`, a CI job) | **UNCONFIRMED**: Render's `/etc/resolv.conf`, whether its DNS answers a bare name to nginx's resolver, and whether the IP changes on deploy |
| WebSocket upgrade (101), Origin check, first-frame token auth (bad token closes 4401), 8 KiB frame cap through nginx | Yes | `wss://` through Render's TLS |
| Idle socket kept open past nginx's 75 s by the 15 s heartbeat | Yes (100 s) | Any idle timeout of Render's balancer (docs name none) |
| Socket closes with 1012 on `SIGTERM` | Yes | Render's 60 s overlap and 30 s shutdown window |
| Opponent move delivery through nginx | Yes: three runs of `delivery_smoke.py`, means 41.2 / 50.5 / 44.9 ms, max 82.2 ms (under 100 ms); direct to the API means 38.3 / 34.1 ms | Delivery over the internet |
| Body size limits (413) and security headers through nginx | Yes | |
| Site-wide socket-open budget while `TRUSTED_PROXY_IPS=[]` | Yes (60 per minute) | |
| Client IP from `X-Forwarded-For` | Tests only (`test_render_proxy_chain.py`); locally nginx passes a forged value on and the API ignores it with `[]` | The header shape, balancer and private ranges (step 7) |
| Plan names, Blueprint keys | Against the spec page and Render's JSON schema, by reading | `render blueprints validate` or a real apply |
| Costs | From the pricing page | The amount shown at apply |
| Free spin-down, cold start, free database expiry | No | Yes |
| Dashboard labels in this guide | No | Yes |

## Still UNCONFIRMED until a real deploy

- That Render's private DNS lets nginx resolve and re-resolve `chess-api`
  the way the Docker model does: the `search` line of `chess-web`'s
  `/etc/resolv.conf`, whether a bare name is answered as it is, and
  whether the address changes on an API deploy (section 3). Simplest
  check: `curl $SITE/api/v1/leaderboard` right after the first apply.
- Live-move latency on `0.5c-512mb` while a Hard search runs (25 to
  248 ms with a local 0.5 CPU limit; see "Operational risks").
- That Render accepts `render.yaml` as written (spec page and JSON schema
  checked by reading; PyYAML parse in `scripts/test_render_blueprint.py`;
  Render's own validator not run).
- The dashboard labels used in this guide.
- The `X-Forwarded-For` shape and the balancer and private address ranges
  (step 7).
- Whether a client can reach Render's balancer without Cloudflare (would
  let it forge the header from an untrusted path).
- Whether a custom domain adds a hop (an extra Cloudflare hop is already in
  the trusted list; any other proxy is not).
- That `PORT=8000` is the port `fromService ... hostport` reports for
  `chess-api`. If nginx logs `connect() failed` to the API, check the port
  in `chess-api` > **Connect** > **Internal**.
- That a free database keeps its data on upgrade.
- WebSocket delivery time and the free web service's cold start in practice.
