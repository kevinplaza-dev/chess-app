# Chess Room

[![CI](https://github.com/kevinplaza-dev/chess-app/actions/workflows/ci.yml/badge.svg)](https://github.com/kevinplaza-dev/chess-app/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

**A real-time multiplayer chess web app built with React, TypeScript, Python, FastAPI and PostgreSQL.**

**Play it: <https://chess-room-vudp.onrender.com>.** It runs on a free server that sleeps when nobody is using it, so the first page can take about a minute to load.

Chess Room is a portfolio project for playing chess with other people in the browser. It has its own **chess engine written in Python (no `python-chess`)**, accounts, persistent online games with server-side clocks, rated matchmaking, a computer opponent built on its own minimax search, public profiles and a leaderboard.

![A rated 10+0 game in the Classic theme, seen by ana_k as White after eight moves of an Italian Game: the c1 bishop is selected with its five legal moves marked, Black's last move Ba7 is highlighted, and the page shows both players' avatars, ratings and clocks (7:17 and 6:48), Offer draw and Resign buttons, the numbered move list and a five-message chat](docs/images/game-classic.png)

> **Status:** All 16 phases and a final engineering review are complete; see [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md) and [`docs/FINAL_REVIEW.md`](docs/FINAL_REVIEW.md). The live site runs on Render's free plan ([`docs/DEPLOY_FREE.md`](docs/DEPLOY_FREE.md)).

## Screenshots

All screenshots come from the app running locally, with fictional players and games played through the real API ([how they were made](docs/PHASE16.md#screenshots)). The game dates and the clocks of the games in play were then set by hand.

**Themes.** Classic, Gilded and Nitro, set at `/appearance`:

![The same position against the Easy computer in three themes side by side, with the f1 bishop selected and five legal moves marked: Classic with green and cream squares, Gilded with gold and cream squares in a gold frame, and Nitro with violet squares in a rainbow neon frame on a dark background](docs/images/themes.png)

| Computer play | Public profile |
| --- | --- |
| ![An unrated game without a clock against the Easy computer in the Classic theme with the dark colour scheme: Black's knight has just taken on e4, a captured pawn and +1 show beside the computer's name, White's f1 bishop is selected with five legal moves marked, and a Resign button and three-move list sit beside the board](docs/images/computer.png) | ![The public profile of tomas_r: an abstract circle avatar, "Member since November 2026", 17 rated games, then Bullet 1185 (marked provisional), Blitz 1204 and Rapid 1263 side by side with peak, rank and record, and a rapid rating history line chart rising from 1200 to 1263 between Nov 21 and Dec 12](docs/images/profile.png) |

| Leaderboard | Replay |
| --- | --- |
| ![The Rapid tab of the leaderboard: a table of rank, player with avatar, rating, games and win-loss-draw record, headed by tomas_r at 1263, with a "Your rank: #3 of 15 in Rapid" line, a Show my row button, and the signed-in player marco_d's row highlighted and labelled You](docs/images/leaderboard.png) | ![Replay of a finished game, marco_d versus lena_w, White wins by checkmate: the board shows the position after 12.O-O-O with the king's move highlighted and captured pieces beside each name, next to First, Back, Next and Last controls, Flip board and Download PGN buttons, and the move list with 12.O-O-O selected](docs/images/replay.png) |

| Home page (signed out) | Home page (signed in) |
| --- | --- |
| ![The signed-out home page: the headline "Find a game at your rating" with a Create account button and Sign in link, a table of bullet, blitz and rapid time controls below, and a photo-style image of a dark wooden knight and a light pawn on a green board on the right](docs/images/home.png) | ![The signed-in home page of ana_k: Find a rated game and Play the computer buttons, three recent games as small boards of their final positions (a blitz win, a bullet loss and a rapid draw), then Bullet 1169 (marked provisional), Blitz 1241 and Rapid 1163 with win, loss and draw counts beside the account details](docs/images/home-signed-in.png) |

**Phone.** A 390 px wide screen:

![An unrated 3+2 game on a 390 px wide screen, five moves into a Sicilian Defence: a two-row header with the logo, appearance icon, avatar and Sign out on top and Practice, Play, Leaderboard and History below, then the game title, the opponent's clock at 2:43, the full-width board, the player's running clock at 2:27, and Offer draw and Resign buttons, all without scrolling](docs/images/phone-game.png)

## Features

- **Own chess engine:** Legal move generation, check and checkmate, castling, en passant, promotion, stalemate, repetition, move-count draws and insufficient material. Perft tests check node counts against published values: depths 0 to 3 in every test run, 4,865,609 nodes at depth 5 from the start position on every pull request, and the other deep trees weekly.
- **Interactive board:** Click, drag or use the keyboard (arrow keys and Enter); legal destinations are marked; promotion picker; local practice at `/practice`.
- **Accounts and sessions:** Registration, login, logout and session restore; bcrypt password hashes; a short-lived access token in memory and a rotating `HttpOnly` refresh cookie.
- **Online multiplayer:** Private rooms and rated matchmaking. Moves travel over authenticated WebSockets, are versioned and persisted, and survive a reconnect or reload.
- **Timed games:** Bullet, blitz and rapid with server-side clocks (PostgreSQL time), increments and timeout adjudication. In rated games, a player who leaves for 60 seconds while the opponent stays loses.
- **Rated matchmaking and Elo:** A PostgreSQL-backed queue pairs players on the same time control within a widening rating window. Separate bullet, blitz and rapid ratings are settled in one transaction with the result.
- **Computer opponent:** Minimax with alpha-beta pruning and iterative deepening at three levels; Hard also plays out captures (quiescence) and remembers positions it has already searched. Games are private, untimed and unrated. The search runs in a separate, low-priority worker process with a timeout, so it does not run on the API's event loop.
- **Social play:** In-game chat with a basic word filter, draw offers, two-step resignation, rematch with colours swapped, opponent online status, and spectators who follow a game through a secret watch link.
- **Leaderboard:** Paginated rankings per speed with tied ranks, provisional marks under five games, and a "Show my row" shortcut.
- **Public profiles:** Ratings, peak and rank per speed, a rating history chart with a text summary, and the last ten rated games. Profiles do not show email addresses or private games.
- **Avatars:** PNG, JPEG, WebP or GIF uploads. The server checks the real file type, re-encodes to a small WebP without metadata and stores it in PostgreSQL. Players without one get a letter avatar.
- **History, replay and PGN:** Private game history, a replay viewer, PGN download, and PGN import of a validated main line into a personal, unrated archive.
- **Themes and piece sets:** Classic, Gilded or Nitro and one of five piece sets at `/appearance`, with optional effects (sliding pieces, glowing selection, gold sheen, neon frame) that switch off for reduced-motion users. Art credits are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- **Outcome music:** An optional clip with fades when a game you played ends, with an on/off switch and volume at `/appearance`. You supply the clips; see [`docs/OUTCOME_MUSIC.md`](docs/OUTCOME_MUSIC.md).

## Measured results

Each number below links to the record that holds the command and its output.

| What | Result | Source |
| --- | --- | --- |
| Opponent move delivery (100 ms limit) | Slowest move per run 32.9 to 51.3 ms across 7 runs of 30 moves, in a shared 4-vCPU cloud container; while that host was heavily loaded (load average about 7), the final review's slowest move per run was 95.5 to 242.1 ms with one worker (3 of 5 runs over 100 ms) and 133.5 to 192.3 ms with two (all 5 over), and runs over 100 ms under load hit the old and new code alike | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#a-move-end-to-end), [`docs/PHASE15.md`](docs/PHASE15.md#websocket-delivery), [`docs/perf/DATABASE_WEBSOCKET.md`](docs/perf/DATABASE_WEBSOCKET.md#websocket-delivery-100-ms-limit) |
| Entry JavaScript after route-based lazy loading | 606.83 kB (176.50 kB gzip) before, 426.69 kB (131.58 kB gzip) after; CI fails above 140,000 B gzip | [`docs/PHASE15.md`](docs/PHASE15.md#build-output-cd-frontend--npx-vite-build) |
| Signed-out cold load of `/`, throttled to 150 ms RTT and 1.6 Mbit/s, production nginx | Heading shown after 3734 to 3900 ms before, 1146 to 1218 ms after lazy loading and gzip (3 runs each) | [`docs/PHASE15.md`](docs/PHASE15.md#cold-first-load-signed-out) |
| Computer opponent | Easy and Medium reply within 0.1 s and 0.45 s, usually at full depth (Medium can stop on time); Hard stops at 1.5 s, also on the first search, because the worker process starts with the API. Before that change, a move in another game was delivered in 28.8 to 52.7 ms during a Hard search on 4 unthrottled cores; with the API limited to 0.5 CPU (local `docker --cpus` test) warm runs took 25 to 144 ms and the first 188 to 248 ms | [`docs/perf/ENGINE_AI.md`](docs/perf/ENGINE_AI.md) |
| Database queries | Each action runs a fixed number of SQL statements whatever the length of the game or the size of the tables (no N+1; per-move work grows with the sockets in the room, by design); query plans checked with `EXPLAIN ANALYZE` on 6,040 seeded games | [`docs/perf/DATABASE_WEBSOCKET.md`](docs/perf/DATABASE_WEBSOCKET.md) |
| Game-room rendering | A clock tick re-renders only the clock (0.27 ms with 4x CPU throttling); the largest React commit in an 82-ply game was 22.8 ms | [`docs/perf/FRONTEND_RENDERS.md`](docs/perf/FRONTEND_RENDERS.md) |
| Engine correctness | Perft depth 5 from the start position must equal 4,865,609 nodes (run on every pull request) | [`backend/engine_tests/test_perft.py`](backend/engine_tests/test_perft.py) |

Timings come from one shared container and are indicative; byte counts are exact. The latest verified test counts and the commands that produced them are in [`docs/FINAL_REVIEW.md`](docs/FINAL_REVIEW.md).

## Technology stack

| Layer | Tools |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, React Router, zod, hand-written CSS (no Tailwind) |
| Backend | Python 3.12, FastAPI, WebSockets, uvicorn |
| Database | PostgreSQL 17, SQLAlchemy 2.0, Alembic, psycopg 3 |
| Authentication | JWT access tokens, rotating refresh cookie, bcrypt |
| Chess logic | Own Python engine; no third-party chess-rules library |
| Testing | pytest, Vitest, React Testing Library, Playwright, perft, Ruff, mypy |
| Running it | Docker Compose locally; one nginx + API container on Render's free plan |

## Architecture

One FastAPI process serves the REST API, two WebSocket endpoints (players and spectators), two background tasks (the clock sweep and a PostgreSQL `LISTEN` connection), and one computer-player worker process that starts with the API. PostgreSQL holds all state, including rate-limit counters, and its `NOTIFY` wakes the sockets of every process subscribed to a game. There is no Redis or separate queue.

```mermaid
flowchart LR
    browser["Browser: React SPA"] -->|"HTTPS / WSS, same origin"| front["nginx (production) or Vite (development)"]
    front -->|"/api/ and WebSockets"| api["FastAPI: REST, game and watch sockets, clock sweep, computer worker"]
    api -->|"SQL, row locks, pg_notify"| pg[("PostgreSQL 17")]
    pg -.->|"NOTIFY chess_games"| api
```

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) has the full component diagram, a move from one browser to the other, the authentication flow and the production layout on Render, with an [editable FigJam version](https://www.figma.com/board/SPM8gr42p5aKbGfrpqAILK).

## Run locally

### Requirements

- Docker Desktop (or Docker Engine with Docker Compose)
- Python 3, for the local configuration helper
- Node.js 22.12 or later, only for the Playwright browser tests (CI and the frontend image use Node 24)

```bash
git clone https://github.com/kevinplaza-dev/chess-app.git
cd chess-app

# 1. Create .env from .env.example and fill JWT_SECRET with a random 64-character key.
#    Never overwrites a value that is already set.
python3 scripts/configure_env.py

# 2. Build and start the database, migrations, API and frontend.
docker compose up --build -d

# 3. Check that the services started.
docker compose ps
```

Copying `.env.example` by hand leaves `JWT_SECRET` empty, and the API refuses to start; use the script.

Open:

- **App:** http://localhost:5173
- **Play / matchmaking:** http://localhost:5173/play
- **Leaderboard:** http://localhost:5173/leaderboard
- **Local practice:** http://localhost:5173/practice
- **History and PGN:** http://localhost:5173/history (try importing [`examples/fools-mate.pgn`](examples/fools-mate.pgn))
- **API documentation (development only):** http://localhost:8000/docs

To try multiplayer, open the site in two separate browser profiles, sign in with different accounts, pick the same time control and select **Find opponent** in both. Or create a private room and invite the other account.

Stop the app with `docker compose stop`. New to Docker on a Mac? [`docs/DOCKER_MAC.md`](docs/DOCKER_MAC.md) walks through every step.

**Existing installations:** keep your `.env` and PostgreSQL volume when updating. `docker compose down -v` deletes the local database. Never commit `.env` or production credentials.

Every setting, its default and where it is set is listed in [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md).

## Deployment

The live site is one free Render web service, with nginx and the API in the same container, plus a free PostgreSQL database. [`docs/DEPLOY_FREE.md`](docs/DEPLOY_FREE.md) covers creating it, the settings, the free plan's limits, and moving the data before the database expires after 30 days.

[`docs/DEPLOY.md`](docs/DEPLOY.md) and [`render.yaml`](render.yaml) describe a larger layout with a private API service ($7/month per Render's pricing page, accessed 2026-12-20). It has not been applied.

## Tests and quality checks

From the project root, with Docker running:

```bash
# Backend unit, engine and integration tests against a separate test database.
docker compose --profile test run --build --rm test

# Frontend production build and test suite.
docker compose --profile test run --build --rm frontend_test

# Check that the models match the migrations (development stack running).
docker compose exec api alembic check
```

Browser tests (Playwright) run against a disposable e2e stack with its own in-memory database on ports 8100 and 5180, so the development database is never touched. `down -v` here removes only the e2e stack's data:

```bash
docker compose -p chess-e2e -f compose.e2e.yaml up -d --build --wait
cd frontend
npm ci
npx playwright install chromium
npm run e2e
cd ..
docker compose -p chess-e2e -f compose.e2e.yaml down -v
```

The tests refuse a non-loopback `E2E_BASE_URL` (default `http://127.0.0.1:5180`). Set `E2E_SCREENSHOTS=1` to save review screenshots under `frontend/test-results/`, and `APPEARANCE` to a saved appearance JSON to run the contrast tests in one theme, for example (from `frontend/`) `APPEARANCE='{"theme":"gilded","pieces":"classic","effects":true}' npx playwright test history-contrast` (see [`docs/THEMES.md`](docs/THEMES.md)). The full local gate, including the network and delivery smokes, is step 6 of [`docs/DOCKER_MAC.md`](docs/DOCKER_MAC.md). The smokes also refuse a non-loopback API or origin URL unless `SMOKE_ALLOW_REMOTE=1`.

**CI** runs the backend tests (pytest with engine/perft and PostgreSQL integration tests), Ruff, mypy, an Alembic check and the `scripts/` helper tests, plus the frontend type check, Vitest suite, production build, bundle-size budget and documentation link check, on every push to `main`, every pull request, manual runs and a weekly run. A third job starts the e2e stack and runs the Playwright tests in `frontend/e2e/` and the network smokes in `backend/scripts/`. A fourth job builds the production images, including the one the live site runs, and checks that it never shows a page before the API answers. The 100 ms delivery smoke stays a local step because shared runners are too noisy. The deep perft trees beyond start position depth 5 run only in the weekly and manual runs. A separate security workflow audits the Python and npm dependencies and scans the git history for secrets. Exact commands, counts and measurements for each phase are in the phase records.

## Repository layout

```text
chess-app/
├── backend/
│   ├── app/
│   │   ├── api/           # Auth, boards, games, matchmaking, history, profiles, sockets
│   │   ├── chess/         # Own chess engine, notation and minimax search
│   │   ├── db/            # Models and database access
│   │   └── services/      # Clocks, ratings, matchmaking, computer worker, rate limits
│   ├── alembic/           # Database migrations
│   ├── engine_tests/      # Chess rules and perft tests
│   ├── scripts/           # Network smokes and benchmarks (engine, seeded database)
│   └── tests/             # API and integration tests
├── frontend/
│   ├── src/components/    # Board, pieces, clocks, layouts
│   ├── src/pages/         # Practice, matchmaking, game, auth, leaderboard, profile
│   ├── src/test/          # UI and client tests (Vitest)
│   └── e2e/               # Browser tests (Playwright) for the e2e stack
├── scripts/               # Environment setup, config tests, production image checks
├── docs/                  # Architecture, deployment, settings, phase records, images
├── .github/workflows/     # CI, browser tests, dependency and secret scans
├── deploy/render-free/    # Image and Blueprint of the live site (Render free plan)
├── compose.yaml           # Development and test services
├── compose.e2e.yaml       # Disposable e2e stack for browser tests and network smokes
├── render.yaml            # Blueprint for the paid two-service layout (not used)
└── .env.example           # Example configuration (safe to commit)
```

## Current limitations

- The live site sleeps when idle, runs on about a tenth of a CPU, has no database backups, and its free database expires every 30 days ([`docs/DEPLOY_FREE.md`](docs/DEPLOY_FREE.md#before-the-database-expires)). A deploy or a sleep drops live games' connections.
- Login lockout across many addresses and private-room spam against another account are documented limits with proposals, not fixes ([`SECURITY.md`](SECURITY.md#known-limits), [`docs/PHASE15.md`](docs/PHASE15.md#abuse-measurements)).
- PGN import keeps one main line; comments and variations are dropped, and size limits apply.
- Matchmaking favours correctness over high queue throughput.
- Each spectator adds about 3 to 9.5 ms of server work to every move in its game (measured with 4, 16 and 48 spectators); rooms with more than a few spectators can push move delivery past 100 ms on a busy host ([`docs/perf/DATABASE_WEBSOCKET.md`](docs/perf/DATABASE_WEBSOCKET.md#spectator-fan-out-found-and-partly-fixed)).
- Avatars: at most 2 MB, 2048 x 2048 pixels and 10 uploads per hour.
- At 320 x 568 the player's own clock needs a short scroll below the board; from 375 x 667 up it fits ([`docs/FINAL_REVIEW.md`](docs/FINAL_REVIEW.md)).

## How it was built

Built with AI coding assistants. I designed the phase plan, set the requirements, and reviewed and tested each phase before moving on.

The assistants' working notes (`AGENTS.md`, `docs/CODEX_HANDOFF.md`) are kept out of the public repository on purpose (see `.gitignore`). Contributors find the same information in [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) and the commands in this README.

## Project documentation

**Start here**

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — components, a move end to end, authentication, production layout
- [`docs/DEPLOY_FREE.md`](docs/DEPLOY_FREE.md) — how the live site is deployed, and what to do before its database expires
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — the paid two-service layout on Render (not used) and its costs
- [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) — every setting, its default and where it is set
- [`SECURITY.md`](SECURITY.md) — reporting a vulnerability, the protections in place and known limits
- [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) — piece art, font and icon credits; the build also ships `licenses/THIRD_PARTY_LICENSES.txt`
- [`DESIGN.md`](DESIGN.md) — design system: Manrope, palette, themes and components
- [`docs/DOCKER_MAC.md`](docs/DOCKER_MAC.md) — step-by-step Docker setup on macOS

**Phase records**

- [`docs/FINAL_REVIEW.md`](docs/FINAL_REVIEW.md) — final engineering review: findings, fixes, verification counts and remaining limits
- [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md) — goals, milestones and phases
- [`docs/PHASE16.md`](docs/PHASE16.md) — screenshots, architecture doc, deployment guide, licence audit
- [`docs/PHASE15.md`](docs/PHASE15.md) — performance, maintainability, test quality and production hardening
- [`docs/PHASE14.md`](docs/PHASE14.md) — security review: findings, fixes and new limits
- [`docs/PHASE13_1_REVIEW.md`](docs/PHASE13_1_REVIEW.md) — Phase 13.1 stabilization review
- [`docs/PHASE13.md`](docs/PHASE13.md) — browser tests in CI, coverage, and the every-phase review
- [`docs/PHASE12.md`](docs/PHASE12.md) — leaderboard, public profiles and avatars
- [`docs/PHASE11.md`](docs/PHASE11.md) — spectators, chat, draws, resignation and rematch
- [`docs/PHASE10.md`](docs/PHASE10.md) — computer opponent and search design
- [`docs/PHASE9.md`](docs/PHASE9.md) — game history, replay and PGN
- [`docs/PHASE8.md`](docs/PHASE8.md) — matchmaking and ratings
- [`docs/PHASE7.md`](docs/PHASE7.md) — persistent clocks and opening deadlines
- [`docs/SIMPLIFY.md`](docs/SIMPLIFY.md) — post-Phase 12 cleanup
- [`docs/THEMES.md`](docs/THEMES.md) — how themes, piece sets and effects work, and how to add one
- [`docs/OUTCOME_MUSIC.md`](docs/OUTCOME_MUSIC.md) — outcome music and how to use your own clips

**Engineering write-ups**

- [`docs/perf/ENGINE_AI.md`](docs/perf/ENGINE_AI.md) — engine and computer-opponent profiling
- [`docs/perf/DATABASE_WEBSOCKET.md`](docs/perf/DATABASE_WEBSOCKET.md) — SQL per action, `EXPLAIN ANALYZE`, delivery and spectator load
- [`docs/perf/FRONTEND_RENDERS.md`](docs/perf/FRONTEND_RENDERS.md) — React re-renders in the game room
- [`docs/AUTH_TIMEZONE_FIX.md`](docs/AUTH_TIMEZONE_FIX.md) — UTC refresh-cookie fix and regressions
- [`docs/TEARDOWN_FIX.md`](docs/TEARDOWN_FIX.md) — shielding WebSocket teardown from cancellation

---

**Created by Kevin Plaza** · Computer Science student
