# Database and WebSocket performance (final review, Dec 2026)

Base commit e1d8402 (Phases 1-16). Everything below was measured locally on the
Docker Compose dev stack (PostgreSQL 17, one shared 4-vCPU cloud container that
other jobs were also using; the load average is printed next to every timing run).
Nothing here was measured on Render. The seed (`backend/scripts/seed_perf.py`), the
delivery check (`delivery_smoke.py`) and the spectator fan-out probe
(`backend/scripts/fanout_smoke.py`) are in the repository. The one-off in-process
capture scripts (per-action SQL capture, loads-per-move count, reload profile) and the
raw outputs are archived with the final-review evidence, outside the repository; each
step below describes them precisely enough to rewrite and redo.

## Method

1. **Volume.** `backend/scripts/seed_perf.py` (dev databases only; refuses
   `APP_ENV=production` and refuses to run twice) adds 300 players, 6,040 games built
   from 60 random legal games generated with the app's engine (432,722 moves), 8,164 rating changes, 2,815
   chat messages and 40 active games. `perf_0000` plays 1,514 of the games, so the
   per-player queries see one very heavy account; `perf_0150` (28 games) is typical.

   ```
   docker compose up -d --build --wait db migrate api
   docker compose exec -T api python scripts/seed_perf.py
   ```

2. **Real SQL per action.** The app runs in-process (FastAPI `TestClient`, clock
   sweep disabled by replacing `app.main.clock_worker` with a coroutine that waits
   forever, `auth_throttles` emptied first) against the seeded dev database, run with
   `python -` inside the dev `api` container. SQLAlchemy `before/after_cursor_execute`
   listeners on `app.state.database.engine.sync_engine` record each statement, its
   parameters and its client-side time, grouped by action. Every distinct statement is
   then re-run as `EXPLAIN (ANALYZE, BUFFERS)` inside a rolled-back transaction. Actions:
   login, refresh, history pages 1 and 50, replay, PGN download, leaderboard (anonymous
   and signed in), profile and rating chart as `perf_0000`; queue join, heartbeat,
   status and pairing as two other seeded players; then two seeded players' sockets and
   one spectator socket in one room: connect, three moves, chat, a draw offer, 6 s and
   11 s idle, and disconnect.
3. **Plans by hand** for the clock sweep, light versus heavy players, and the index
   questions below, run with `psql` on the dev database.
4. **Delivery.** `backend/scripts/delivery_smoke.py` (30 moves, limit 100 ms) runs
   against one worker and against two workers (the peer is a second uvicorn process
   on port 8001). For production-style numbers, both workers also run without
   `--reload`. `backend/scripts/fanout_smoke.py` measures the same move-to-opponent
   time with K spectators in the room, plus the time until the last of them has the new
   state (command in "Spectator fan-out" below).

## Statements per action (seeded data, heavy player)

The counts stayed the same in every run. Each `ms` figure is the client-side sum of
statement round trips under shared-host load (two runs, before any change), so it is
indicative only. The server-side execution times are in the next section.

| Action | Statements | Sum of round trips (ms) |
|---|---|---|
| Login | 11 (3 rate-limit upserts + 3 stale-throttle deletes, user, expired-session cleanup, ratings, insert) | 12.9 / 15.2 |
| Refresh | 8 | 6.3 / 13.7 |
| History page 1 / page 50 | 2 / 2 | 8.5 / 9.4 |
| Replay / PGN download | 5 / 5 | 7.0 / 4.2 |
| Leaderboard page, anonymous / signed in | 5 / 8 | 8.0 / 13.6 |
| Profile (heavy player, signed in) | 8 | 22.8 / 18.7 |
| Rating history chart | 4 | 11.1 / 13.7 |
| Queue join / heartbeat / status / pair | 14 / 11 / 8 / 17 | 13-23 |
| WS player connect (auth, presence join, first state) | 14-16 | 10-12 |
| **WS move, 2 players + 1 spectator** | **30** (mover 10: rate limit 2, session 1, lock, moves, clock x2, update, insert, notify; each player reload 7: session, lock, moves, clock, players, presence, chat; spectator 6) | 63-139 |
| WS chat / draw offer | 32 / 29 | 50-158 |
| Idle, 3 sockets, 6 s | 9 (5 s poll: session + game row per socket; 10 s presence refresh) | 12-13 |

