# Phase 13 — frontend tests, backend integration tests and browser tests in CI

Phase 13 adds no new screens. It makes the existing app provable: every
browser check now runs in Playwright on a throwaway stack, GitHub Actions
runs it on pushes to `main`, pull requests, manual runs and a weekly run,
coverage is measured and ratcheted on both sides,
and every earlier phase was re-checked against its own docs.

## What was built

- **Playwright test suite** in `frontend/e2e/` (`@playwright/test` 1.65.0).
  The eight hand-run scripts (`frontend/scripts/*-smoke.mjs`,
  `*-contrast.mjs`) are now eight specs with the same assertions:
  `board`, `game`, `history`, `history-contrast`, `computer`, `social`,
  `profile`, `profile-contrast`. Shared helpers live in `e2e/support/`:
  `fixtures.ts` (unique accounts registered through the API, a loopback
  guard, page/console error collection, any HTTP 5xx fails the test,
  overflow checks, `tabTo`/`activate`, optional screenshots), `game.ts`
  (rooms, moves, matchmaking pairing, resign), `contrast.ts` (one WCAG
  contrast measure shared by the history and profile contrast specs) and
  `images.ts`.
  The contrast specs check every theme (Classic, Gilded, Nitro) in light
  and dark on desktop and phone. To check one, set `APPEARANCE` to a saved
  appearance JSON, e.g. `APPEARANCE='{"theme":"gilded","pieces":"classic","effects":true}'`
  (see `docs/THEMES.md`).
- **Disposable e2e stack** in `compose.e2e.yaml`: its own Compose project
  (`chess-e2e`), a tmpfs PostgreSQL, the API on `127.0.0.1:8100` and the
  site on `127.0.0.1:5180`. It never touches the development database, and
  `docker compose -p chess-e2e -f compose.e2e.yaml down -v` is always safe.
- **`REGISTER_RATE_LIMIT_PER_HOUR`** setting (default 10). The e2e stack
  raises it so a full run can register many accounts; settings refuse any
  value above 10 when `APP_ENV=production`.
- **CI** (`.github/workflows/ci.yml`):
  - backend job runs `pytest -q --cov` (fails under 97.8% line+branch);
  - frontend job runs `npm run typecheck:e2e` and `npm run test:coverage`
    (thresholds: lines 98, branches 95, functions 96, statements 97);
  - new `e2e` job: builds and starts the e2e stack, installs Chromium
    (cached by Playwright version), runs the Playwright suite and the
    wire/history/computer/matchmaking network smokes, uploads the report on
    failure;
  - new `perft-slow` job (weekly and manual) runs the deep perft trees.
  - The 100 ms delivery check stays a local gate step; shared CI runners
    are too noisy for a latency limit.
- **Compose test database** now runs in `America/New_York`, like CI, so
  timezone regressions are caught locally too.
- **Coverage tooling**: `pytest-cov` (opt-in, `pytest --cov`) with greenlet
  and subprocess tracking, and `@vitest/coverage-v8` (`npm run test:coverage`).
- **Tests**: backend 776 → 834 passed (9 deep perft skipped by default;
  415 pass with `--runslow`); Vitest 234 → 609. Backend coverage 98.9%,
  frontend lines 99.8% / branches 96.4%.

## Every-phase review

Kevin asked for one reviewer per phase using the Ponytail rules (smallest
complete change, deletion beats addition, never cut validation, security,
accessibility or error handling), Superpowers' test-first debugging and
Impeccable's UI audit lens. 25 agents ran in three rounds; a final
`/code-review` of the whole diff found no important issues.

Real bugs found and fixed, each with a test that failed first:

| Phase | Bug | Fix |
| --- | --- | --- |
| 5 | On a landscape phone (844 x 390) the board shrank to 50 px | `board.css`: board size clamped to 240–640 px, as computer games already did |
| 7 | A stopped clock still re-rendered 10 times a second | `GameClock.tsx`: the interval runs only while the clock runs |
| 9 | Replays from a custom FEN with Black to move put every move in the wrong column | `ReplayBoard.tsx`: the first move starts in the Black column |
| 11 | After a watched game ended, the watch page reconnected about once a second forever | `WatchPage.tsx`: a normal close (1000) ends the watch |
| Themes | Screen readers read each settings switch's explanation twice | `AppearancePage.tsx`: `aria-labelledby` on both switches |

