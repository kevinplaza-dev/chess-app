# Phase 9 closeout plan

Verify personal history, read-only replay and PGN import/export. Limit changes
to reproduced failures, regression checks and documentation. Kevin deferred Docker after the runtime check.
Use native tests to gate the next phase and report Docker separately. Keep actual results in a separate dated record.

## Scope and risks

- Inspect `compose.yaml`, both Dockerfiles and the existing smoke scripts.
  For visual defects, start with `frontend/src/history.css`, `board.css` and
  `styles.css`, the History, Replay and Import pages, `ReplayBoard.tsx` and
  `Chessboard.tsx`. Shared board styles also affect practice and live games.
- Keep migration `backend/alembic/versions/0005_imported_games.py` as head.
  No schema change is planned. Preserve the Compose project name, volume,
  credentials and user edits. Downgrading drops imports. Use only a disposable
  `chess_test` database for destructive fixtures.
- Keep the custom Python engine, authentication, participant-only finished
  or aborted games, owner-only unrated imports and PGN limits intact. Smoke
  accounts belong on a development server. Respect registration and import
  throttles. Keep secrets and private records out of logs and captures.

## Verification checklist

- [ ] From the project root, run the commands below. Configure only a fresh
  installation. Confirm the migration service exits successfully, database
  and API are healthy, frontend responds and Alembic reports `0005` with no
  drift. The frontend test service runs strict TypeScript, Vite and Vitest.

```bash
python3 scripts/configure_env.py
docker compose build
docker compose up --build -d
docker compose ps
docker compose ps -a
docker compose exec api alembic current
docker compose --profile test run --build --rm test
docker compose --profile test run --build --rm frontend_test
docker compose exec api ruff check --no-cache app alembic tests
docker compose exec api ruff check --no-cache app alembic tests engine_tests scripts
docker compose exec api mypy --cache-dir=/tmp/chess-mypy
docker compose exec api alembic check
python3 -m unittest discover -s scripts -p 'test_*.py' -v
```

- [x] From `backend` with Python 3.12 and `requirements-dev.lock`, run
  `python -m pytest engine_tests/test_notation.py engine_tests/test_pgn.py -q`.
  Against the running app, run `python scripts/history_smoke.py` for a real
  two-player checkmate, PGN round trip and archive privacy check.
- [x] From `frontend`, run `npm ci`, `npx playwright install chromium` or set
  `CHROMIUM_PATH` to an existing browser. Run the four checks in real Chromium with
  `node scripts/board-smoke.mjs`, `node scripts/game-smoke.mjs`,
  `node scripts/history-smoke.mjs` and `node scripts/history-contrast.mjs`. Verify interaction, reconnect, persistence,
  keyboard controls, download and responsive layout including short windows.
- [x] Visually inspect History, Replay and Import in light and dark Chromium
  on desktop and phone. Measure rendered foreground/background pairs, including
  opacity and overlays. Check empty, populated, loading, error, hover, keyboard
  focus and selected states. Inspect filters, pagination, file and paste fields,
  hints, status, move selection, icons and control boundaries. Check ranks and
  files on both square colors, including last-move highlights and flipped boards.
  Require WCAG AA contrast of 4.5:1 for normal text and 3:1 for large text,
  essential graphics, control boundaries and state indicators. Document inactive
  controls and decorative separators separately.
- [x] Fix failures at their source, add focused regression coverage and rerun
  affected checks without weakening assertions. Record commands, environments,
  counts, skips, failures, fixes, measured ratios and remaining blockers.
  If Docker Engine or Compose is unavailable, run independent checks locally
  and keep Compose acceptance open until an actual build and run succeed.
