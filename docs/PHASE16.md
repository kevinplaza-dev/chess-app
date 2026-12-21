# Phase 16 — documentation, screenshots and deployment preparation

> Later status: findings P16-01, P16-06 and P16-10 were fixed in the final review; see
> [FINAL_REVIEW.md](FINAL_REVIEW.md). Their status cells below are updated; the rest is the Phase 16 record.

Phase 16 finishes the fifth area of the independent review of Phase 14,
documentation and presentation, and prepares a deployment without making
one. It adds current screenshots, an architecture document, a Render
Blueprint with a deployment guide, an environment-variable reference and a
licence audit, and rewrites the README around them.

No screen or API behaviour changed. The one build change is that
`npm run build` now also writes a licence file into `dist/` (P14-36).
**Nothing was deployed and no paid resource was created.**

Evidence files are outside the repository, under
`/mnt/project-files/phase16/`; paths are given in full where they are
cited.

## What changed

### Screenshots

Eight new images in `docs/images/` replace `docs/images/game.png`, which
predated themes, profiles and the leaderboard (P15-37):

| File | Shows |
| --- | --- |
| `game-classic.png` | A live rated 10+0 game between two players, Classic theme (README hero) |
| `themes.png` | One position in Classic, Gilded and Nitro side by side |
| `computer.png` | A game against the Easy computer, dark colour scheme |
| `profile.png` | A public profile with ratings and the rating history chart |
| `leaderboard.png` | The Rapid leaderboard with the signed-in player's row highlighted |
| `replay.png` | Replay of a finished game |
| `home.png` | The signed-out home page |
| `phone-game.png` | The live game at 390 x 844 |

How they were made:

- The e2e stack (`compose.e2e.yaml`, its own in-memory database) was seeded
  through the real API: 15 fictional players (`<name>@example.com`) played
  59 rated 10+0 games move by move through matchmaking and the game
  WebSocket, with seeded random results. Six players got abstract avatars
  (circles, stripes, checks; no faces) uploaded through the avatar
  endpoint. No database rows were written by hand.
- Playwright drove the bundled Chromium at 1280 x 800, device scale factor
  2 (one 390 x 844 phone capture), with reduced motion. The capture script
  fails on page errors and logs console errors, warnings and 5xx
  responses; that log was empty for the published set.
- Images were cropped, the theme triptych composed, and each file reduced
  to at most 256 colours and under 400 KB.
- The seeding, avatar, capture and compose scripts are kept outside the
  repository, with steps to regenerate the set:
  `/mnt/project-files/phase16/screens/README.md`.

`docs/images/game.png` was deleted once nothing referenced it.

The whole set was retaken on 2026-12-21, after the logo, header and copy
changed, and `home-signed-in.png` (the signed-in home page) was added. The same
15 players played 101 rated games in bullet, blitz and rapid through the real
API, with moves from the app's own engine, plus a few scripted games for the
screenshots. This time two things were written in the database: account and game
dates, spread over several weeks, and the clocks of the two timed games in play. The phone
image is 390 x 844 at scale factor 1.

### Architecture document