Code cut without behaviour change (highlights): duplicated test helpers
across about 40 test files merged into `src/test/fixtures.ts`,
`render.tsx`, `authMock.ts`, `backend/tests/helpers.py` and
`tests/integration/helpers.py`; PGN import no longer builds the legal move
list twice per ply (a 40-ply import is about 30% faster); `Position`
validates once; `side_to_move()` replaces five copies of
`current_fen.split()[1]`; leaderboard and profile reads share one
`publicRead`; private-room time controls come from the same list as
matchmaking; the ticket route stops setting a header the middleware already
sets. Phase docs that had gone stale got short "Later changes" notes.

Left for later phases (reported, not changed): avatar delete/download rate
limits and the 2 MB error copy (Phase 14), piece-set licence files not
copied into the build (Phase 14), the password field's `maxLength=72`
versus PHASE2's "never silently truncated" wording (Phase 14), board
coordinate and selection-ring contrast on dark squares (design decision;
fixed in Phase 13.1, see Later changes),
focus after "Cancel search" (small a11y item), the 500 kB JS chunk
(Phase 15).

## Run it

Linux or Mac, from the repository root. These commands start only the e2e
stack; the development stack also needs `python3 scripts/configure_env.py`
first (it writes `.env`).

```bash
docker compose -p chess-e2e -f compose.e2e.yaml up -d --build --wait
cd frontend
npm ci
npx playwright install chromium
npm run e2e
cd ..
docker compose -p chess-e2e -f compose.e2e.yaml down -v
```

Coverage: `cd frontend && npm run test:coverage`, and
`docker compose --profile test run --rm test sh -ec "alembic upgrade head && pytest -q --cov"`.
The full Mac runbook is `docs/DOCKER_MAC.md`.

## Checks

Run on Linux (cloud container, Docker 29) on the final branch:

| Check | Result |
| --- | --- |
| Backend (`test` profile: migrate, `alembic check`, pytest) | 834 passed, 9 skipped |
| Backend with coverage | 98.85% (required 97.8%) |
| Deep perft (`--runslow`) | 415 passed |
| Frontend (`tsc`, `vite build`, Vitest) | 609 passed in 37 files |
| Frontend coverage | lines 99.79%, branches 96.39%, functions 97.56%, statements 98.33% (all above thresholds) |
| `typecheck:e2e`, Ruff, mypy, `alembic check`, env helper tests | clean / 4 OK |
| Migration round trip (test DB; dev DB) | passed |
| Playwright on a fresh e2e stack | 8 passed (2.1 min), then 8 passed again on the same stack without a reset |
| Network smokes on the e2e API (wire, history, computer, matchmaking) | passed; live move 22.3 ms, Hard reply 1.52 s |
| Delivery (100 ms limit), one / two workers | max 26.4 ms / 20.9 ms |
| `/code-review` (high) of the full diff | no important findings |

Not run: macOS (Kevin's Mac run is the next step), the GitHub `e2e` job
itself until the PR's CI runs, Playwright's own Chromium 1254 build (the
container uses its preinstalled Chromium).

## Later changes (Phase 13.1)

- The intro first said CI runs "on every push". It runs on pushes to
  `main`, pull requests, manual runs and a weekly schedule; `perft-slow`
  runs only in the weekly and manual runs.
- `APPEARANCE=gilded` never worked: the contrast specs parse `APPEARANCE`
  as JSON. Use the JSON form above.
- Board coordinate and indicator contrast, left for later above, is fixed
  in every theme. A third contrast spec, `board-contrast.spec.ts`, checks
  coordinates (4.5:1) and selection, legal-move dots, capture rings, check,
  last move and the focus ring (3:1) on both square colours in light and
  dark, with its own sampler in `e2e/support/board-contrast.ts`.
- Three room-invite tests in `game.spec.ts`: a signed-out invitee returns to
  the room after signing in; a new account registered from the room link
  returns to it and sees it unavailable (it is not a player there); and an
  invitee arriving after the first-move window sees the aborted room. The
  suite is now 14 tests in 9 files.
- The Phase 13.1 stabilization review and its numbers are in
  `docs/PHASE13_1_REVIEW.md`. The numbers above are the Phase 13 record.

## Later corrections

- Dec 20 2026 plugin re-review (Ponytail, phase13 #8): the loopback guard is
  not in `fixtures.ts`. `frontend/playwright.config.ts` refuses a non-loopback
  `E2E_BASE_URL` unless `E2E_ALLOW_REMOTE=1`. The text above is kept as written.
