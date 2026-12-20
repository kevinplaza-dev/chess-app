# Frontend render profile: game room

Final review, December 2026, base commit `e1d8402`. This profile covers React re-renders and main-thread
cost in the game room (`frontend/src/pages/GamePage.tsx`) during play, clock ticks and WebSocket traffic.

**Result: no render optimisation is justified, and the game-room code is unchanged.** On a 4× CPU-throttled
Chromium the most expensive React commit was 22.8 ms, a clock tick cost 0.27 ms, and nothing leaked over an
82-ply game. A regression test now covers the one property that keeps the room cheap: clock ticks and
heartbeats never re-render the board.

## Answers

| Question | Answer (numbers below) |
|---|---|
| Does each clock tick re-render the whole board? | **No.** `GameClock` keeps its own 100 ms `now` state. A tick commits only the running clock: 100 ticks gave 100 `GameClock` renders, 0 `Chessboard` and 0 `Piece` renders, 0.27 ms per commit at 4× (0.06 ms at 1×). |
| Does an incoming chat or presence message re-render the board? | **Yes**, once per frame. A chat message arrives as a chat frame plus the state frame from `touch_activity`, so it causes 2 `GameRoom` + 2 `Chessboard` renders. It cost 11.1 ms of commits at 4× (1.9 ms at 1×). This is wasted work, but it is cheap: the server allows 5 messages per 10 s and the largest commit was under 11 ms at 4×. A fix would have to memoise `Chessboard` with a stable `onMove` and stable `position` identity, which is not worth the extra code. |
| Does a move cause more renders than necessary? | **Slightly.** A position change renders `Chessboard` twice: once for the new props, then again because the reset effect calls `setPromotion([])`, and a new empty array never matches the old one. An incoming move cost 6.4 ms of commits at 4× (1.7 ms at 1×), so the extra render costs about 1–2 ms at 4×. That is too small to justify a change (see "Not changed"). A click fires pointer, focus and click events, and their small state updates give 4–5 `Chessboard` renders per own move. Most of these bail out early: 42 `Piece` renders for 4 board renders on a select click. |
| Any long tasks over 50 ms at 4× throttling? | **Few, and React is not the cause.** Over 78 plies the trace shows 14 tasks over 50 ms (51–75 ms; trace overhead included), against 5,116 tasks under 4 ms. The long ones are click input tasks: the scripted coordinate click (`page.mouse.click`, which reaches Chromium as raw CDP `Input.dispatchMouseEvent` events) delivers pointerdown, pointerup, focusin and click in one task, where a human click spreads them out. One was a 59 ms paint. No React commit exceeded 22.8 ms. With reduced motion the untraced run had 0 long tasks. At 1× there were 0 long tasks after the first move. |
| Memory growth over a long game? | **Bounded.** After GC, the heap went from 4.9 MB to 6.0 MB over 82 plies and 11 chat messages. DOM nodes went from 456 to 780 (the move list and chat log). JS event listeners stayed at 255 for the whole game and fell to 173 after leaving the room, along with the nodes (173). In jsdom, unmounting the room leaves 0 timers and a closed socket, and removes the `offline` listener. |
| WebSocket client correct? | **Yes.** See "WebSocket client review" below. |

## Method

1. **jsdom render counts** (exact and repeatable). A throwaway Vitest harness mocks `Chessboard`, `Piece`,
   `GameClock` and `GameChat` with counting wrappers that call the real component, so the counts are real
   renders. It wraps the page in `<Profiler>` and drives the existing `FakeSocket` with fake timers: one state
   frame, 100 × 100 ms ticks (one `act` per tick), 10 chat frames, 10 presence frames, 10 heartbeats, 10 move
   frames, and a select, move and acknowledgement by the player.
