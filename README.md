# Chess Room

[![CI](https://github.com/kevinplaza-dev/chess-app/actions/workflows/ci.yml/badge.svg)](https://github.com/kevinplaza-dev/chess-app/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

**A full-stack, real-time multiplayer chess application built with React, TypeScript, Python, FastAPI, and PostgreSQL.**

Chess Room is an in-development web app for playing chess with other people. It includes a **custom chess engine written in Python (without `python-chess`)**, interactive boards, authenticated accounts, persistent online games, server-controlled clocks, rating-based matchmaking, and a computer opponent built on its own minimax search.

![A live rated 10+0 game in the Classic theme, seen by White after the Italian opening (1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6): the d2 pawn is selected with its two legal moves marked, Black's last move is highlighted, and the page shows both players' clocks and ratings, the move list and a short chat exchange](docs/images/game-classic.png)

> **Project status:** Active development — **Phase 15 (performance, test quality and production hardening) completed** ([`docs/PHASE15.md`](docs/PHASE15.md)). The repository is a working development build, not yet a publicly deployed production service.

## Features

### Implemented

- **Custom chess engine:** Legal move generation, check and checkmate, castling, en passant, pawn promotion, stalemate, repetition, move-count draws, and insufficient-material detection.
- **Interactive board:** Select or drag pieces, see legal destinations, choose promotions, and practice locally at `/practice`.
- **Accounts and sessions:** Registration, login, logout, session restoration, password hashing, and access/refresh token handling.
- **Online multiplayer:** Two-player private rooms, WebSocket-based position updates, persistent moves, and reconnect handling.
- **Timed games:** Bullet, blitz, and rapid formats with authoritative server clocks, increments where applicable, and timeout adjudication.
- **Rated matchmaking:** A PostgreSQL-backed queue that pairs players on the same time control using a widening rating window; queue cancellation on navigation and page exit.
- **Elo ratings:** Separate bullet, blitz, and rapid ratings with transactional updates after eligible rated games.
- **Game history and replay:** Private game history, forward/back controls, direct move selection, and board flipping.
- **PGN import/export:** Download completed games or import a validated main line into a separate personal, unrated archive.
- **Computer opponent:** Minimax search with alpha-beta pruning and iterative deepening at three difficulty levels. Games are private, untimed and unrated, and the search runs in a separate worker process so it never blocks the server.
- **Social play:** In-game chat with a basic word filter, draw offers, two-step resignation, rematches with colours swapped, and opponent online/offline status.
- **Spectators:** Players share a secret watch link; signed-in viewers follow the game live on a read-only board.
- **Leaderboard:** Paginated bullet, blitz and rapid rankings with tied ranks, provisional marks for players with fewer than five games, and a "Your rank" shortcut to your own row.
- **Public profiles:** Each player has a page with ratings, peak and rank per speed, a rating history chart with a text alternative, and their last ten rated games. Profiles never show email or private games.
- **Avatars:** Upload a PNG, JPEG, WebP or GIF picture. The server checks the real file type, re-encodes it to a small WebP with all metadata removed, and stores it in PostgreSQL. Players without one get a letter avatar.
- **Disconnect forfeit:** In rated games, a player who leaves for 60 seconds while the opponent stays loses.
- **Themes and piece sets:** Pick Classic, Gilded or Nitro and one of five piece sets at `/appearance`, with optional animated effects (sliding pieces, glowing selection, gold sheen, spinning neon frame) that switch off for reduced-motion users. Third-party art credits are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- **Outcome music:** A song with a 1-second fade-in and 2-second fade-out plays once when a game you played ends (win, draw or loss, never for aborted games), with an on/off switch and volume slider at `/appearance`. Clips are local files you supply; see [`docs/OUTCOME_MUSIC.md`](docs/OUTCOME_MUSIC.md).
- **Testing and validation:** Engine/perft tests, backend integration tests, frontend component tests, Playwright browser tests on a disposable stack, static checks, and network smoke-test scripts.

### Planned

- Deployment guide and documentation refresh (Phase 16)

Planned features are **not** represented as completed functionality.

## Technology stack

| Layer | Tools |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, React Router, hand-written CSS (no Tailwind) |
| Backend | Python 3.12, FastAPI, WebSockets |
| Database | PostgreSQL, SQLAlchemy 2.0, Alembic |
| Authentication | JWT access/refresh tokens, bcrypt |
| Chess logic | Custom Python engine; no third-party chess-rules library |
| Testing | pytest, Vitest, React Testing Library, Playwright, perft, Ruff, mypy |
| Development environment | Docker, Docker Compose |

## How it works

1. A player registers or signs in through the React frontend.
2. The player can practice locally, play the computer, create an unrated private game, or join the rated matchmaking queue.
3. Matchmaking uses PostgreSQL transactions to pair eligible players. Each online match is represented by a persisted game record.
4. The FastAPI server validates moves using the custom chess engine and synchronizes game state over authenticated WebSockets.
5. For rated games, the backend settles results and Elo changes together in a database transaction, with separate rating pools for different speeds.

**Engineering highlights:** The authoritative game state lives on the server; moves are versioned and persisted; players can reconnect; clocks use persisted server timestamps; and rating settlement is designed to avoid duplicate updates.

## Run locally

### Requirements

- Docker Desktop (or Docker Engine with Docker Compose)
- Python 3, for the included local configuration helper
- Node.js 22.12 or later, only for the Playwright browser tests (CI and the frontend image use Node 24)

From the **`chess-app` project root** (the folder containing `compose.yaml`):

```bash
# 1. Generate a local .env file and signing secret.
python3 scripts/configure_env.py

# 2. Build and start the database, migrations, API, and frontend.
docker compose up --build -d

# 3. Check that the services started.
docker compose ps
```

Open:

- **Frontend:** http://localhost:5173
- **Play / matchmaking:** http://localhost:5173/play
- **Leaderboard:** http://localhost:5173/leaderboard
- **Local practice:** http://localhost:5173/practice
- **History and PGN:** http://localhost:5173/history (try importing [`examples/fools-mate.pgn`](examples/fools-mate.pgn))
- **API documentation (development only):** http://localhost:8000/docs

To try multiplayer, open the site in **two separate browser profiles** and sign in with different accounts. Choose the same time control and select **Find opponent** on each account. Alternatively, create a private room and invite another registered user.

Stop the application with:

```bash
docker compose stop
```

New to Docker on a Mac? [`docs/DOCKER_MAC.md`](docs/DOCKER_MAC.md) walks through every step.

**Existing installations:** Preserve your original `.env` and PostgreSQL volume when updating. Do not run `docker compose down -v` unless you intentionally want to delete local database data. Never commit your actual `.env` file or production credentials.

## Tests and quality checks

Run these from the project root while Docker is available:

```bash
# Backend unit, engine, and integration tests against a separate test database.
docker compose --profile test run --build --rm test

# Frontend production build and test suite.
docker compose --profile test run --build --rm frontend_test

# Verify database migrations after the development stack is running.
docker compose exec api alembic check
```

Browser tests (Playwright) run against a disposable e2e stack with its own in-memory database on ports 8100 and 5180, so the development database is never touched. `down -v` here only removes the e2e stack's own data:

```bash
docker compose -p chess-e2e -f compose.e2e.yaml up -d --build --wait
cd frontend
npm ci
npx playwright install chromium
npm run e2e
cd ..
docker compose -p chess-e2e -f compose.e2e.yaml down -v
```

The tests refuse a non-loopback `E2E_BASE_URL` (default `http://127.0.0.1:5180`). Set `E2E_SCREENSHOTS=1` to save review screenshots under `frontend/test-results/`, and `APPEARANCE` to a saved appearance JSON to run the contrast tests in one theme, for example (from `frontend/`) `APPEARANCE='{"theme":"gilded","pieces":"classic","effects":true}' npx playwright test history-contrast` (see [`docs/THEMES.md`](docs/THEMES.md)). The full local gate, including the network and delivery smokes, is step 6 of [`docs/DOCKER_MAC.md`](docs/DOCKER_MAC.md). The smokes likewise refuse a non-loopback API or origin URL unless `SMOKE_ALLOW_REMOTE=1`.

**Verification:** CI runs the backend tests (pytest, including engine/perft and PostgreSQL integration tests), Ruff, mypy and an Alembic migration check, plus the frontend type check, Vitest suite and production build on every push to `main`, every pull request, manual runs and a weekly run. A third CI job starts the e2e stack and runs the Playwright browser tests in `frontend/e2e/` (board, games, history, computer play, contrast in every theme, social features and profiles) and the network smokes in `backend/scripts/`; the 100 ms delivery-latency smoke stays a local step because shared runners are too noisy. Deep perft trees run only in the weekly and manual runs. A separate security workflow audits the Python and npm dependencies and scans the git history for secrets on the same triggers. Exact commands, test counts and measurements for each phase are in the phase records; the latest is [`docs/PHASE15.md`](docs/PHASE15.md).

## Repository layout

```text
chess-app/
├── backend/
│   ├── app/
│   │   ├── api/           # Authentication, boards, games, matchmaking, profiles
│   │   ├── chess/         # Custom chess engine, notation, and minimax search
│   │   ├── db/            # Models and database access
│   │   └── services/      # Clocks, ratings, matchmaking, computer worker
│   ├── alembic/           # Database schema migrations
│   ├── engine_tests/      # Chess rules and perft tests
│   └── tests/             # API and integration tests
├── frontend/
│   ├── src/components/    # Board, pieces, clocks, layouts
│   ├── src/pages/         # Practice, matchmaking, game, auth, leaderboard, profile
│   ├── src/test/          # UI and client tests (Vitest)
│   └── e2e/               # Browser tests (Playwright) for the e2e stack
├── scripts/               # Local environment setup
├── docs/                  # Roadmap, phase notes, and review records
├── .github/workflows/     # CI: tests, linting, type checks, browser tests, dependency and secret scans
├── compose.yaml           # Development and test service definitions
├── compose.e2e.yaml       # Disposable e2e stack for the browser tests and network smokes
└── .env.example           # Example configuration (safe to commit)
```

## Current limitations

This is a development-stage portfolio project. Full public deployment and some production hardening are future work. PGN import saves one standard-chess main line at a time; comments and variations are discarded, and size/work limits apply. Matchmaking currently prioritizes correctness over high-throughput queue scaling. Avatars are limited to 2 MB and 2048 x 2048 pixel uploads and 10 uploads per hour. Per-address rate limits act as site-wide budgets until a deployment sets `TRUSTED_PROXY_IPS`. Read [`SECURITY.md`](SECURITY.md), [`docs/PHASE14.md`](docs/PHASE14.md) and [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md) for the current boundaries.

## How it was built

Built with AI coding assistants. I designed the phase plan, set the requirements, and independently reviewed and tested each phase before moving on.

## Project documentation

- [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md) — goals, milestones, and remaining phases
- [`docs/PHASE15.md`](docs/PHASE15.md) — performance, maintainability, test quality and production hardening
- [`docs/PHASE14.md`](docs/PHASE14.md) — security review: findings, fixes and new limits
- [`SECURITY.md`](SECURITY.md) — reporting a vulnerability and the protections in place
- [`docs/PHASE13_1_REVIEW.md`](docs/PHASE13_1_REVIEW.md) — Phase 13.1 stabilization review: findings, fixes and current verification
- [`docs/PHASE13.md`](docs/PHASE13.md) — browser tests in CI, coverage, and the every-phase review
- [`docs/PHASE12.md`](docs/PHASE12.md) — leaderboard, public profiles, and avatars
- [`docs/PHASE11.md`](docs/PHASE11.md) — spectators, chat, draws, resignation, and rematch
- [`docs/PHASE10.md`](docs/PHASE10.md) — computer opponent and search design
- [`docs/PHASE9.md`](docs/PHASE9.md) — game history, replay, and PGN
- [`docs/PHASE8.md`](docs/PHASE8.md) — current matchmaking/rating implementation and verification
- [`docs/PHASE7.md`](docs/PHASE7.md) — persistent clocks and opening deadlines
- [`docs/DOCKER_MAC.md`](docs/DOCKER_MAC.md) — step-by-step Docker setup on macOS
- [`docs/SIMPLIFY.md`](docs/SIMPLIFY.md) — post-Phase 12 cleanup: bugs fixed and simplifications
- [`DESIGN.md`](DESIGN.md) — design system: Manrope, palette, themes, and components
- [`docs/THEMES.md`](docs/THEMES.md) — how themes, piece sets, and effects work, and how to add one
- [`docs/OUTCOME_MUSIC.md`](docs/OUTCOME_MUSIC.md) — outcome music: how it works and how to use your own clips

**Engineering write-ups**

- [`docs/AUTH_TIMEZONE_FIX.md`](docs/AUTH_TIMEZONE_FIX.md) — UTC refresh-cookie fix and regressions
- [`docs/TEARDOWN_FIX.md`](docs/TEARDOWN_FIX.md) — shielding WebSocket teardown from cancellation

---

**Created by Kevin Plaza** · Computer Science student · Work in progress