**No N+1 pattern was found.** Every action issues a constant number of statements,
whatever the length of the game or the size of the tables. Lists (history, leaderboard, recent
games, replay moves) are single joined queries. The per-move cost grows with the number
of sockets in the room, because each one reloads committed state; that is by design
(`services/notifications.py`). `tests/integration/test_query_counts.py` now fails if a
player or spectator reload stops being constant. It was checked against a deliberate
per-move query, which raised the count from (4, 3) to (12, 11).

Small per-message costs I saw and left alone, because the measurements do not justify
changing them: every rate-limited call also runs the bounded stale-throttle
`DELETE ... LIMIT 100 SKIP LOCKED` (0.088 ms server time in the login plan, with nothing stale),
and `play()` reads `clock_timestamp()` twice on purpose, so validation time is not
charged to the player.

## Query plans (`EXPLAIN (ANALYZE, BUFFERS)`, server execution time)

| Query | Plan | Time |
|---|---|---|
| History page, heavy player (1,514 games, 25 % of the table) | Seq scan on games (correct at this selectivity) + top-N sort | 8.5 ms |
| History page, typical player (28 games) | BitmapOr of `ix_games_white/black_history` | 0.79 ms |
| Profile recent games, heavy / typical | Seq scan + hash join / BitmapOr | 12.4 / 0.15 ms |
| Peak rating per speed, heavy (before 0009) | Bitmap on `ix_rating_changes_user_id` (after 0009: `ix_rating_changes_user_speed_created`, see below) | 0.47 ms |
| Rating-history chart, heavy (420 points) | Bitmap on `ix_rating_changes_user_speed_created` + top-N | 1.2 ms |
| Leaderboard rows, counts, viewer rank | Index walk / small scans of user_ratings (900 rows) | 0.02-0.16 ms |
| Replay moves (78 plies) | `pk_moves` range | 0.08 ms |
| Clock sweep flag query (every 0.5 s per worker) | `ix_games_status` | 0.06 ms |
| Forfeit sweep (x2 per sweep) | `ix_games_status` | 0.24 ms |
| Queue `search_state`, abort cooldown | BitmapAnd / BitmapOr on history indexes | 0.04-0.06 ms |

The only sequential scans on large tables are the heavy player's history and recent
games. There the planner is right: the player owns a quarter of the table. A typical
player gets index plans. No new index is justified.

## Index review against `models.py` and migrations 0001-0009

* **Fixed: unusable partial indexes.** `ix_games_active_rated_white/black` (0004,
  `WHERE rated AND status = 'active'`) were written on every game change but never
  used. `Game.rated.is_(True)` compiles to `rated IS true`, and PostgreSQL cannot prove
  that this implies the index predicate. With the indexes the only option
  (`enable_seqscan = off`, other indexes dropped inside a rolled-back transaction),
  `rated IS true` still seq-scanned, while bare `rated` used both partial indexes.
  The queue's `search_state` and the forfeit sweep now filter on `Game.rated`. The
  column is NOT NULL, so the meaning is identical. Before and after, with 2,000 extra
  active games added in a rolled-back transaction:

  | Query | Before (`rated IS true`) | After (`rated`) |
  |---|---|---|
  | search_state (queued player, no active rated game) | BitmapAnd of `ix_games_status` (2,075 rows) and history indexes (1,532 rows), 0.349 ms | BitmapOr of `ix_games_active_rated_*` (0 rows), 0.064 ms |
  | forfeit sweep (runs 4x per second per worker) | Bitmap on `ix_games_status`, 2,073 rows filtered, 89 heap blocks, 0.843 ms | Bitmap on `ix_games_active_rated_black`, 30 rows filtered, 6 heap blocks, 0.134 ms |

* **Fixed: duplicate index.** `ix_rating_changes_user_id` (0001) is a strict prefix of
  `ix_rating_changes_user_speed_created` (0007). Migration **0009** drops it (its
  downgrade recreates it). With a literal user id, five runs each for the peak-rating
  and recent-games queries gave 0.34-0.63 / 1.28-2.29 ms with the old index and
  0.40-0.63 / 1.38-1.65 ms without it: the same plans with the composite index, within
  noise. Without it, every rating_changes row costs one index entry fewer, and 96 kB
  (15 %) of that table's index space goes on this data. The composite index still
  covers the `(user_id, speed)` foreign key. `alembic check` is clean, and
  `tests/integration/test_migration_0009.py` round-trips 0008 to 0009 to 0008 to 0009.
  It checks that rows and the rest of the schema are unchanged, and that a user_id
  lookup still uses an index.
