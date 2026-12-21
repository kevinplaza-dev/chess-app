# Deploy Chess Room on Render for free

The live site, <https://chess-room-vudp.onrender.com>, runs this way. **Its free database
expires on 19 January 2027**; see [Before the database expires](#before-the-database-expires).

[DEPLOY.md](DEPLOY.md) describes the split deploy in `render.yaml`: a public
nginx service in front of a private API. Render's free web services cannot
receive private-network traffic and private services have no free plan, so
that layout needs a paid API (about $7/month).

This variant costs nothing. It runs nginx and the API in **one free web
service**, built from [`deploy/render-free/Dockerfile`](../deploy/render-free/Dockerfile)
with the repository root as build context, plus one free Render Postgres.

## How it works

- The image builds the frontend, then puts the API (same `requirements.lock`)
  and nginx (copied from the official `nginx:1.28-bookworm` image) in one
  `python:3.12-slim-bookworm` image. Everything runs as the unprivileged
  `chess` user. `APP_ENV=production` is baked in.
- The nginx site is `frontend/nginx.conf.template` with the resolver and the
  re-resolving upstream replaced by a fixed `127.0.0.1:8000`, so every header,
  body limit and CSP stays identical to the split deploy.
- [`start.sh`](../deploy/render-free/start.sh) runs `alembic upgrade head`
  (free services have no pre-deploy command), starts uvicorn on loopback, waits
  until it answers, then opens nginx on `$PORT`. A visitor who wakes the site
  therefore never gets a page whose API is still starting. If either process
  exits, the container stops. CI builds this image and checks the order
  (`scripts/free_image_check.sh`).
- nginx logs the received `X-Forwarded-For` at the end of each access line,
  for the proxy check below.

## Create it

With the Blueprint: **New > Blueprint**, path `deploy/render-free/render.yaml`
(everything in it is on a free plan; set `CORS_ORIGINS` when asked). Or by hand:

1. **New > Postgres**, plan **Free**, PostgreSQL 17, same region as the web
   service. Copy its **Internal Database URL**.
2. **New > Web Service**, this repository, runtime **Docker**, plan **Free**,
   Dockerfile path `./deploy/render-free/Dockerfile`, Docker context `.`,
   health check path `/`.
3. Environment:

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | the Internal Database URL |
   | `JWT_SECRET` | `openssl rand -base64 32` |
   | `CORS_ORIGINS` | `["https://<service>.onrender.com"]` |
   | `TRUSTED_PROXY_IPS` | the list in `deploy/render-free/render.yaml` (see below) |

## Trusted proxies

Checked on the live service (Dec 20 2026) with a forged `X-Forwarded-For:
192.0.2.1`. nginx's own peer is `127.0.0.1` (Render's proxy reaches the
container over loopback), and the header nginx received was:

```
192.0.2.1,<client IP>, <Cloudflare address>, 10.x.x.x
```

nginx appends `127.0.0.1`, and the API's peer is `127.0.0.1`. So the
Blueprint sets `TRUSTED_PROXY_IPS` to `"127.0.0.1"`, `"10.0.0.0/8"` and
Cloudflare's ranges (as in DEPLOY.md step 7): the API keys limits on the
right-most untrusted hop, the real client, and ignores the forged value.
Recheck Cloudflare's list (<https://www.cloudflare.com/ips/>) now and then.
If the shape ever changes, set the variable back to `[]` (one shared budget,
safe) and check again.

## Free-tier limits

- The service sleeps after 15 minutes without traffic; the next visit waits
  about a minute while it starts (and migrations run again, as a no-op). The
  container itself needs about 35 s of that (local test at 0.1 CPU).
- Free Postgres expires 30 days after creation, has no backups, and there can
  be only one per workspace. See the next section.
- 512 MB and a fraction of a CPU are shared by nginx, the API and the
  computer-opponent worker, so Hard computer replies take about 2 s and search
  fewer plies (measured locally at 0.1 CPU, see docs/perf/ENGINE_AI.md). The
  worker starts with the API, which slows other requests for the first ~8 s.
- One instance only. Live games and sockets drop on each deploy or sleep.

## Before the database expires

