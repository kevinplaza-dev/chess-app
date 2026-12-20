# Chess Room final review (stable release, Dec 20 2026)

This is the last engineering review after Phases 1-16. It finishes the Phase 15
performance work with real profiling, fixes the phone header and the accessibility
defects that were measurable, prepares the Render deploy, and brings the docs in
line with the code. No features were added. The stack, the architecture, the
custom engine and the database schema stay as they were; migration 0009 only drops
a duplicate index.

Base: PR 12 head `e1d8402` (Phases 1-16). Release head: the commit that adds this
file. The diff is 44 commits, about 50 files.

Nothing was deployed and no paid resource was created. Every number below comes
from a command run during this review. Where a result depends on Render, it says so.

## How the review was run

- **Builders**, each owning a separate set of files and working in its own git
  worktree: engine and AI, database and WebSocket, frontend renders, mobile and
  accessibility, deployment, docs.
- **Independent reviewers** who wrote none of the code. Six area reviews (backend,
  engine, database/WebSocket, frontend, security/deploy, docs/tests), a re-review
  of the fix round, an adversarial security pass and a whole-release rating.
- **Three fix agents** for what the reviewers found.
- **The full regression gate**, run on the merged result (below).
- **Plugins:** Ponytail (small changes), Superpowers (verification before
  completion, TDD for the code fixes, code review) and Impeccable (UI work). Every
  agent read the SKILL.md files and recorded their sha256 in its report.

