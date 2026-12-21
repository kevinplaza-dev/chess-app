# Engine and computer-opponent performance (final review, Dec 2026)

Result of that review: **no optimization was needed, so no engine or search code changed.** Every computer reply is
bounded by its time budget and the search runs outside the API process. On 4 unthrottled cores a
live move in another game stays well under 100 ms while a Hard search runs; with the API limited
to 0.5 CPU (the plan in `render.yaml`) it does not always (see "Measured with a CPU limit"). The
numbers below are the evidence.

## Update: faster engine, stronger Hard, warm worker (21 Dec 2026)

Everything below this section describes the code before this change. The final review found
nothing to optimize on 4 cores. On the free server (about 0.1 CPU) the first Hard reply took
9.3 s. Reproduced with `docker run --cpus=0.1 --memory=512m`: the 1.5 s search budget always
held; the rest was starting the worker process on the first turn (two Python starts, the
import of `uvicorn` again because `spawn` re-runs the main module, and the engine: about 0.6 s
of CPU, so 6 s at 0.1 CPU and up to 12 s next to the API).

| API at 0.1 CPU, 2 runs of 8 Hard replies | before | after |
|---|---|---|
| first reply after a start | 11.5 / 13.7 s | 2.0 / 1.7 s |
| later replies, median | 2.0 / 2.1 s | 1.7 / 1.9 s |
| another request during the search, median | 251 / 262 ms | 261 / 248 ms |
| the same, p90 | 551 / 554 ms | 447 / 440 ms |
| requests in the first 8 s after a start, median | 45 / 54 ms | 458 / 459 ms |

The last row is the price: the worker now starts with the API and competes with it for those
seconds. `nice` 10 barely helps the median, because a container quota stops every process once
it is used up, whatever their priority. One worker replaces two: with at most one CPU, a second
only splits it and costs about 30 MB (RSS measured from the host).

Move generation reads precomputed rays and tests king safety only for moves that can expose the
king. Perft medians (5 runs, same host): start depth 4 1.56 s to 0.20 s, kiwipete depth 3
0.69 s to 0.065 s, endgame depth 4 0.35 s to 0.065 s. Easy and Medium choose exactly the moves
they chose before (231 positions, clock frozen). On 0.1 CPU, though, Medium used to run out of
time after 2 of its 3 plies in busy positions and now usually completes them, so there it plays
closer to its design.

Hard, new against old, same CPU time per move, 26 openings with both colours. Draws were all by
threefold repetition; a FEN does not tell the search which positions already occurred.

| CPU per move | games | won / drawn / lost |
|---|---|---|
| 0.15 s (1.5 s at 0.1 CPU) | 52 | 46 / 6 / 0 |
| 0.6 s | 26 | 26 / 0 / 0 |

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
  With 5 runs the script's p95 is the 5th of 5 values, so every p95 below equals the maximum.
  `cProfile` is used only for the hotspot table, because it slows the code down several times.

```sh
# From the repository root. The test image already contains the script; the mount only
# matters while you edit it.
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
~13%), and `square_name` input validation (~9%, 306k calls: two per `Move` from
`Move.__post_init__`, about 2/3 of them, and one per `attacked` call, about 1/3). A pure-Python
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
mate/stalemate and evaluate). Easy and Medium usually finish their full depth inside their
budgets, but Medium can stop on time: one Medium middlegame run hit the 0.45 s limit. Hard is
time-bound on every position except the endgame, and its 50,000-node cap was not reached here
(at most about 16k nodes). In an earlier run at a similar load, Hard
completed only depth 3 on the middlegame. So **Hard's playing depth depends on the CPU and its
load, while its reply time does not**: it never exceeds 1.5 s plus one node.

Alpha-beta effectiveness, fixed depth 3 with no limits (nodes visited vs the full-width tree,
`sum(perft(0..3))`): start 524 / 9,323 (5.6%), kiwipete 2,407 / 99,950 (2.4%), middlegame
2,194 / 92,016 (2.4%), endgame 331 / 3,018 (11.0%), promotion 310 / 9,738 (3.2%), en_passant
1,353 / 22,376 (6.0%). Alpha-beta with MVV-LVA ordering visits 2.4–11% of the full-width
tree (no unordered baseline was measured, so this does not isolate the ordering's share).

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
  2 per user), so a third concurrent Hard reply can take up to ~3 s, and the 7th and 8th at the
  8-search cap up to ~6 s (4.5 s queued plus their own 1.5 s; more when a worker is cold), still
  inside `SEARCH_TIMEOUT`.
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

On 4 unthrottled cores the live move stays under the 100 ms delivery benchmark during a Hard
search.

## Measured with a CPU limit (local `docker update --cpus`, not Render)

From the independent engine review of this work (`reviews/engine.md` in the final-review
evidence, outside the repository). The API ran in the test image with the Dockerfile's uvicorn
flags and an unthrottled test Postgres; only the API container was limited with
`docker update --cpus N`. The client (`scripts/computer_smoke.py`) ran in a separate container
sharing the API's network namespace, so it did not use the API's CPU quota. Host load 1.4-5.

| API CPU | first run (cold pool) | warm runs: live move |
|---|---|---|
| unthrottled (4 cores) | 86.9 ms, Hard 2.19 s | 35.4-40.0 ms (4 runs) |
| 1.0 CPU | 76.6 ms, Hard 2.28 s | 31.5-51.1 ms (6 runs) |
| 0.5 CPU, trial A | 187.9 ms, Hard 3.09 s | 74.6-95.8 ms (8 runs) |
| 0.5 CPU, trial B | 248.0 ms, Hard 3.35 s | 24.7-143.7 ms (6 runs) |
| 0.5 CPU, no computer game (control) | – | 26.8-75.0 ms (7 runs, median 35.8) |

Under `--cpus=0.5`, `bench_engine.py loop --runs 3` showed an event-loop lag maximum of 49-77 ms
(4-13 ms unthrottled) and a first Hard reply of 4.68 s. The two spawn workers and the API share
one CPU quota, so a CPU-bound 1.5 s search throttles the event loop. Hard still replied in
1.5 s, at depth 3-4 instead of 4. So on the 0.5-CPU plan, live moves can exceed 100 ms while
any computer game is thinking, and the first search after a start can take about 3-5 s. A
1-CPU instance stayed within 31-77 ms locally. Render's real CPU behaviour still needs a live
check.

## Not measured here

- Render's actual CPU allowance (modelled above with a Docker CFS quota) and network latency.
  The time budget uses wall-clock time, so on a slower or shared CPU replies keep the same
  timing but Hard searches fewer plies. The spawn cost grows on a slower CPU.
- Several API processes. Each one has its own pool of 2 workers.
