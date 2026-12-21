# Phase 10 — play the computer

Sign in, open **Play**, follow the computer game link and choose a color and
difficulty. Choosing Black gives the computer the first move. Keep the game
URL to return to it. These private games have no clock or Elo changes. A
completed game appears in your history with a replay and a PGN download.

## How minimax chooses a move

A **ply** is one player's move. A three-ply search can see White move,
Black respond and White move again. That's enough to recognize a mate in
two for White if the search checks every defense.

The engine gives each board a number from White's point of view. A pawn is
worth 100, a knight 320, a bishop 330, a rook 500 and a queen 900. A small
bonus depends on the piece and its square. For instance, a knight near the
center usually has more destinations than one in a corner. The table for
Black mirrors White's. A win by checkmate outweighs material, with one
point subtracted per ply so a quicker win is better. A draw scores zero.

Imagine White can choose between two moves. Black then gets to choose a reply.

| White's choice | Black reply 1 | Black reply 2 | Score White can count on |
| --- | ---: | ---: | ---: |
| Move A | +80 | +30 | +30 |
| Move B | −20 | +200 | −20 |

Black wants the smaller score. White takes the larger of those two minimum
scores, so **A wins the comparison**. The tempting +200 in B requires Black
to cooperate. Minimax applies the same rule repeatedly, working from the
leaves back toward the current position.

### Why alpha-beta can skip work

**Alpha** is the best lower bound White has established along the current
search path. **Beta** is the best upper bound Black has established. After
A, White already has +30 available. When searching B, Black's first reply
gives −20. Even if every other reply wins a queen for White, Black can
choose −20. White has no reason to pick B, so skip the second reply. In
code the cutoff is `alpha >= beta`. The root value at the same completed
depth is unchanged. The tests compare it with plain minimax. From the starting board at depth
three, both returned +24 and b1c3. Pruning visited 524 positions including
the root, compared with 9,323 for plain minimax.

Finding strong moves early makes cutoffs more frequent. The search tries
captures first, prioritizing the most valuable victim and then the least
valuable attacker (MVV-LVA). En passant counts as a pawn capture. The
computer starts at depth one and retries one ply deeper each time. This
is **iterative deepening**. If the next iteration runs out of time or
nodes it uses the last completed choice, with a legal fallback before the
first iteration completes.

| Difficulty | Maximum plies | Search seconds | Node cap |
| --- | ---: | ---: | ---: |
| Easy | 1 | 0.10 | 1,000 |
| Medium | 3 | 0.45 | 10,000 |
| Hard | 8 | 1.50 | 80,000 |

The limits apply across iterations. Deadline checks occur at nodes. No new
iteration starts after half the time: the next ply costs several times all the
earlier ones together, so it would be thrown away (29 of 29 such iterations
in a 60-position sample did not finish). Finishing a node, waiting for the
worker, saving a move and network delivery add time. Difficulty levels have no calibrated Elo. The search sees
a FEN, which cannot reconstruct earlier repetitions. The server uses the full
game to enforce the draw policy when it commits a move.

### What only Hard does

Easy and Medium score the board as it stands after their last ply. That is
the **horizon effect**: Easy takes a guarded pawn with its queen because the
recapture is one ply further than it can see. It is also what keeps those two
levels beatable, so they are unchanged. Hard adds two things.

**Quiescence.** At its last ply Hard keeps going through captures and
promotions until the position is quiet, and only then scores it. The side to
move may also decline to capture and keep the present score. In check that
choice does not exist, so every escape is searched, quiet ones included.
Captures that cannot win back what is missing, and a dearer piece taking a
guarded cheaper one, are skipped. The second rule can miss a sacrifice in
the last plies.

**A memory of positions** (transposition table). Different move orders reach
the same position. Hard stores the score, the depth it was searched to and the
best move, for at most 20,000 positions, and drops everything after the move.
Three details matter:

- After a cutoff the score is only a bound ("at least" or "at most"), so the
  kind of score is stored too.
- A mate is stored as its distance from that position, because the distance
  from the root differs between two paths.
- The fifty-move count is not part of a position's identity, so from
  halfmove 80 on the table is not used at all.

The remembered best move is tried first on the next, deeper iteration. A quiet
move that caused a cutoff (a **killer move**) is tried right after the captures
in sibling positions.

`search_value` uses none of this. It stays exact fixed-depth minimax.

### Try it yourself

From `backend`, use Python 3.12. In this position White's king steps to
c6, restricting Black's king. Try to find White's mate after each defense.

```bash
python - <<'PY'
from app.chess import Position
from app.chess.search import choose_move, search_value
p = Position.from_fen("1k6/5Q2/3K4/8/8/8/8/8 w - - 0 1")
print(choose_move(p.fen(), 3))  # level 3 = Hard (up to 8 plies, 1.5 s), not depth 3
print(search_value(p, 3))
PY
```