* **Kept:** `ix_games_status` serves the sweep and the queue. `uq_moves_game_request`
  is the largest index (29 MB on 432k moves, more than `pk_moves` at 24 MB). It
  enforces move idempotency, so it stays. Foreign keys without an index are
  `game_messages.user_id`, `game_presence.user_id`, `matchmaking_tickets.session_id`
  and `games.rematch_game_id`. They are only checked when a user, session or game is
  deleted: accounts are never deleted, and the session cleanup in login touches a few
  rows of a small table. Nothing to add.

## Connection pooling

`backend/app/db/session.py`: `pool_size=5, max_overflow=5, pool_timeout=5,
pool_pre_ping=True`, plus one dedicated psycopg LISTEN connection. That is at most
**11 connections per process**. render.yaml runs one uvicorn process per instance and
one instance, so a deploy overlap peaks at about 22 connections. Render's
[connection-limits guide](https://render.com/tutorials/postgres-on-render/connection-limits-and-pooling)
gives 100 connections for every instance under 8 GB of memory (97 on legacy instance
types), so plan for about 90. Render runs no pooler in front of Postgres. The settings
are well inside the limit, and `pre_ping` covers connections that Render drops while
idle. **No change.** During the 48-spectator bursts below, sockets queued for the 10
pooled connections, but no pool timeout or 1013 close happened. Raise `pool_size` only
if live logs show "Game database operation unavailable" under load.

## WebSocket delivery (100 ms limit)

`delivery_smoke.py`, 30 moves, n=30 per run. Every run is listed, failures included.

| Setup | Runs (max ms) | Load average |
|---|---|---|
| Dev stack (`--reload`), one worker, while this review's full pytest suite and other jobs ran | 145.9 (fail), 95.5, 110.6 (fail), 99.2, 242.1 (fail) | about 7 |
| Same, two workers | 136.9, 134.1, 133.5, 192.3, 147.8 (all fail) | about 7 |
| Dev stack, after the pytest run finished | one worker 43.9, 57.4, 51.4; two workers 51.1, 81.2, 58.2 | 2.0-2.3 |
| No `--reload`, base e1d8402, one / two workers | 54.6, 42.5, 48.7 / 40.4, 45.4, 45.2 | 2.2-2.5 |
| No `--reload`, this review's code, one / two workers | 47.1, 45.2, 46.3 / 40.9, 38.3, 47.8 | 2.1-2.3 |
| No `--reload`, base again (load rising) | 65.1, 65.4, fail / 51.9, 91.4, fail | 2.1-3.7 |
| No `--reload`, this review's code again (load rising) | fail, 92.2, fail / fail, fail, fail | 4.7-6.3 |
| No `--reload`, later rounds (base / after) | 72.9, 63.3 / 75.3, 57.2 (one worker); 61.4, 47.0 / 92.9, 58.4 (two workers) | 3.2-4.1 |

The 100 ms check holds on a lightly loaded host (maximum 38-58 ms, means 33-45 ms) and
fails when the shared host is oversubscribed. Base and new code fail alike, so this is
CPU contention, not a regression. The first failing batch also ran next to two stale
in-process capture runs of mine, which I then killed. Render's free web instance has
far less CPU than this host, so **the 100 ms figure must be measured on the live
deployment** before anyone claims it there.

### Spectator fan-out (found and partly fixed)

Each spectator socket reloads after every commit, on the same event loop as the
players' sockets. Measured with K spectators in one room, 20 moves per run, a
production-style worker, base versus after, interleaved (`spectators=K`: opponent
mean/max; last spectator mean/max, in ms; load 3.3-4.3). The probe is
`backend/scripts/fanout_smoke.py` (needs the seeded `perf_` players; spectators sign in
four sockets per player, the per-user cap). From the repository root, with the dev
stack up and seeded:

```
docker compose exec -d -e UVICORN_RELOAD=false api sh -c "exec uvicorn app.main:create_app --factory \
  --host 127.0.0.1 --port 8002 --ws-max-size 8192 --ws-max-queue 8 \
  --no-proxy-headers --no-server-header > /tmp/w8002.log 2>&1"
docker compose exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qc "DELETE FROM auth_throttles"'
docker compose exec -T -e SPECTATORS=16 -e SMOKE_API_URL=http://127.0.0.1:8002 \
  api python scripts/fanout_smoke.py
```

Repeat the last two commands for each K (0, 4, 16, 48). The `DELETE` resets the
per-address throttles between runs; the base column ran the same probe with the five
changed files of e1d8402 copied back into the mounted `backend/`.

| K | Base, run 1 | After, run 1 | Base, run 2 | After, run 2 |
|---|---|---|---|---|
| 0 | 43.0 / 60.8 | 46.8 / 98.4 | 45.5 / 66.2 | 42.2 / 70.3 |
| 4 | 75.2 / 106.3; 78.4 / 121.4 | 84.6 / 172.0; 87.6 / 176.9 | 70.1 / 137.3; 69.6 / 132.3 | 73.4 / 96.8; 76.3 / 101.4 |
| 16 | 182.7 / 275.8; 197.8 / 300.6 | 141.4 / 197.3; 167.1 / 256.5 | 166.7 / 337.2; 212.6 / 397.4 | 137.4 / 161.0; 143.9 / 171.0 |
| 48 | 390.4 / 502.0; 455.8 / 656.4 | 203.1 / 452.5; 283.0 / 465.7 | 274.0 / 415.8; 468.5 / 745.3 | 242.7 / 357.4; 300.6 / 449.0 |

In-process, one spectator reload took 8.8 ms (78-ply game, sequential), and 48
concurrent reloads took 559 ms in total. Building the public state is about 60 % of a
reload (cProfile), and the loop processes the reloads one after another.

**Change (a large-room mitigation, not a general speed-up):** `api/watch.py`
`shared_public_state()`. Spectators that read the same
counters while a load is in flight share that one load. A load runs in its own
REPEATABLE READ session and is shielded, so a spectator that leaves does not cancel it
for the others. Each spectator still revalidates its session, reads the game row and
compares the watch-link hash (again against the shared snapshot) before sending.
Finished loads are never reused, so no spectator gets a state older than the counters
it read. Statements per move (in-process probe like step 2 with K spectator sockets and
6 moves; a load is counted per `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`): K=8 went from 72-100 to 45-65,
and K=16 from 120-170 to 61-102. The counts show 1-2 loads per move instead of K. Cost:
with exactly one spectator a move costs one statement more (30 to 31), and an idle
spectator poll one fewer. At K=4 the timing difference is within noise (one "after" run
was worse); the gain shows from K=16. Most rooms have 0-1 spectators and gain nothing.
Covered by `tests/test_spectator_loads.py` and the existing
`tests/integration/test_watch.py`.

**Remaining limitation:** each spectator still costs a session check, a game-row read and
a JSON send per commit: about 3 to 9.5 ms of event-loop time each, estimated from the
"after" rows as (opponent mean at K minus at K=0) / K (K=4: 9.5 / 7.8, K=16: 5.9 / 6.0,
K=48: 3.3 / 4.2 ms). Rooms with more than a few
spectators push the opponent's delivery past 100 ms on this host. A further step would
be one database poller per game and process that broadcasts the frame to its
spectators, which is a redesign and was not done. The cap of 64 spectators per process
bounds the worst case.

### Connection handling (code review, exercised by the tests above)

Per process: 128 sockets in total, 4 per user (player and spectator sockets
combined), 8 unauthenticated per address, 64 spectators. Slots are released
synchronously in `finally`. Presence `leave` is shielded with a 2 s cap. Rows left by a
crashed process are swept after 1 day, and live rows are refreshed every 10 s. An idle
player socket costs 2 statements per 5 s poll, plus one presence update per 10 s. At the
128-socket cap that is about 60 statements/s per process, each well under 1 ms.

## Not verified here (needs a live Render deployment)

* The 100 ms delivery figure and spectator fan-out on Render's CPU allowance, and
  through Render's proxy.
* Real connection counts during a deploy overlap. Check them with
  `SELECT count(*) FROM pg_stat_activity` on the live database.
* Plans on production-sized data. The seeded data favours seq scans for the one heavy
  account by design.
