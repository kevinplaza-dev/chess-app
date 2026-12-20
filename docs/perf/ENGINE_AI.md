# Engine and computer-opponent performance (final review, Dec 2026)

Result: **no optimization was needed, so no engine or search code changed.** Every computer reply is
bounded by its time budget, the search runs outside the API process, and a live move in another
game stays well under 100 ms while a Hard search runs. The numbers below are the evidence.

## Method and environment

- Script: [`backend/scripts/bench_engine.py`](../../backend/scripts/bench_engine.py). It is not
  collected by pytest and has no dependencies beyond the backend image. Sections: `perft`,
  `search`, `pruning`, `loop`, `restore`, `pgn`, `profile`, `all`.
- Interpreter: Python 3.12.16 in the backend test image (`python:3.12-slim-bookworm`), the same
  base as production.
- Host: shared 4 vCPU cloud container. Other review agents were running at the same time; the
  load average was 3.3 at the start and 4.7 at the end of the full run (`uptime` is recorded
  with the raw output). Treat absolute speeds as indicative: a quiet machine is faster
  (an earlier `perft` run at load 1.8 gave 99,849 leaves/s from the start position, versus
  86,283 below).
- Timing is `time.perf_counter()` wall time, 5 runs per case, reported as median / p95 / max.
  `cProfile` is used only for the hotspot table, because it slows the code down several times.

```sh
# From the repository root. The backend image bakes in the code, so mount the scripts folder.
docker compose --profile test build test
docker compose --profile test run --rm --no-deps -v "$PWD/backend/scripts:/app/scripts" \
  test python scripts/bench_engine.py all --runs 5
# Or, in a local backend virtualenv: cd backend && python scripts/bench_engine.py all --runs 5
```

The live WebSocket measurement uses the existing `scripts/computer_smoke.py` against an API
started inside the test container (see "Live API" below).

## Positions

| name | FEN source |
|---|---|
| start | initial position |
| kiwipete | chessprogramming.org perft position 2 |
| middlegame | perft position 6 (closed Italian-style middlegame) |
| endgame | perft position 3 (rook and pawns) |
| promotion | perft position 4 (promotions, castling, checks) |
| en_passant | `rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3` |

## Move generation (perft)

Counts match the published values (checked by the script and by `pytest engine_tests --runslow`).

| position | depth | leaves | median | p95 | leaves/s |
|---|---|---|---|---|---|
| start | 4 | 197,281 | 2.286 s | 2.563 s | 86,283 |
| kiwipete | 3 | 97,862 | 1.012 s | 1.133 s | 96,713 |
| middlegame | 3 | 89,890 | 0.934 s | 1.326 s | 96,292 |
| endgame | 4 | 43,238 | 0.833 s | 0.912 s | 51,925 |
| promotion | 3 | 9,467 | 0.118 s | 0.132 s | 80,092 |
| en_passant | 3 | 21,637 (no published reference) | 0.211 s | 0.398 s | 102,629 |

Hotspots (`cProfile`, perft kiwipete depth 3, share of the 2.94 s total own time): `Position._apply` (copy-make of the
64-square tuple, ~17%), `Position.attacked` (king-safety check of every pseudo-legal move,
~13%), and `square_name` input validation called from `attacked` (~9%, 306k calls). A pure-Python
copy-make engine at ~100k leaves/s is normal; removing the validation from the internal path
would gain at most ~10%, which cannot change any user-visible latency (see below), so it was
left alone.

## Computer opponent

Difficulties are defined in `backend/app/chess/search.py` (`_LIMITS`): iterative deepening with
alpha-beta, MVV-LVA ordering, and a per-level limit on plies, wall time and visited nodes.
`choose_move` keeps the best move of the last fully completed iteration.

| level | max plies | time | nodes |
|---|---|---|---|
| Easy (1) | 1 | 0.10 s | 1,000 |
| Medium (2) | 3 | 0.45 s | 10,000 |
| Hard (3) | 5 | 1.50 s | 50,000 |

`choose_move` wall time, 5 runs each (in a single process, no pool overhead). "Depth" is the
deepest completed iteration, measured in a separate instrumented pass.

| position | Easy median / max | Medium median / p95 / max | Medium depth | Hard median / p95 / max | Hard nodes (median) | Hard stop | Hard depth |
|---|---|---|---|---|---|---|---|
| start | 0.001 / 0.001 s | 0.038 / 0.064 / 0.064 s | 3 | 1.500 / 1.500 / 1.500 s | 12,066 | time | 4 |
| kiwipete | 0.002 / 0.002 s | 0.200 / 0.236 / 0.236 s | 3 | 1.500 / 1.500 / 1.500 s | 8,881 | time | 4 |
| middlegame | 0.002 / 0.003 s | 0.277 / 0.450 / 0.450 s | 3 | 1.500 / 1.500 / 1.500 s | 12,823 | time | 4 |
| endgame | 0.001 / 0.001 s | 0.057 / 0.062 / 0.062 s | 3 | 0.473 / 0.500 / 0.500 s | 8,886 | depth 5 done | 5 |
| promotion | 0.001 / 0.001 s | 0.048 / 0.065 / 0.065 s | 3 | 1.500 / 1.501 / 1.501 s | 15,354 | time | 4 |
| en_passant | 0.001 / 0.004 s | 0.221 / 0.365 / 0.365 s | 3 | 1.500 / 1.500 / 1.500 s | 13,388 | time | 4 |