The first line should be `d6c6`. The value is 99,997 because White mates
on ply three. The fixed-depth function has no budget and is for local study.
Start with shallow depths.

## API and worker lifecycle

| Method | Path | Behavior |
| --- | --- | --- |
| POST | `/api/v1/games/computer` | Send `{"level":2,"color":"b"}` with an access token. Color defaults to White. Returns 201 and an ID. |
| GET | `/api/v1/games/{id}/ticket` | The participant requests a short-lived credential. |
| WS | `/api/v1/games/{id}/ws` | Authenticate in the first frame. State includes `ai_level`, the human color and the confirmed moves. |
| GET | `/api/v1/history/online/{id}` | Owner's finished replay. The empty seat is named Computer. |

Bad input returns 422. Creation shares the limit of ten private games per
account per hour. The existing game constraints already enforce one empty
seat, a difficulty in 1–3 and unrated play. No migration is needed.

Each API process can admit eight searches including the one running in its
separate worker process. The worker starts with the API, because starting
it takes about ten seconds on a 0.1-CPU server, and runs at a lower priority
than the API. The socket schedules a turn after reading state,
including on reconnect. A busy queue can retry on the next sync. A worker
receives only the FEN and difficulty. After search the server locks the game
again and checks the ID, status, turn, version, position and difficulty. If
another server already played that move, the late result is discarded. The
normal move path checks legality, records SAN and FEN and notifies listeners.

## Upgrade and verify

Follow [the Mac guide](DOCKER_MAC.md). Keep the old environment and volume
when upgrading. Alembic stays at 0005. Run the checks listed in the README. With
the locked dependencies and a local development server, run these additional
commands from the project root. They create disposable development games.

```bash
cd backend
python -m pytest engine_tests --runslow -q
python scripts/computer_smoke.py
cd ../frontend
npm ci
npx playwright install chromium
npm run build
npm test
node scripts/board-smoke.mjs
node scripts/game-smoke.mjs
node scripts/history-smoke.mjs
node scripts/history-contrast.mjs
node scripts/computer-smoke.mjs
```

## Checks actually executed

Before optimization, Python 3.12.16 reported 216,386 calls to
`Position.__post_init__` during starting-position perft at depth four.
They accounted for 44.9% cumulative profile time. Public construction and
FEN validation remain checked. Only private transitions from generated
moves populate the immutable fields directly. The median of three unprofiled
runs went from 2.469 s to 2.016 s. All runs returned 197,281 leaves.

- All nine deep perft cases passed separately. The new 45 search tests
  covered both colors, every defense to the example mate, legal choices,
  invalid input, early cutoff and score agreement with independent minimax.
- Two Uvicorn processes observed identical histories across simultaneous
  sockets for both colors. The live room advanced in 154 ms while a Hard
  opening took 1.74 s in a concurrent smoke. This exercise includes cold
  worker startup and differs from the 30-move delivery benchmark.
- The 0004 → 0005 → 0004 → 0005 round trip preserved two users, six ratings,
  a game, four moves and two ledger entries. There is no new schema revision.

- PostgreSQL 17.12 in America/New_York, Python 3.12.16 and Node 24.
  The normal backend suite passed 587 with nine opt-in skips. Including
  the separate deep run, all 596 cases passed. The 56 focused PGN and
  notation checks, four environment-helper checks, both Ruff scopes,
  strict mypy (35 files) and Alembic drift check also passed.
- Strict TypeScript, Vite and all 80 Vitest tests passed. Chromium 158 passed
  board, game, history, history contrast and computer scripts. The computer
  script exercised both sides, keyboard setup and moves, reload and
  light/dark layouts at 320, 390, 844 and 1440 pixels.
- Thirty opponent deliveries between two Uvicorn processes averaged 36.7 ms.
  The maximum of 80.4 ms passed the 100 ms limit. The history wire check
  passed, including PGN export/import and authorization.
- Independent correctness, security and UI reviews found no high or medium
  defects. Runtime Docker checks remain deferred. The review used Chromium
  and did not include a screen reader session.

Estimated effort for a full-stack developer is 25–45 hours.

## Later changes

- The test-only `prune` flag on `search_value` was removed (see
  `SIMPLIFY.md`); the tests compare against their own exhaustive minimax.
- Each worker wait is now bounded (15 s). A timed-out or broken pool is
  killed and replaced, and its late result is never read. `close()` waits
  the same bound, then cancels stuck turns.
- Hard gained quiescence, a transposition table and killer moves, move
  generation became 5 to 12 times faster, and the pool went from two workers
  started on demand to one started with the API. The figures above predate that;
  see the update in [`perf/ENGINE_AI.md`](perf/ENGINE_AI.md).