Evidence (raw outputs, screenshots, scripts and each agent's report) is kept with
the review archive, outside the repository. Measurement scripts that are worth
re-running are committed: `backend/scripts/bench_engine.py`, `seed_perf.py`,
`fanout_smoke.py` and `scripts/nginx_redeploy_check.sh`.

## Findings and fixes

Severity is for the release. "Pre-existing" means the defect was already in `e1d8402`.

| ID | Severity | Finding | Status |
| --- | --- | --- | --- |
| D-01 | High (pre-existing) | nginx resolved `API_UPSTREAM` once, at start. After an API redeploy to a new address, every `/api/` request got 502 until nginx restarted, and nginx would not start before the API's name existed. Reproduced in Docker. | Fixed: `upstream` with `server … resolve` and a `resolver` taken from `/etc/resolv.conf` (a2ec307) |
| DEP-R1 | High (introduced by the D-01 fix, caught in review) | nginx's resolver ignores search domains. Render's `hostport` is a bare name, so the first fix would probably have made every `/api/` call fail on Render. Reproduced with a search domain and `ndots:1`. | Fixed: a second, `backup` server line holds the name plus the first search domain; nothing is looked up at start (6327725). `scripts/nginx_redeploy_check.sh` covers Docker names, a Render-shaped search domain, an API that starts 20 s after nginx, and a redeploy. A new CI job runs it on the production images (740b9eb). |
| A11Y-01 | Medium (pre-existing) | Signed-in header took 3 rows on phones (169 px on board pages); the player's own clock was below the fold on a 375×667 screen | Fixed: 2 rows (99 px) below 1100 px, 1 row above; own clock visible at 375×667 (3097099, d3ecf1b) |
| FE-1 | Medium (introduced, caught in review) | With 125-150% text, the new header overlapped the wordmark and pushed History off screen at 320/375 px | Fixed: account links in their own `Account` nav, in normal flow, wrapping when needed (e4136aa). E2E checks 125%/150% text (235bef6) |
| A11Y-02/03/04 | Medium/Low (pre-existing) | Board squares 34.8 px at 320 px; header icon links 20×44 targets | Fixed: 37.3 px squares; 44×44 targets |
| DB-1 | Medium (pre-existing) | Every spectator reloaded the full game state on the players' event loop after each commit. With 4+ spectators the opponent's delivery went over 100 ms on the loaded test host | Mitigated for large rooms: spectators woken by one commit share one load (15ed60f). Opponent mean at 16 spectators 183/167 → 141/137 ms, at 48 spectators 390/274 → 203/243 ms (two runs each). Not fully fixed: each spectator still costs about 3-9.5 ms per move. |
| D-02 | Medium (pre-existing) | An empty `TRUSTED_PROXY_IPS=` stopped the API | Fixed: empty means `[]` (ecb2b03) |
| ENG-R1 | Medium (documentation) | The docs said a live move stays well under 100 ms during a Hard search, but that was measured on 4 unthrottled cores. With the API limited to 0.5 CPU (the planned Render plan), live moves took 25-248 ms | Documented as an operational risk, with the 1 CPU result (31-77 ms). Needs a live check |
| BE-2 | Low/Medium (pre-existing) | `clock_worker` died silently on any non-database error (flag timeouts and forfeits stopped, `/health/ready` stayed 200); one bad game failed the whole flag batch | Fixed: logs and keeps running, one savepoint per flagged game, a failing game's traceback logged once (d202f63, cc605b7) |
| DB-2 | Low (pre-existing) | `Game.rated.is_(True)` compiles to `rated IS true`, so PostgreSQL never used the `ix_games_active_rated_*` partial indexes | Fixed: bare `Game.rated` (column is NOT NULL). Queue lookup 0.349 → 0.064 ms, forfeit sweep 0.843 → 0.134 ms (EXPLAIN ANALYZE, 2,000 extra active games) |
| DB-3 | Low (pre-existing) | `ix_rating_changes_user_id` duplicated the prefix of a composite index | Fixed: migration 0009 drops it; plans and timings unchanged |
| SA-1 | Medium (pre-existing) | Socket caps are per process (128 total, 4 per account). About 32 accounts holding idle sockets can refuse every new game or watch socket | Documented in SECURITY.md and DEPLOY.md; not fixed |
| D-03 | Medium (pre-existing) | While `TRUSTED_PROXY_IPS=[]`, the whole site shares 60 game-socket opens per minute (socket 61 got 403); reconnects after an API deploy can be refused for up to a minute | Documented; fixed by setting `TRUSTED_PROXY_IPS` after the live check in DEPLOY.md step 7 |
| D-04/D-05 | Low | The private API has only a TCP health check; Alembic takes no lock, so two overlapping deploys could race a migration | Documented |
| Docs | Low | PROJECT_PLAN marked Phases 15-16 pending; README described a 3-row header and an nginx restart after each API deploy; the migration count, delivery and engine claims were stale or too broad | Fixed |
| A11Y-05 | Low | axe 2.5.3 on the a1-a8 squares: the visible rank digit isn't a separate word in names like "a8, black rook" | Not changed: the name already contains the coordinate, and the board markup is well tested |
| FE-perf | Low | Chat and presence frames re-render the whole room (11.1 ms of commits at 4× throttle per chat message); every move renders the board twice (`setPromotion([])`) | Not changed: chat is limited to 5 per 10 s, and both costs are a few ms |

The reviewers also checked these and found no problem: no N+1 queries anywhere
(statement counts per action stay constant, guarded by `test_query_counts.py`).
The connection pool is fine: at most 11 connections per process, about 22 during a
deploy overlap, against Render's 100. The WebSocket client's backoff, jitter and
listener cleanup are correct. Over 82 plies there were no listener or timer leaks.
A clock tick re-renders only the clock. The search never blocks the event loop.
The engine's perft counts match the published values. render.yaml uses valid keys
and plan names according to Render's spec and JSON schema. Auth, CSRF, WebSocket
origin and first-frame checks, watch-link secrecy, and authorization on game
actions all hold.

## Performance: before and after

Only three changes were made for performance. Each one has a before/after with
the same command. Everywhere else the numbers were already fine, so nothing was
changed.

| Area | Measure | Before | After | Record |
| --- | --- | --- | --- | --- |
| Matchmaking queue lookup | EXPLAIN ANALYZE, seeded DB + 2,000 active games | 0.349 ms (seq scan) | 0.064 ms (partial index) | docs/perf/DATABASE_WEBSOCKET.md |
| Forfeit sweep | same | 0.843 ms | 0.134 ms | same |
| Opponent delivery, 16 / 48 spectators | `fanout_smoke.py`, mean of two runs each | 175 / 332 ms | 139 / 223 ms | same |

Measured with no change needed (full tables in docs/perf/):

- **Engine:** perft runs at 86k-103k leaves/s, and the counts match the published
  values.
- **Computer replies:** over 5 runs × 6 positions, Easy took ≤ 4 ms, Medium ≤ 0.45 s
  and Hard ≤ 1.50 s. Hard is limited by time and reaches 4 of 5 plies. The first
  reply after a start takes 2.7 s while a worker process starts.
- **Event loop during two Hard searches:** lag median 0.15 ms, max 4-13 ms.
- **Live move during a Hard search:** 28.8-52.7 ms unthrottled. With 0.5 CPU it is
  25-248 ms; see ENG-R1.
- **React:** a clock tick costs 0.27 ms at 4× CPU throttle. The largest commit in
  an 82-ply game was 22.8 ms. The heap went from 4.9 to 6.0 MB over 82 plies with
  no leaks.
- **Database:** typical players get 0.15-0.8 ms index plans on 6,040 seeded games
  and 432,722 moves.
- **Entry bundle:** 426.80 kB raw / 131.59 kB gzip, the same as after Phase 15 (the review changed only CSS and one wrapper element).

## Verification (release head)

Host: shared 4-vCPU cloud container, Docker 29.9.3. Python 3.12 in the backend
image. Node 22.23.5 on the host (CI and the Dockerfile use Node 24). Playwright
drives the preinstalled Chromium (`CHROMIUM_PATH=/opt/pw-browsers/chromium`).
Commands use `COMPOSE_FILE=compose.yaml:<cloud override>`; the cloud override only
adds the build proxy's CA, and CI and macOS use plain `compose.yaml`.

All steps ran on the merged result (`916de74`). After that, GitHub CI on the PR found three problems that the local gate missed, all fixed: the nginx check's fixed 8 s wait was too short on GitHub's runner (it now waits up to 30 s); an older avatar test asserted an effect cleanup too early; and the 320 px header had about 2 px of slack, so CI's Chromium wrapped it to 4 rows (the CSS now leaves room for a wider fallback font). Every CI job passed at `da786e5`: backend, frontend, Playwright and smokes, the production nginx image, npm audit, pip-audit and gitleaks.

| # | Command | Result |
| --- | --- | --- |
| 1 | `docker compose --profile test run --rm -e COVERAGE_FILE=/tmp/.coverage test sh -ec "alembic upgrade head && alembic check && pytest -q --cov"` | **952 passed, 9 skipped** (the 9 are deep perft, run in step 4), coverage 98.91% (gate 97.8%), "No new upgrade operations detected". 408 s |
| 2 | `ruff check --no-cache app alembic tests engine_tests scripts` and `mypy` (strict, as configured) | "All checks passed!", "Success: no issues found in 57 source files" |
| 3 | Migration round trip on the test DB: `upgrade head`, `downgrade -1`, `upgrade head`, `downgrade base`, `upgrade head`, `alembic check`, `pytest tests -k migration` | 0009 (head) → 0008 → 0009 → base → 0009, check clean, **7 migration tests passed** |
| 4 | `pytest engine_tests --runslow -q` (deep perft) | **415 passed**, 223 s |
| 5 | `python3 -m unittest discover -s scripts -p 'test_*.py'` (repo root: environment helper, e2e compose, Render blueprint, nginx template) | **16 tests OK** |
| 6 | `cd frontend && npm ci && npm audit` | **0 vulnerabilities** |
| 7 | `npm run test:coverage` | **47 files, 713 tests passed**; statements 98.19%, branches 96.41%, functions 97.4%, lines 99.73% |
| 8 | `npm run build` (`tsc --noEmit && vite build` + licence file), `npm run size`, `npm run typecheck:e2e`, `npm run docs:links` | all rc 0; entry chunk 426,795 B raw / 131,591 B gzip (budget 140,000); "relative links ok" |
| 9 | `docker compose -p chess-e2e -f compose.e2e.yaml up -d --build --wait`, then `npx playwright test` (real Chromium) | **15 passed** (10 files, incl. the new mobile-header spec), 7.4 min |
| 10 | Network smokes in the e2e API container: `wire`, `history`, `computer`, `matchmaking` | all passed; computer: live move 36.8 ms, Hard reply 1.53 s |
| 11 | `delivery_smoke.py` × 5 (100 ms limit), load average 1.8-2.5 | max per run 41.2 / 34.8 / 40.6 / 39.8 / 40.0 ms, means 30.6-34.6 ms |
| 12 | Production images (`--target production`, both Dockerfiles); `printenv APP_ENV` | build rc 0; `production` |
| 13 | `sh scripts/nginx_redeploy_check.sh <web image> <api image>` (production nginx + API + postgres) | rc 0: 200 on every probe for a Docker name, a Render-shaped search domain, an API started after nginx, across 3 redeploys |
| 14 | `pip-audit --strict --require-hashes --disable-pip -r requirements.lock` and `-r requirements-dev.lock` | "No known vulnerabilities found" (both) |
| 15 | gitleaks v8.30.1 (digest-pinned image from security.yml) `git --log-opts=--all` | 155 commits scanned, **no leaks found** |
| 16 | `docker compose --profile test build` (every compose image) | rc 0 |

No test was deleted, skipped or weakened, and the coverage thresholds are unchanged (checked by the docs/tests reviewer). The new tests were each seen failing against a deliberate regression before they were accepted: query counts, shared spectator load, link rotation, clock worker, render counts, mobile header, nginx check.

Counts compared with the Phase 15-16 report: backend 939 → 952 (13 new tests for the fixes above), Vitest 712 → 713, Playwright 14 → 15, script tests 13 → 16.

## Not verified here

- **Anything on Render:** the private DNS behaviour (the main remaining
  deployment risk), `X-Forwarded-For` shape and ranges, the `TRUSTED_PROXY_IPS`
  value, `render blueprints validate`, `wss://` through Render's TLS, free-tier
  spin-down and cold start, latency on the 0.5 CPU plan, dashboard labels, and
  that `COPY --chmod` works in Render's builder.
- **The new `nginx-image` CI job:** it has not run on GitHub yet. It runs on the
  PR.
- **Platforms not tested:** macOS Docker Desktop, Safari/iOS, Firefox, real phones,
  screen readers and browser zoom. Large text was checked with a root font-size
  override, not on a device.
- `ruff format --check` reports 4 files that were already unformatted at `e1d8402`.
  It is not a CI step.

## Needs a real deployment (in order)

1. Apply the Blueprint and run `curl $SITE/api/v1/leaderboard` right away, then
   again after an API redeploy (DEPLOY.md section 3).
2. Confirm the proxy chain and set `TRUSTED_PROXY_IPS` (step 7). Until then every
   per-address limit is shared site-wide.
3. Measure live-move latency during a Hard computer game. If it is over 100 ms,
   move the API to a 1 CPU plan.
4. Before day 30, upgrade the free Postgres (or `pg_dump` it), because it expires.
5. Watch socket counts and 1013 refusals (SA-1).

## Remaining limitations

- Single API instance. Spectators cost each other delivery time (about 3-9.5 ms
  per spectator per move). A full fix needs one broadcaster per game.
- Hard strength depends on the CPU: there is no transposition table or quiescence
  search, and the previous best move is not tried first.
- Socket caps are per process and per account, not per address (SA-1). Login
  lockout by many addresses and private-room spam are as documented in SECURITY.md.
- The free database expires after 30 days and has no backups.
- The docs are long: about 20 phase records. Start from README.md,
  docs/ARCHITECTURE.md and docs/DEPLOY.md.

## Rating

- **Independent whole-release reviewer** (fresh agent, read-only): 6.5/10 as a production-ready product and 8.5/10 as an undergraduate portfolio project. The main reasons it held back: the deploy is unproven, socket polling and the per-frame rate-limit write were never load-tested, the AI has no transposition table or quiescence search, `GameRoom` holds a lot of state, and there are many docs.
- **Mine: 8/10 for the application, 9/10 as a portfolio project.**
  - The code is server-authoritative and carefully tested. The engine is verified by perft, and the gate above is broad and green.
  - Every performance claim now has a command behind it, and the docs say where a claim stops.
  - Production readiness is closer to 7/10 until the five live checks above are done. The nginx-to-API path on Render and the 0.5 CPU plan are real risks, and the shared rate-limit budget makes the site easy to throttle until `TRUSTED_PROXY_IPS` is set.
  - After those checks pass, with a paid database, I would rate it 8.5.