Search speed is 6k–19k nodes/s (each node generates and sorts legal moves; leaves also check for
mate/stalemate and evaluate). Easy and Medium finish their full depth well inside their budgets
(one Medium middlegame run touched the 0.45 s limit). Hard is time-bound on every position except
the endgame, and its 50,000-node cap is never reached. In an earlier run at a similar load, Hard
completed only depth 3 on the middlegame. So **Hard's playing depth depends on the CPU and its
load, while its reply time does not**: it never exceeds 1.5 s plus one node.

Alpha-beta effectiveness, fixed depth 3 with no limits (nodes visited vs the full-width tree,
`sum(perft(0..3))`): start 524 / 9,323 (5.6%), kiwipete 2,407 / 99,950 (2.4%), middlegame
2,194 / 92,016 (2.4%), endgame 331 / 3,018 (11.0%), promotion 310 / 9,738 (3.2%), en_passant
1,353 / 22,376 (6.0%). Move ordering prunes 89–98% of the tree.

## Responsiveness

`ComputerPlayer.search` sends `choose_move` to a `ProcessPoolExecutor` (2 `spawn` workers,
created on the first search; `SEARCH_TIMEOUT` = 15 s covers the submit and the result, and a
timeout replaces the whole pool). The API event loop only awaits a future.

Event-loop lag measured by a 10 ms ticker on the same loop, real pool, Hard level:

| work | wall time | loop lag median | loop lag max |
|---|---|---|---|
| first search (spawns one worker) | 2.682 s | – | 3.9 ms |
| 2 concurrent Hard searches (first time: spawns the 2nd worker) | 2.832 s | 0.17 ms | 13.2 ms |
| 2 concurrent Hard searches, warm, 4 more runs | 1.503–1.506 s | 0.14–0.16 ms | 4.4–12.5 ms |
| 4 Hard searches on 2 workers (2 queue) | 3.006 s | – | 11.2 ms |
| thread: cold `EngineCache.restore` of a 500-ply game | 0.248 s | 5.36 ms | 10.5 ms |

- The search never blocks the event loop. Worker processes use ~23 MB RSS each.
- Each worker process is spawned on demand, which costs ~1.2 s once per process (first Hard reply
  2.7 s instead of 1.5 s). This happens at most twice per API process lifetime.
- With more than 2 searches in flight, extra searches queue (at most 8 pending per process,
  2 per user), so a third concurrent Hard reply can take up to ~3 s.
- Work that runs in threads (`services.games.play` → `EngineCache.restore`, PGN import) shares the
  GIL with the loop. The loop still runs every ~5 ms (Python's switch interval), so it slows
  other requests a little but does not stall them.

### Move-path engine work (thread)

`EngineCache.restore` replays history on a cache miss (first move after a restart, an evicted
game, or a move handled by another API process):

| plies | cold median / max | cached + one new ply |
|---|---|---|
| 40 | 0.027 / 0.029 s | ≤ 0.001 s |
| 120 | 0.078 / 0.091 s | ≤ 0.001 s |
| 300 | 0.165 / 0.207 s | ≤ 0.001 s |
| 500 | 0.340 / 0.381 s | ≤ 0.001 s |

PGN import (`parse_pgn`, rate-limited, run in a thread behind a capacity limiter):
120 plies 0.145 s, 300 plies 0.274 s, 500 plies 0.456 s median (max 0.903 s). Export is ≤ 3 ms.

### Live API

API started in the test container (`uvicorn app.main:create_app --factory` with the production
flags, test Postgres), then `python scripts/computer_smoke.py` 4 times. Each run sends a human move
in one game while a Hard search is pending in another game, and times its WebSocket delivery:

```
Live move 52.2ms, Hard reply 2.07s   # first run: worker spawn
Live move 32.4ms, Hard reply 1.52s
Live move 28.8ms, Hard reply 1.52s
Live move 52.7ms, Hard reply 1.52s
```

The live move stays under the 100 ms delivery benchmark during a Hard search.

## Not measured here

- Render's CPU allowance. The time budget uses wall-clock time, so on a slower or shared CPU,
  replies keep the same timing but Hard searches fewer plies. The spawn cost grows on a slower CPU.
- Several API processes. Each one has its own pool of 2 workers.