2. **Real Chromium, production build.** `npm run build` is served by `vite preview` on 127.0.0.1:5182, with
   the API proxied to the e2e stack on :8100. The proxy rewrites `Origin` to `http://127.0.0.1:5180`, the only
   origin the e2e API trusts. The e2e stack's own :5180 is a Vite *dev* server, so it is not used for numbers.
   Two players (A on a 390×844 phone viewport, B on desktop) play a private 3+2 game for 82 legal plies. The
   plies come from the project's engine with seed 0 and exclude promotions, captures that end the game, and
   claimable draws. B also sends 11 chat messages and reloads once to cause presence frames. Only A is
   measured, with `Emulation.setCPUThrottlingRate` 4 (and 1).
   - A is driven with raw CDP mouse events (`page.mouse.click` at a square's coordinates) and a cheap 50 ms DOM poll, never with Playwright locators,
     because the injected selector engine would otherwise dominate A's script time. The cost of the poll
     alone is measured as its own calibration phase.
   - Per phase: `Performance.getMetrics` deltas (TaskDuration, ScriptDuration, RecalcStyle, Layout), a
     `longtask` PerformanceObserver, and `HeapProfiler.collectGarbage` → `Runtime.getHeapUsage` /
     `Memory.getDOMCounters`.
   - One run records a `Tracing` trace (long-task breakdown) and one a CPU profile of the 78-ply phase.
3. **Real Chromium, React profiling build.** This uses a throwaway copy of `frontend/` that is never
   committed. It aliases `react-dom/client` to `react-dom/profiling`, wraps the app in `<Profiler>` and adds
   per-component render counters. The same script then reports React commits, commit time and the largest
   commit per phase.

The scripts, the throwaway harness, the instrumentation diff and the raw JSON are one-off
measurement tools, so they are not committed. They are archived with the final-review evidence,
outside the repository (`fe-perf/scripts/` and `fe-perf/evidence/`; `<scripts>` below). Without that
archive, the method above is the specification to rewrite them from. Commands used:

```sh
cd frontend && npm ci && npm run build
# production build against the e2e API (stack: docker compose -p chess-e2e -f compose.e2e.yaml up -d --wait)
PREVIEW_ROOT=$PWD PREVIEW_DIST=$PWD/dist npx vite preview --config <scripts>/preview.config.mjs &
<scripts>/run.sh out.json PLIES=80                    # 4× throttle, motion on
<scripts>/run.sh out.json PLIES=80 REDUCED=1          # reduced motion
<scripts>/run.sh out.json PLIES=80 TRACE="plies 3"    # + trace of the 78-ply phase
# profiling build: apply profiling-instrumentation.diff to a copy, `npx vite build`, serve it with PREVIEW_PORT=5183
<scripts>/run.sh out.json PLIES=80 BASE=http://127.0.0.1:5183 [THROTTLE=1]
# jsdom counts: copy GameRenders.harness.test.tsx into frontend/src/test/, then
RENDERS_OUT=/tmp/renders.json npx vitest run src/test/GameRenders.harness.test.tsx
```

Unset `HTTP(S)_PROXY` for localhost and set `CHROMIUM_PATH` when running in the cloud container. The container
has 4 vCPUs shared with other jobs, so wall-clock and per-second figures vary by about ±40% between runs.
Render counts and commit counts do not vary.

## Numbers

### jsdom (render counts are exact; ms values are jsdom, which runs slower than a browser)

| Scenario | GameClock | Chessboard | Piece | GameChat | commits | commit ms |
|---|---:|---:|---:|---:|---:|---:|
| 100 clock ticks (10 s) | 100 | 0 | 0 | 0 | 100 | 8.99 |
| 10 chat frames | 20 | 10 | 320 | 10 | 10 | 66.19 |
| 10 presence frames | 20 | 10 | 320 | 10 | 10 | 46.48 |
| 10 heartbeats | 0 | 0 | 0 | 0 | 0 | 0 |
| 10 move frames (new FEN each) | 20 | 20 | 640 | 10 | 20 | 49.21 |
| player selects e2 | 0 | 1 | 32 | 0 | 1 | 1.37 |
| server acknowledges the player's move | 2 | 2 | 64 | 1 | 2 | 3.23 |

### Chromium, React profiling build, 4× CPU throttle (`prof-before-2.json`)

| Phase | React commits | commit ms | largest commit | renders |
|---|---:|---:|---:|---|
| idle 10 s, own clock running | 100 | 27.5 | 1.3 | GameClock 100 |
| B sends 10 chat messages | 246 | 148.7 | 10.5 | GameRoom 19, Chessboard 19, Piece 608, GameClock 265 |
| plies 3–80 (78 plies) | 506 | 757.7 | 12.8 | GameRoom 117, Chessboard 423, Piece 8,579 |
| single: own select click | 10 | 4.5 | 2.3 | Chessboard 4, Piece 42 |
| single: own move + acknowledgement | 11 | 9.0 | 4.7 | GameRoom 2, Chessboard 5, Piece 82 |
| single: incoming move frame | 8 | 6.4 | 4.4 | GameRoom 1, Chessboard 2, Piece 40 |
| single: incoming chat message | 9 | 11.1 | 4.6 | GameRoom 2, Chessboard 2, Piece 40 |
| B reloads (presence frames) | 32 | 19.3 | 4.7 | GameRoom 2, Chessboard 2 |

At 1× (`prof-1x.json`) the same phases took 5.7, 31.0, 167.1, 0.4, 2.7, 1.7, 1.9 and 2.6 ms of commits, and no
single commit exceeded 6.2 ms. An earlier 4× run (`prof-before-1.json`) had a largest commit of 22.8 ms in the
plies phase.

### Chromium, production build, 4× CPU throttle (`prod-before-1.json`, motion on)

| Phase | wall ms | main-thread task ms | script ms | long tasks (max) |
|---|---:|---:|---:|---:|
| home page idle 10 s (baseline) | 10,006 | 6.6 | 0.0 | 0 |
| idle 10 s, own clock running | 10,005 | 318.6 | 151.7 | 0 |
| idle 10 s + 50 ms poll (calibration) | 10,053 | 663.9 | 196.2 | 0 |
| B sends 10 chat messages | 22,767 | 874.2 | 436.2 | 0 |
| plies 3–80 | 16,954 | 9,386.4 | 2,156.2 | 2 (57 ms) |
| idle 10 s after the game | 10,013 | 355.9 | 129.1 | 0 |

With reduced motion (`prod-before-reduced.json`) the 78 plies took 4,340.8 ms of main-thread time, down from
9,386.4 ms, with 0 long tasks. About half of the per-ply main-thread time is the 220 ms piece-slide animation's
frames (paint/composite), which is a feature. In the profiling build the same 78 plies cost 757.7 ms of React commits, under a tenth of the
production run's 9,386.4 ms of main-thread time.

A CPU profile of the plies phase (`prod-before-plies-cpuprofile-top.txt`) shows `getBoundingClientRect` as the
largest JS self time (676 ms over 78 plies). It comes from the slide-animation layout effect in `Chessboard`,
which forces the layout the next frame needs anyway. It is not extra work, and removing it would remove the
animation.

## WebSocket client review (`frontend/src/api/gameSocket.ts`)

- Backoff is `min(1000 · 2^n, 15000) + random(0–500)` ms. It resets only when `onFrame` confirms a state frame,
  so a server that accepts and then closes at once cannot cause a tight loop. Each attempt fetches a fresh
  ticket.
- No duplicate sockets or listeners: handlers are attached per socket. Frames from a replaced socket are
  ignored (`socket !== ws`). `stop()` sets `stopped` before it closes, so the close cannot schedule a retry, and
  a late `auth()` resolution after `stop()` opens nothing. A React StrictMode double effect therefore leaves one
  socket. `ws.onerror` closes the socket, and a second `close()` is a no-op, so one failure schedules one retry.
- The 10 s open watchdog and the 45 s idle watchdog (heartbeats every 15 s) are cleared on close and on stop.
- Close codes: the game room stops on 1008 and shows a message on 1013 while retrying. 4401 (expired auth)
  retries with a fresh ticket. The watch page stops on 1000, 1008 and 4403. These match the server's codes in
  `backend/app/api/games.py` and `backend/app/api/watch.py`.
- Info: after an `offline` event the room retries on its backoff schedule. When the network returns, the next
  attempt can take up to 15.5 s, because there is no `online` listener. That is acceptable, and the code is
  unchanged.

## Not changed (evidence says not worth it)

- **Memoising `Chessboard`/`Piece` for chat and presence frames.** This would save about 2–5 ms of commits per
  frame at 4×, on frames limited to about 1 per 2 s. It needs `memo`, a ref-based stable `onMove` in
  `GamePage`, and a position-identity check, because every state frame parses to a new `position` object.
- **`setPromotion([])` in the FEN-reset effect.** `setPromotion(current => current.length ? [] : current)`
  would drop one board render per position change, about 1–2 ms at 4×. It is a safe one-line change if a
  future profile ever shows it mattering.

## Regression guard

`frontend/src/test/GameRoom.renders.test.tsx` drives a timed game for 50 ticks and 5 heartbeats and asserts
0 `Chessboard` and 0 `Piece` renders. It then unmounts the room and asserts 0 timers and a closed socket.
Before committing, it was checked against two deliberate regressions, and it failed on both: a 100 ms state
interval added to `GameRoom` (`board: 50, pieces: 1600`), and a `GameClock` that never clears its interval
(`timers: 1`).
