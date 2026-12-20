# Deploy Chess Room on Render for free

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
  (free services have no pre-deploy command), starts uvicorn on loopback and
  nginx on `$PORT`, and stops the container if either one exits.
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
   | `TRUSTED_PROXY_IPS` | `[]` until the check below |

## Trusted proxies

The API's peer is nginx on `127.0.0.1`; nginx's peer is Render's proxy. Run
DEPLOY.md step 7 against this one service's logs. If the nginx line shows a
`10.x` peer and the `X-Forwarded-For` shape described there, set
`TRUSTED_PROXY_IPS` to the list from step 7 with `"127.0.0.1"` added first.

## Free-tier limits

- The service sleeps after 15 minutes without traffic; the next visit waits
  about a minute while it starts (and migrations run again, as a no-op).
- Free Postgres expires 30 days after creation (then a grace period before
  deletion), with no backups: `pg_dump` it or upgrade before then.
- 512 MB and a fraction of a CPU are shared by nginx, the API and the
  computer-opponent workers, so Hard computer replies are slower than the
  numbers in docs/perf/.
- One instance only. Live games and sockets drop on each deploy or sleep.