Render's rules ([free plan](https://render.com/docs/free), read 21 Dec 2026):
30 days after creation a free database becomes inaccessible. Upgrading it to a
paid plan within the next 14 days brings it back; after that Render deletes it
with all its data. Render emails a warning before each date. For the live site
that means **inaccessible from 19 January 2027, deleted about 2 February 2027**.

Without its database the site still shows its pages, but nobody can sign in or
play, and after its next sleep it does not start at all.

There are two ways on. Both start with a dump. The commands were tested
against local PostgreSQL 17 databases with different owners; the Render steps
come from Render's docs and have not been tried yet.

### 1. Make a dump and prove it restores

Docker Desktop must be running. The dump holds emails and password hashes:
keep it out of the repository and do not share it.

1. In Render, open **chess-room** and suspend it, so no games are added after
   the dump. The site is down from here until the last step.
2. Open **chess-db** > **Info** > **Networking** and allow your own IP address
   (`<your IP>/32`; `curl -4 https://api.ipify.org` prints it).
3. On the same page copy the **External** database URL, then in the Mac
   Terminal:

   ```bash
   mkdir -p ~/chess-backup && cd ~/chess-backup
   OLD='<External Database URL>'
   docker run --rm postgres:17-bookworm pg_dump --clean --if-exists --no-owner --no-acl "$OLD" > chess.sql
   grep "database dump complete" chess.sql
   ```

   The last command must print a line. If it prints nothing, the dump is not
   complete: stop and run it again.
4. Restore it into a throwaway local database and compare the counts:

   ```bash
   COUNTS='SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM games) AS games, (SELECT count(*) FROM moves) AS moves'
   docker run --rm postgres:17-bookworm psql "$OLD" -c "$COUNTS"

   docker run -d --name chess-check -e POSTGRES_PASSWORD=check postgres:17-bookworm
   sleep 10
   docker exec -i chess-check psql -U postgres -q -o /dev/null -v ON_ERROR_STOP=1 -1 < chess.sql
   docker exec chess-check psql -U postgres -c "$COUNTS"
   docker rm -f chess-check
   ```

   Both tables of counts must be the same and there must be no `ERROR` line.
5. Copy `chess.sql` to a second place, such as an external drive.

`--no-owner --no-acl` matter: a new database has a different user name, and
without them the restore stops at the first table.

### 2a. Pay: keep the same database

In `deploy/render-free/render.yaml` change the database's `plan: free` to
`plan: 0.1c-256mb` ($6/month plus storage on 2026-12-20; check
[the price](https://render.com/pricing)) and push it to the branch the
Blueprint follows. Change the file, not only the dashboard: the next Blueprint
sync overwrites dashboard changes. Then remove your IP address and resume
**chess-room**. Render's docs do not say outright that the data is kept, which
is why the dump comes first.

### 2b. Stay free: replace the database

Do this before the expiry date. **Step 1 cannot be undone**: Render keeps no
copy of a deleted database, so `chess.sql` is then the only one. Do not start
until part 1 has worked completely.

1. **chess-db** > **Info** > **Delete Database**.
2. Open the Blueprint's page and click **Manual sync**. Render creates
   `chess-db` again, empty, and points `DATABASE_URL` at it. (If the site was
   set up by hand instead, create the database as in [Create it](#create-it)
   and paste its Internal URL into `DATABASE_URL`.) Keep `JWT_SECRET` as it
   is, or everyone is signed out.
3. If the sync started **chess-room**, suspend it again.
4. Allow your IP address on the new database, copy its **External** URL, and
   restore:

   ```bash
   cd ~/chess-backup
   NEW='<new External Database URL>'
   docker run --rm -i postgres:17-bookworm psql -q -o /dev/null -v ON_ERROR_STOP=1 -1 "$NEW" < chess.sql
   docker run --rm postgres:17-bookworm psql "$NEW" -c "$COUNTS"
   ```

   The restore is all or nothing, and it replaces whatever tables are there,
   so check that `NEW` is the new database. If it stops with an `ERROR`,
   nothing was changed and it can be run again. If the Terminal was closed
   since part 1, set `COUNTS` again first.
5. Compare the counts with part 1, remove your IP address, and resume
   **chess-room**. Sign in with an old account to check.
6. The new database also lasts 30 days. Write its date at the top of this
   page and set a reminder.
