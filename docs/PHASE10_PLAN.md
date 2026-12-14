# Phase 10 plan — play the computer

Add a private, untimed, unrated opponent using only the project's Python
engine. Keep the existing clock, matchmaking, authentication and archive
rules. Record measurements and completed checks in `PHASE10.md`.

## Public contracts

In `backend/app/chess/search.py`, expose three functions for direct tests.

- `choose_move(fen: str, level: int) -> str | None` returns a legal UCI move
  or `None` for a terminal position. Validate the FEN and level. Keep a legal
  fallback and prefer the last fully searched depth when a limit interrupts.
- `evaluate(position: Position) -> int` scores material and piece placement in centipawns.
  Positive scores favor White. White maximizes and Black minimizes.
- `search_value(position: Position, depth: int, *, prune: bool = True) -> int`
  returns the fixed-depth minimax score with optional alpha-beta pruning.
  Check terminal positions before evaluating a depth-zero leaf.

Both searches score a White or Black win by mate as `±(100_000 - ply)`
from the root, positive for White. Mate takes precedence over draws.
Stalemate, insufficient material and 100 halfmoves score zero. Invalid
levels or non-integer or negative depths raise `ChessError`.

| Level | Label | Maximum plies | Seconds | Nodes |
| --- | --- | ---: | ---: | ---: |
| 1 | Easy | 1 | 0.10 | 1,000 |
| 2 | Medium | 3 | 0.45 | 10,000 |
| 3 | Hard | 5 | 1.50 | 50,000 |

Use iterative deepening with a single monotonic deadline and node budget
across iterations. Search captures first, ordering by most valuable victim
then least valuable attacker. FEN alone cannot establish prior repetitions.
The server adjudicates actual games from their complete move history.

| Interface | Expected behavior |
| --- | --- |
| Authenticated `POST /api/v1/games/computer` | `{"level":2,"color":"b"}` chooses the human side. Default to `"w"`. Return 201 with `{"id":"<uuid>"}`. |
| Validation | Require integer 1, 2 or 3 and allow only `"w"` or `"b"`. Reject booleans, strings for level, extra fields and invalid values with 422. Share the 10 creations per user per hour limit with private rooms. |
| Existing game ticket and WebSocket | Only the human participant can play. Keep the move, auth and reconnect protocol. A human playing Black gets an opening computer move. |
| State | `ai_level` is 1–3 for the computer and null for multiplayer. Computer games have `opponent: "Computer"`, `rated: false`, null ratings and rating change. Both `clock.timed` and `clock.running` are false, with `first_move_ms: null`. |
| History | Completed games use participant-only `online` replay and PGN with `Computer` in the vacant seat and `TimeControl "-"`. No Elo changes or ledger entries. |

### Worker tests

Use `backend/app/services/computer.py`. The helper `computer_turn(game)`
returns a frozen `ComputerTurn(game_id: UUID, version: int, fen: str, level: int)`
only on the computer's active turn and otherwise returns `None`.
`app.state.computer_player` holds a `ComputerPlayer(database, notifications,
max_pending=8)` with two spawned workers per API process.

- `schedule(turn) -> bool` rejects duplicate games, overload and closed players
  immediately. Count queued and running work against the cap.
- Replace async `search(turn) -> str | None` with a controlled delay to force
  races. Async `commit(turn, uci) -> bool` returns false when ID, version,
  FEN, level, active status or side to move no longer matches the job.
- Await `close()` to drain outstanding work and shut down the pool.

## Work and risks

- [x] Profile start-position perft and `Position.__post_init__` before editing
  `backend/app/chess/engine.py`. If justified, restrict any trusted construction
  to generated moves in private `_apply`. Preserve public constructor, FEN and
  move validation. Repeat the same profile and compare leaf counts.
- [x] Wire `backend/app/main.py`, `api/games.py` and `services/games.py` to a
  bounded `ProcessPoolExecutor`. Keep search outside DB transactions and the
  WebSocket event loop. Handle saturation, exceptions, reconnect and shutdown.
  Under a fresh row lock, discard stale results and validate the move before
  saving SAN, FEN, outcome and version atomically and notifying subscribers.
- [x] Keep Alembic head `0005`. The existing `games` constraint supports
  `kind=computer`, one null seat and `ai_level`. Leave both clock timestamps null.
- [x] In `frontend/src/pages/MatchmakingPage.tsx`, link from Play to `/games`.
  In `GamePage.tsx`, add a separate form with **Difficulty**, **Play as** and
  **Play computer**. Show the level and turn, prevent moves during search and
  retain the private-room form. Reuse `frontend/src/board.css` and both themes.

## Verification checklist

- [x] In `backend/engine_tests`, verify both colors, mate in one and a small
  forced mate in two on Hard against every defense. Check legality, terminal
  and invalid input, budget exhaustion and pruning against independent shallow
  minimax using legal moves and `evaluate`. Allow scheduling margin in elapsed
  time assertions. Measure search separately from process startup.
- [x] In `backend/tests`, cover access control, validation, both seats, stale
  and duplicate jobs, bounded work, worker failure, reconnect, persistence,
  draw and mate outcomes, history privacy and unchanged ratings. Verify a
  concurrent WebSocket remains responsive during a real search.
- [x] Run full pytest including deep perft, Ruff, strict mypy, helper tests
  and Alembic drift checks. Exercise `0004 → 0005 → 0004 → 0005` with seeded
  legacy rows in disposable `chess_test` only. Compare preserved data at each
  step. Downgrading drops imports, so test imports separately at head.
- [x] Add `frontend/src/test` coverage. Run Vitest, strict TypeScript and Vite.
  Run a new real Chromium smoke under `frontend/scripts` for color selection,
  a legal exchange, reload and responsive keyboard access. Recheck existing
  multiplayer and history flows. Docker verification remains deferred.
