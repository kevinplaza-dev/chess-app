# Simplification pass (after Phase 12)

A cleanup pass based on a read-only audit of the whole repository. Behaviour,
security controls, validation, accessibility and test coverage were preserved.
Each bug fix has a regression test where practical. No migration was added and
no existing migration was edited.

## Bugs fixed

- **nginx security headers:** a `location` with its own `add_header` drops every
  server-level header, so `/api/`, the history import route and `/assets/` were
  served without the CSP, `X-Frame-Options` and `Referrer-Policy`. The headers
  now live in `frontend/security-headers.conf` and are included at server level
  and in each location that sets its own headers. The large-body routes (PGN
  import, avatar upload) are nested inside `/api/` and only raise their limits.
- **Computer worker timeout:** a live but stuck search used to hold its slot
  forever, and two of them stalled every computer game on the process. The wait
  is now bounded (`SEARCH_TIMEOUT`, 10x the Hard budget). On a timeout the slot
  is freed, the late result is never used, the pool's processes are stopped and
  the next search gets a fresh pool. `close()` is bounded too.
- **Board description in online games:** the board's `aria-describedby` pointed
  at an element that only existed in computer games. Each caller now passes the
  id, and the game page always renders its keyboard help.
- **Session restore error:** Game, Watch, History, Replay and Import showed
  "Sign in" when restoring the session failed. They now show the retryable
  `SessionStatus` error, like Home and Matchmaking.
- **Practice page text:** removed the stale "online games and clocks arrive in
  later phases" copy.
- **Refresh expiry clock:** refresh expiry is checked against database time,
  like every other session check.
- **Oversized CSRF header:** now rejected with 403 instead of 422.
- **Empty bearer header:** the client never sends `Authorization: Bearer ` with
  an empty token after a concurrent request cleared it.

## Simplifications

- **One place for each rule:** shared player/spectator socket caps and
  handshake helpers (`app/api/sockets.py`); one `client_address()` helper (the
  "never trust forwarding headers" policy); `FIRST_MOVE_WINDOW`; one
  `touch_activity`/`color_of`; one `game_moves()` query; one CSRF signing
  helper; refresh-cookie helpers in one module; `AuthThrottle` in `models.py`;
  `START_FEN` from the engine; one `openGameSocket()` for the game and watch
  pages (backoff, watchdog, auth in the first message); result/status/UCI and
  heartbeat schemas defined once.
- **Dead code removed:** `GameNotifications.ready`, `current_user` forwarder,
  impossible CSRF length checks, the test-only `prune` search flag, the
  no-cache branch of `play()`, the hidden practice eyebrow.
- **Engine:** castling transit uses `attacked()` directly; the piece direction
  table is a module constant.
- **Tailwind removed:** it supplied one class (`sr-only`, now the existing
  `.visually-hidden`) and its CSS reset, which is replaced by a short reset in
  `styles.css`. Stylesheets are imported once, in order, from `main.tsx`;
  selects and textareas use `.field`; duplicate CSS rules merged. 120 full-page
  screenshots compared before and after (10 routes, 3 themes, light/dark,
  desktop/phone).
- **Infra:** compose enables reload with `UVICORN_RELOAD` instead of repeating
  the uvicorn command and its security flags; the frontend image builds as
  `node` without a `chown -R` layer; CI uses Node 24 like the image.
- **Tests:** shared integration helpers in `tests/integration/helpers.py` (no
  test module imports another); redundant per-call `Origin` headers removed;
  one `TEST_DATABASE_URL` safety check; shared `FakeSocket` and start board in
  Vitest fixtures; `unstubGlobals` in the Vitest config; shared helpers for the
  Python smokes in `backend/scripts/wire_smoke.py`. No test was deleted.
- **Docs:** README verification section without hard test counts;
  `docs/DOCKER_MAC.md` starts from `git clone`; plan and design docs corrected.