[`ARCHITECTURE.md`](ARCHITECTURE.md) describes the runtime components (one
FastAPI process with REST, two WebSocket endpoints, the clock sweep, the
computer worker pool and a `LISTEN` connection; PostgreSQL for all state),
a move from one browser to the other, authentication, and the intended
Render layout. Each statement names the file it was checked against. The
production layout also has an
[editable FigJam version](https://www.figma.com/board/SPM8gr42p5aKbGfrpqAILK).
The README carries a short summary diagram and links to it.

### Deployment guide, Blueprint and settings reference

- [`render.yaml`](../render.yaml): a free nginx web service (`chess-web`),
  a free PostgreSQL 17 database (`chess-db`) and one paid private API
  service (`chess-api`, `0.5c-512mb`). Kevin chose this shape (docs only,
  paid private API) after Phase 15 showed that Render's free web services
  cannot receive private-network traffic and private services have no free
  plan. The API sets `APP_ENV=production`, gets a generated `JWT_SECRET`,
  and runs `alembic upgrade head` as its pre-deploy command.
  `scripts/test_render_blueprint.py` parses it with PyYAML; Render's own
  validator was not run.
- [`DEPLOY.md`](DEPLOY.md): step-by-step guide for a Mac user. Cost as
  written is $7/month, from [render.com/pricing](https://render.com/pricing)
  accessed 2026-12-20 ($13/month with a paid database). It covers the two
  values Render asks for at creation, checking `APP_ENV=production` from
  the API's shell, confirming the proxy chain with a forged
  `X-Forwarded-For` before setting `TRUSTED_PROXY_IPS`, per-visitor rate
  limits, WebSockets, rollback, stopping the paid service, and that the
  free database expires 30 days after creation with no backups. It states
  that the health check (`/`) only proves nginx is up (P15-23). Every step
  that needs a real deploy is marked UNCONFIRMED.
- [`ENVIRONMENT.md`](ENVIRONMENT.md): every setting with its default,
  allowed values, production checks, effect, and where it is set (`.env`,
  compose, e2e, Render).

### Licence audit and P14-36

Audit: `/mnt/project-files/phase16/licenses/LICENSE_AUDIT.md`.

- All 48 third-party piece SVGs are byte-identical to the upstream files
  (sha256 compared), and each set's licence and attribution in
  [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) matches upstream.
  The CC BY 4.0 set has creator, licence link, source and modification
  note.
- **P14-36 fixed.** The minifier strips licence comments, so React, React
  DOM, React Router, scheduler, zod, cookie and set-cookie-parser shipped
  without their MIT notices. `frontend/scripts/collect-licenses.mjs` now
  runs at the end of `npm run build` and writes
  `dist/licenses/THIRD_PARTY_LICENSES.txt` (10 npm packages and 4 piece
  notices). It fails the build if a production package has no licence file.
  The production nginx image serves it at `/licenses/THIRD_PARTY_LICENSES.txt`.
  The entry chunk is byte-identical before and after (same hash).
- Python runtime dependencies are all permissive except psycopg and
  psycopg-binary 3.3.6 (LGPL-3.0-only), used unmodified as a separately
  installed library. Running the API as a hosted service creates no
  obligation. If the image is ever distributed, the GPLv3 text that the
  LGPL incorporates and the licences of psycopg-binary's bundled native
  libraries are not in the image.
- Not checked: base-image OS packages. This is an engineering audit, not
  legal advice.

### README

Rewritten for a reader who has not seen the project: status (not
deployed), the screenshots with alt text written from each image, features,
a "Measured results" table whose every number links to its record, a short
architecture summary, the quick start through `scripts/configure_env.py`
(copying `.env.example` by hand leaves `JWT_SECRET` empty and the API
refuses to start), deployment, tests, and a documentation index. The
computer-player line no longer says the search "never blocks the server";
it says what is true: it runs in two separate worker processes with a
15-second timeout. `SECURITY.md` now links to the deploy guide.

## Findings

Type and status follow the Phase 15 table.

| ID | Area | Finding | Type | Severity | Status | File |
| --- | --- | --- | --- | --- | --- | --- |
| P16-01 | Deploy | `TRUSTED_PROXY_IPS=` (empty) is not an empty list: the API refuses to start ("error parsing value for field trusted_proxy_ips") | Defect (reproduced: `Settings()` in the test image with `TRUSTED_PROXY_IPS=` raises `SettingsError`) | Low | Fixed in the final review (`ecb2b03`): an empty value now means `[]` | `backend/app/config.py` |
| P16-02 | Deploy | `/docs` through nginx returns the React app with 200 in every environment, so the public URL cannot prove production mode | Limitation | Info | Documented: `DEPLOY.md` step 6 checks `APP_ENV` from the API's shell instead | `frontend/nginx.conf.template` |
| P16-03 | Docs | `.env.example` omits six optional settings (`JWT_ISSUER`, `JWT_AUDIENCE`, `ACCESS_TOKEN_SECONDS`, `REFRESH_TOKEN_DAYS`, `BCRYPT_ROUNDS`, `FORFEIT_GRACE_SECONDS`); they keep their defaults | Suggestion | Info | Listed in `ENVIRONMENT.md`; `.env.example` unchanged | `.env.example` |
| P16-04 | UI | The replay page's player strips show a letter avatar for players who have an uploaded avatar (`replay.png`: marco_d and ravi_n) | Observed in screenshots | Low | Not investigated | `frontend/src/pages/ReplayPage.tsx` |
| P16-05 | UI | The rating-history summary starts from the first charted game's rating, not the rating before it ("from 1216 to 1216 over 1 game" with one game; P15-35, Unslop review D2) | Defect (Phase 15) | Low | Proposal needs Kevin (copy or API change) | `frontend/src/components/RatingChart.tsx` |
| P16-06 | UI | At 390 px the header wraps onto three rows (logo, links, Sign out) before the page content (`phone-game.png`) | Observed in screenshots | Low | Fixed in the final review (`3097099`, `d3ecf1b`): two rows below 1100 px; `phone-game.png` retaken | `frontend/src/components/Layout.tsx` |
| P16-07 | Deps | Runtime npm licence text was not in the build (P14-36, P15-38) | Defect | Low | Fixed (`97732fd`) | `frontend/scripts/collect-licenses.mjs` |
| P16-08 | Docs | The README screenshot predated themes, profiles and the leaderboard (P15-37) | Review finding | Low | Fixed (`b314c0e`, this commit) | `docs/images/` |
| P16-09 | Deps | If the API image is ever distributed, psycopg's GPLv3 text and psycopg-binary's bundled native-library licences are missing from it | Limitation | Info | Known limitation; no obligation while hosted | `backend/Dockerfile` |
| P16-10 | Deploy | nginx resolves `API_UPSTREAM` (a fixed `proxy_pass` host) only when it starts. After a `chess-api` deploy the private address can change, and `chess-web` would answer 502 on every `/api/` request while the API logs look healthy. On the first Blueprint apply nginx can also start before the API's name exists and stop with "host not found in upstream" | Risk (not reproduced on Render; follows from nginx's documented resolve-at-start behaviour) | Medium | Fixed in the final review (`a2ec307`): nginx re-resolves the name every 10 s; reproduced and checked locally with `scripts/nginx_redeploy_check.sh` | `frontend/nginx.conf.template` |
| P16-11 | Deploy | `render.yaml` uses the plan names `0.5c-512mb` and (as the paid database option) `0.1c-256mb` from the Blueprint spec; older names are `starter` and `basic-256mb`. Which ones Render accepts was not checked | Uncertainty | Low | The final review checked both names against Render's Blueprint JSON schema (valid; the old names are also accepted). Acceptance by a live Render apply is still unconfirmed | `render.yaml` |

## UNCONFIRMED until a real deploy

From [`DEPLOY.md`](DEPLOY.md#still-unconfirmed-until-a-real-deploy):

- The `X-Forwarded-For` layout and the balancer and private address ranges
  on Render, and so the right `TRUSTED_PROXY_IPS` value.
- Whether a client can reach Render's balancer without Cloudflare.
- Whether a custom domain adds a hop.
- That `PORT=8000` matches the port `fromService ... hostport` reports.
- That Render accepts `render.yaml` as written.
- That a free database keeps its data when upgraded.
- WebSocket delivery time on Render and the free web service's cold start.
- The production backend image built from the real `backend/Dockerfile`
  with normal TLS (in this environment it was built from a copy that adds
  the sandbox's CA).

- That nginx keeps a stale API address after a `chess-api` deploy
  (P16-10), and that the plan names are accepted (P16-11). The final review
  reproduced P16-10 locally and fixed it; the plan names still need a live apply.

Still open from Phase 15: lowering `public-read` (600 per minute) once
production trusts the proxy, and the proposals listed in
[`PHASE15.md`](PHASE15.md#proposals-that-need-kevin).

## Proposals for Kevin

Not applied; each needs Kevin's approval.

- **nginx run-time lookup of the API (P16-10).** Add a `resolver` and put
  the upstream in a variable so a `chess-api` deploy does not need a
  `chess-web` restart. Changes the nginx config. *Applied in the final
  review (`a2ec307`, with an `upstream ... resolve` block instead of a variable).*
- **One free web service instead of a paid private API.** Run nginx and the
  API in one container on a single free web service, and pay only for the
  database (`0.1c-256mb`, $6/month as of 2026-12-20). That gives durable
  data with backups for less than the current $7/month plan, which keeps a
  free database that expires after 30 days. It also removes the private
  network hop and with it the stale-upstream risk (P16-10). Costs: it reverses Kevin's recorded choice (paid private API), the
  free instance still spins down after 15 idle minutes, needs a new
  Dockerfile stage and a process supervisor, and whether nginx, uvicorn
  and the two computer-search processes fit in the free instance's RAM is
  **unmeasured**.

## Verification (final gate)

| Check | Result |
| --- | --- |
| Backend pytest (`alembic upgrade head && alembic check && pytest -q --cov`), 3 runs | 939 passed, 9 skipped (deep perft) each run; coverage 98.91% |
| `ruff check`, `mypy` | All checks passed; no issues in 57 source files |
| Script tests (`python3 -m unittest discover -s scripts -p 'test_*.py'` at the repo root) | 13 tests OK (includes `test_render_blueprint.py`) |
| Migration round trip (upgrade, downgrade -1, upgrade, downgrade base, upgrade, `alembic check`) | clean; 6 migration tests passed |
| Engine perft (`pytest engine_tests --runslow`) | 415 passed |
| Frontend (`tsc --noEmit`, `npm run test:coverage`) | 46 files, 712 tests passed; statements 98.14%, branches 96.35%, functions 97.2%, lines 99.73% |
| act() warnings in the Vitest log (`--reporter=default`) | 0 |
| `npm run build`, `npm run size`, `npm run docs:links`, `npm run typecheck:e2e` | OK; entry 426.69 kB raw / 131.58 kB gzip (budget 140,000 B); licence file with 14 entries |
| Playwright on the e2e stack, 2 full runs | 14 passed each run (6.4 and 6.2 min) |
| Network smokes (wire, history, computer, matchmaking) | passed |
| `delivery_smoke.py` (100 ms limit) | one worker, 5 runs: max 30.6–40.7 ms; two workers, 3 runs: max 32.6–44.2 ms; dev stack, 2 runs: max 51.8 and 31.2 ms |
| Production images built and started | backend: `APP_ENV=production` without being set, `/docs` 404, `http://` origin refused; frontend: gzip + immutable cache on JS, all security headers, SPA routes 200, `/licenses/THIRD_PARTY_LICENSES.txt` 200 |
| `npm audit`, `pip-audit` (both locks, `--require-hashes`), gitleaks | 0 vulnerabilities; none found; 109 commits, no leaks |

Run on the merged head `c181c63` in a 4-vCPU Linux cloud container (Docker, Chromium 1243, host Node 22). Only documentation changed after that commit. Full log: `FINAL_VERIFICATION.md` in the project files (outside the repository).

Not run: macOS, Node 24 on the host, the Playwright-pinned browser revision, a real Render deploy (the Blueprint was only parsed and unit-tested).

## Plugin use

| Plugin | What it did | Evidence (outside the repo) |
| --- | --- | --- |
| Unslop | Loaded as a skill by the screenshot agent: its screenshot plan (scroll to top, fictional names, no email, seeded data) shaped every image. Its copy rules were applied to the README and this file. | `/mnt/project-files/phase16/screens/README.md` |
| Impeccable | Read-only lens on the screenshots (states, contrast, nothing cut off). | `/mnt/project-files/phase16/screens/contact-sheet.png` |
| Figma | `generate_diagram` made the editable FigJam version of the runtime diagram linked from `ARCHITECTURE.md`. | FigJam board linked in `docs/ARCHITECTURE.md` |
| Elephant Goldfish | Three isolated reviewers (codebase details, implementation readiness, inventive catalyst) checked `ARCHITECTURE.md`, `DEPLOY.md`, `ENVIRONMENT.md` and `render.yaml` against the code. They found two doc blockers (migration step, perft depth) and the nginx stale-upstream risk (P16-10); the doc findings were applied. | `/mnt/project-files/phase16/egm/` |
| Superpowers | Verification before claims in every agent; receiving-code-review to check each Goldfish finding against the code before applying it; the final gate. | `/mnt/project-files/phase16/FINAL_VERIFICATION.md` |
| Ponytail | Rules in every agent brief (smallest complete change, no new dependencies). The licence script uses Node built-ins only. | `/mnt/project-files/phase16/licenses/LICENSE_AUDIT.md` |
| Claude Code Setup | Its Phase 15 recommendations (bundle budget, doc-link check) run in CI and guarded this phase's docs and build. | `/mnt/project-files/phase15/plugins/claude-code-setup/RECOMMENDATIONS.md` |

Install proof for all six plugins (`claude plugin list` and file hashes): `/mnt/project-files/phase15/plugins/INSTALL_PROOF.txt`.
