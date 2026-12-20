# Deploy Chess Room on Render

Nothing has been deployed. This guide and [`render.yaml`](../render.yaml)
are written and checked on paper only; every step that needs a real deploy
is marked **UNCONFIRMED**. Applying the Blueprint creates one **paid**
service. Settings are listed in [ENVIRONMENT.md](ENVIRONMENT.md).

Dashboard button, tab and menu names below (**New > Blueprint**,
**Logs**, **Environment**, **Shell**, **Manual Deploy**, **Connect** >
**Internal**, **Rollback**) come from Render's docs, not from a real
dashboard, and are **UNCONFIRMED**; Render may label them differently.

## What gets created

```
visitor --HTTPS--> Render (Cloudflare per Render's docs, then a load balancer; where TLS ends is UNCONFIRMED)
        --> chess-web   (nginx, public web service, FREE)
        --private network--> chess-api (FastAPI, private service, PAID)
        --> chess-db    (PostgreSQL 17, FREE, expires after 30 days)
```

The browser only talks to `chess-web`. nginx serves the React build and
forwards `/api/` (HTTP and WebSocket) to `chess-api`, which has no public
address. One public origin keeps the `__Host-` refresh cookie working.

Why the API is paid: Render's free web services can send private-network
traffic but cannot receive it, and private services have no free plan
([private network](https://render.com/docs/private-network),
[free instances](https://render.com/docs/free)).

## Cost

Prices from [render.com/pricing](https://render.com/pricing), accessed
2026-12-20. **Check the page again before you apply; prices change.**

| Resource | Plan in `render.yaml` | Price | Limits |
| --- | --- | --- | --- |
| `chess-web` (web service) | `free` | $0 | Spins down after 15 min without traffic, about 1 min to wake; 750 free instance hours per workspace per month, then suspended until next month |
| `chess-api` (private service) | `0.5c-512mb` (0.5 CPU, 512 MB; formerly called "starter") | $7/month | Never spins down |
| `chess-db` (PostgreSQL) | `free` | $0 | 1 GB, **expires 30 days after creation**, no backups, one per workspace |
| `chess-db` if upgraded | `0.1c-256mb` | $6/month | Paid plans have backups; see [Database expiry](#database-expiry-and-backups) |

Total as written: **$7/month**, $13/month with a paid database. Plan names
are the ones the [Blueprint spec](https://render.com/docs/blueprint-spec)
lists (accessed 2026-12-20). Whether Render accepts them is
**UNCONFIRMED**: if the Blueprint is rejected with an unknown-plan error,
change `plan: 0.5c-512mb` to the older name `plan: starter` (and, for a
paid database, `0.1c-256mb` to `basic-256mb`), then apply again. Check the
price shown before confirming.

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
   - `TRUSTED_PROXY_IPS`: `[]`. Type the two brackets. **An empty value
     stops the API at startup** ("error parsing value for field
     trusted_proxy_ips").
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
   live. If nginx stops with `host not found in upstream`, it started
   before `chess-api`'s private address existed (all three resources are
   created at once). Wait until `chess-api` is live, then `chess-web` >
   **Manual Deploy** > **Deploy latest commit**.

The health check only proves nginx is up. It cannot see the API (private
services take no HTTP health check), so a live `chess-web` with a broken
API is possible. Check the API yourself:

```bash
SITE=https://chess-web.onrender.com     # your real chess-web URL
curl -s -o /dev/null -w '%{http_code}\n' "$SITE/api/v1/leaderboard"
```

- `200`: nginx reached the API and the API reached the database.
- `502`: nginx could not reach the API. Read the `chess-api` logs. If they
  show a healthy API (`Application startup complete.`, no errors), nginx is
  holding a stale address: restart `chess-web` (see below).
- `503` with `{"detail":"Service temporarily unavailable"}`: the API is up
  but its database query failed; read the `chess-api` logs.
- `504`: nginx reached the API but it did not answer in time; read the
  `chess-api` logs.
- `429`: the address limit is in effect (step 7 explains why it is shared
  at first); wait a minute.

### After every `chess-api` deploy, restart `chess-web`

nginx looks up `API_UPSTREAM` (the API's private host name) **once, when it
starts**, and keeps that address. A `chess-api` deploy (a push, an
environment change, a rollback) starts a new instance, and its private
address can change. `chess-web` then answers `502` on every `/api/`
request while the `chess-api` logs look healthy. Fix: `chess-web` >
**Manual Deploy** > **Deploy latest commit** (or **Restart service** if
the dashboard offers it). This is **UNCONFIRMED** on Render; it follows
from how nginx resolves a fixed `proxy_pass` host. Changing nginx to look
the name up again at run time (a `resolver` line plus a variable in
`proxy_pass`) is a proposal that needs Kevin, not applied
([PHASE16.md](PHASE16.md#findings), P16-10).

The database URL Render provides starts with `postgresql://`; `config.py`
rewrites it to `postgresql+psycopg://`, so no change is needed.

## 4. Fix `CORS_ORIGINS`

1. Open `chess-web` and copy its URL (top of the page).
2. If it is not exactly `https://chess-web.onrender.com`, open `chess-api` >
   **Environment**, set `CORS_ORIGINS` to `["https://<your URL>"]`, no
   trailing slash, and save (the API redeploys; then restart `chess-web` as in section 3).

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
third-party write-up and Cloudflare's docs, not from Render's docs. It is
**UNCONFIRMED**. Check it before trusting anything.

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

6. Saving restarts `chess-api`; restart `chess-web` as in section 3. Repeat
   step 2. The uvicorn line must now show **your IP**, not `192.0.2.1` and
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
   with no frames).

The 100 ms opponent-delivery check (`backend/scripts/delivery_smoke.py`)
runs on the local stack only. Delivery time on Render, which adds internet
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

1. `chess-db` is private (`ipAllowList: []`). In `chess-db` > **Info** >
   access control, add your IP temporarily.
2. On the Mac: `brew install libpq`, then
   `"$(brew --prefix libpq)/bin/pg_dump" "<External Database URL>" > chess.sql`.
3. Remove your IP from the list again.

## Stop paying

Suspend or delete `chess-api` in its **Settings**. The site then answers
`502` on every `/api/` request. Delete `chess-db` there too if you want the
data gone.

## Still UNCONFIRMED until a real deploy

- That nginx keeps a stale `chess-api` address after an API deploy (and
  needs a `chess-web` restart), and the first-deploy order between
  `chess-web` and `chess-api` (section 3).
- That Render accepts the plan names `0.5c-512mb` and `0.1c-256mb`
  (fallback: `starter`, `basic-256mb`).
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
- That Render accepts `render.yaml` as written. It was checked against the
  Blueprint spec page and parsed with PyYAML
  (`scripts/test_render_blueprint.py`), not with Render's own validator.
- That a free database keeps its data on upgrade.
- WebSocket delivery time and the free web service's cold start in practice.
- The production backend image has not been built from the real
  `backend/Dockerfile` with normal TLS (see [PHASE15.md](PHASE15.md), "Left
  for Phase 16").
