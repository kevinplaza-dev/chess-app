# Phase 15 — performance, maintainability, test quality and production hardening

Phase 15 answers an independent review of Phase 14. That review raised five
areas: frontend performance, code maintainability, production security,
test quality, and documentation and presentation. Phase 15 covers the first
four and the security documentation. Phase 16 does the rest of the
documentation and presentation: new screenshots, the deployment guide, an
architecture diagram and an environment-variable reference.

No screen was added. Each user-visible change is listed under "What
changed". Nothing was deployed and no paid resource was created.

All measurements below come from command output recorded by the Phase 15
agents. The evidence files are outside the repository, under
`/mnt/project-files/phase15/` (paths are given in full where they are
cited).

## What changed

### Frontend loading

- Every page except Home, Sign in and Register is its own chunk, loaded
  with `React.lazy` behind one `Suspense` in `frontend/src/App.tsx`. Router
  navigations are transitions, so after the first page the current page
  stays on screen while the next chunk loads. A cold load of a lazy page
  shows "Loading the page...", the same status line and skeleton as the
  session check. (P15-01)
- Once the first load is done and the browser is idle, `main.tsx` fetches
  the other page chunks, so a later visit does not wait for the network.
  (P15-07)
- A page chunk that cannot load shows "This page didn't load." with a Try
  again button inside the normal layout, instead of a blank page. After a
  redeploy the tab reloads once per build to pick up the new chunks, but
  not while offline and not when storage is blocked
  (`frontend/src/chunkReload.ts`). (P15-05)
- The page heading takes focus when a lazy page arrives only if the user
  has not moved focus while it loaded. (P15-06)
- `timeControls` moved from `MatchmakingPage.tsx` to `types/api.ts`, so the
  game route no longer loads the Matchmaking chunk. (P15-04)
- Production nginx gzips CSS, JavaScript, SVG, JSON and plain text (level 5,
  1 KiB minimum) on static files and keeps gzip off for `/api` and the
  avatar route. `/assets/` sends one `Cache-Control` header instead of two,
  and nginx hides the API's copies of three headers it also sends.
  (P15-02, P15-03)
- CI fails if the entry chunk exceeds 140,000 B gzip or any lazy chunk
  exceeds 25,000 B gzip (`npm run size`,
  `frontend/scripts/check-bundle-size.mjs`). `chunkSizeWarningLimit` is
  unchanged. (P15-09)

### Code structure

- The `/games` room-creation form moved verbatim from `GamePage.tsx` to
  `frontend/src/pages/GameSetup.tsx`. GamePage went from 592 to 509 lines.
  (P15-10)
- `GamePage.tsx` no longer re-exports `gameStateSchema` for one test.
- `backend/app/api/games.py` is unchanged (see Decisions).

### Production hardening

- Unhandled exceptions answer 500 with the API's security headers. A
  catch-all handler in `backend/app/main.py` adds them; the body, status and
  CORS behaviour are as before, and the exception is still re-raised for the
  server log. (P15-13, P14-33)
- Every GitHub Action is pinned to a commit SHA with the tag in a comment.
  (P15-14, P14-35)
- Both pip locks carry hashes (`uv pip compile --generate-hashes`); the
  Dockerfile, CI and `pip-audit` use `--require-hashes`. The `==` pins did
  not change. (P15-15, P14-37)
- The production stage of `backend/Dockerfile` sets `APP_ENV=production`.
  Development, compose, CI and e2e are unchanged, and an explicit `APP_ENV`
  still wins. (P15-16, P14-38)
- New tests model the intended Render proxy chain with the real rate
  limiter (see Decisions). No app code changed for this.
- `SECURITY.md` and `.env.example` give proxy advice that matches those
  tests, list the fixed items as fixed, and record the abuse numbers below.
  (P15-17, P15-21)

### Small UI fixes from the audits

- Signed-out page headings on `/games/:id`, `/history`, `/history/import`
  and the replay route can take focus, and the watch page's invalid-link
  view focuses its own heading. No visual change. (P15-33)
- The signed-out leaderboard prompt "Sign in to see where you rank." stays
  on one line; before, the link and the text sat at opposite ends of the
  row. CSS only. (P15-34)

### Tests

See "Test quality".

## Findings

Severity is the reviewer's rating for this app. Type separates confirmed
defects (reproduced, with evidence) from suggestions and known limitations.
Status is the state on this branch: Fixed, Decision (looked at, left as it
is, reason below), Known limitation, Proposal needs Kevin, or Phase 16.

| ID | Area | Finding | Type | Severity | Status | File |
| --- | --- | --- | --- | --- | --- | --- |
| P15-01 | Perf | One 606.83 kB entry chunk held every page and about 100 kB of inlined piece SVGs | Review finding, measured | Low | Fixed (`338f153`) | `frontend/src/App.tsx` |
| P15-02 | Perf | Production nginx sent JS, CSS and SVG uncompressed (425 kB entry on the wire) | Defect | Medium | Fixed (`dfccd0c`) | `frontend/nginx.conf.template` |
| P15-03 | Perf | Two `Cache-Control` headers on `/assets/`; API responses through nginx repeated three security headers | Defect | Info | Fixed (`dfccd0c`) | `frontend/nginx.conf.template` |
| P15-04 | Perf | The game route loaded the Matchmaking chunk for one constant | Defect | Low | Fixed (`2cc11f7`) | `frontend/src/types/api.ts` |
| P15-05 | Perf | Introduced by P15-01: a failed page chunk blanked the app; offline, the reload landed on the browser's error page; blocked storage threw | Defect | Medium | Fixed (`0c5d7f2`, `596f7df`) | `frontend/src/App.tsx`, `chunkReload.ts`, `main.tsx` |
| P15-06 | A11y | Introduced by P15-01: a slow chunk pulled focus back from a keyboard user who had started tabbing | Defect | Low | Fixed (`6b634f8`) | `frontend/src/App.tsx` |
| P15-07 | Perf | Introduced by P15-01: on slow networks the first visit to a lazy page gave no feedback for about 1.3 s and counted layout shift (phone `/history` CLS 0.6027) | Defect | Low | Fixed by idle prefetch (`9e30683`); measured on desktop only | `frontend/src/main.tsx` |
| P15-08 | Perf | A cold direct load of a game room takes one extra round trip (60 to 90 ms slower under Slow 4G) | Limitation | Low | Known limitation (piece-SVG proposal offsets it) | `frontend/src/App.tsx` |
| P15-09 | CI | Nothing failed CI if the entry grew back | Suggestion | Low | Fixed (`62e0782`) | `frontend/scripts/check-bundle-size.mjs` |
| P15-10 | Maint | `GamePage.tsx` (592 lines) held the room-creation form, which shares no state with the room | Suggestion | Low | Fixed (`25424be`, `4489c01`, `0b85eb1`) | `frontend/src/pages/GameSetup.tsx` |
| P15-11 | Maint | `games.py` (400 lines) | Review finding | Info | Decision: unchanged | `backend/app/api/games.py` |
| P15-12 | Maint | A test helper's wrong type needed `type: ignore` | Suggestion | Low | Fixed (`3190e26`) | `backend/tests/test_error_headers.py` |
| P15-13 | Security | Unhandled-exception 500s skipped the API's security headers (P14-33) | Defect | Low | Fixed (`4d6ae6f`) | `backend/app/main.py`, `middleware.py` |
| P15-14 | Security | Actions pinned to tags (P14-35) | Suggestion | Info | Fixed (`ce12b0d`) | `.github/workflows/*.yml` |
| P15-15 | Security | pip locks had no hashes (P14-37) | Suggestion | Info | Fixed (`af24919`) | `backend/requirements*.lock`, `backend/Dockerfile` |
| P15-16 | Security | `APP_ENV` defaulted to `development` in the production image (P14-38) | Limitation | Info | Fixed in the image (`dcc3cd3`); other runs still default to development | `backend/Dockerfile` |
| P15-17 | Docs | `SECURITY.md` and `.env.example` said "never a whole network", which contradicts the Render tests (10.0.0.0/8 plus Cloudflare) | Defect | Low | Fixed (this phase's doc commit) | `SECURITY.md`, `.env.example` |
| P15-18 | Security | Render's proxy chain is unverified; trusting Cloudflare's ranges lets a Cloudflare Worker forge the client address | Limitation | Medium | Known limitation; Option B is a proposal | `SECURITY.md` |
| P15-19 | Security | Distributed login lockout (measured below) | Limitation | Medium without trust, Low with | Known limitation; options B and C are proposals | `backend/app/api/auth.py` |
| P15-20 | Security | Private-room spam against another account (P14-31, measured below) | Limitation | Low | Known limitation; per-target cap is a proposal | `backend/app/api/games.py` |
| P15-21 | Docs | `SECURITY.md` listed four fixed items as open limits | Defect | Low | Fixed (this phase's doc commit) | `SECURITY.md` |
| P15-22 | CI | `pip-audit` itself is installed by version, not hash | Suggestion | Low | Open | `.github/workflows/security.yml` |
| P15-23 | Deploy | The draft Blueprint's health check (`/`) is served by nginx and cannot see the API | Limitation | Low | Phase 16 (document it) | not in the repo |
| P15-24 | Tests | `IS_REACT_ACT_ENVIRONMENT` was unset, so React warned in the leaderboard tests and stayed silent about updates outside act() | Defect | Low | Fixed (`ab8ac03`) | `frontend/src/test/setup.ts` |
| P15-25 | Tests | `FakeSocket.close()` ran act() inside React's effect cleanup (social and game-page warnings) | Defect | Low | Fixed (`a097fcc`) | `frontend/src/test/fixtures.ts` |
| P15-26 | Tests | Direct `focus()`, `offline` events and `session.login()` updated state outside act() | Defect | Low | Fixed (`a3f3d01`) | `Chessboard*`, `GamePage`, `session` tests |
| P15-27 | Tests | WatchPage tests depended on order (failed with `--sequence.shuffle`, seed 1797735895734) | Defect | Low | Fixed (`b686485`) | `frontend/src/test/WatchPage.test.tsx` |
| P15-28 | Tests | After P15-01, the routing title test could finish before its page chunk and print a late act() warning (shuffle seed 1) | Defect | Low | Fixed (`a7bc11f`) | `frontend/src/test/AppRouting.test.tsx` |
| P15-29 | Tests | After P15-01, the history contrast e2e spec failed every run: StrictMode sends two history requests and the spec held only the first | Defect | Medium (CI red) | Fixed (`0d90682`); see final gate | `frontend/e2e/history-contrast.spec.ts` |
| P15-30 | Tests | `test_presence.py` failed once in 2 of 3 full backend runs at `07caaea` (0 of 2 at base); did not reproduce alone (13 runs) | Limitation | Low | Open, cause not established | `backend/tests/integration/test_presence.py` |
| P15-31 | Tests | The act() guard misses warnings hidden by a `console.error` spy and warnings that arrive after a file's last hook | Limitation | Info | Open (CI log grep is a proposal) | `frontend/src/test/setup.ts` |
| P15-32 | Docs | Phase 14 docs say 916 backend tests; the Phase 14 head runs 917 | Review finding | Info | Explained (see Test quality) | `docs/PHASE14.md` |
| P15-33 | A11y | Signed-out headings on four routes could not take focus; the watch page's invalid-link view dropped focus (both before Phase 15) | Defect | Low | Fixed (`14def3b`) | `GamePage`, `HistoryPage`, `ImportPage`, `ReplayPage`, `WatchPage` |
| P15-34 | UI | The signed-out leaderboard prompt was split across the row (before Phase 15) | Defect | Low | Fixed (`1cc20d6`) | `frontend/src/leaderboard.css` |
| P15-35 | UI | With one rated game the profile reads "Rapid rating went from 1216 to 1216 over 1 game" (before Phase 15; tests assert this wording) | Defect | Low | Proposal needs Kevin (copy or API change) | `frontend/src/components/RatingChart.tsx` |
| P15-36 | Docs | A test docstring pointed to files that are not in the repository | Defect | Info | Fixed (this phase's doc commit) | `backend/tests/integration/test_render_proxy_chain.py` |
| P15-37 | Docs | The README screenshot predates themes, profiles and the leaderboard | Review finding | Low | Phase 16 | `docs/images/game.png` |
| P15-38 | Deps | Runtime npm licence text is not in the build (P14-36) | Limitation | Low | Phase 16 | `frontend/dist` |

## Performance: before and after

> Phase 15 measured the frontend bundle, cold load and WebSocket delivery. The final review
> added the profiling Phase 15 did not cover: the engine and computer opponent
> ([perf/ENGINE_AI.md](perf/ENGINE_AI.md)), SQL per action with `EXPLAIN ANALYZE` and
> spectator load ([perf/DATABASE_WEBSOCKET.md](perf/DATABASE_WEBSOCKET.md)), and React
> re-renders in the game room ([perf/FRONTEND_RENDERS.md](perf/FRONTEND_RENDERS.md)).

Base is `f480344` (Phase 14 head). Builds came from `git archive` copies
sharing one `npm ci`. Throttled timings ran on a shared 4-CPU container, so
treat milliseconds as indicative and bytes as exact.

### Build output (`cd frontend && npx vite build`)

| Chunk | Base `f480344` | Lazy pages `338f153` | Phase 15 `07caaea` |
| --- | --- | --- | --- |
| Entry (raw / gzip) | 606.83 / 176.50 kB | 425.27 / 131.20 kB | 426.69 / 131.58 kB |
| `Piece` (inlined piece SVGs) | in entry | 105.09 / 21.62 kB | 105.09 / 21.62 kB |
| `GamePage` | in entry | 22.35 / 7.52 kB | 22.29 / 7.49 kB |
| Vite ">500 kB" warning | yes | no | no |

At `07caaea` there are 16 JS files, 613,622 B raw in total. `npm run size`
reports the entry at 131,576 B gzip (budget 140,000) and `Piece` at
21,616 B (budget 25,000). The entry still holds react-dom (209.6 kB raw),
zod (95.0 kB), react-router (40.4 kB) and the Phosphor icons (35.1 kB);
app code in the entry is about 30 kB.

### Cold first load, signed out

Command: `CHROMIUM_PATH=/opt/pw-browsers/chromium node
/mnt/project-files/phase15/perf/measure-first-load.cjs "$PWD" <url> 3`.
The script stubs `/api` as signed out, throttles to 150 ms RTT and
1.6 Mbit/s down, and opens each route in a fresh context. "h1 ms" is the
time from navigation start until the page's `<h1>` is in the DOM, three
runs. "Game" is `/games/<id>`. Cells are JS requests / JS wire bytes / h1
ms.

Production nginx (`frontend/nginx.conf.template` and
`security-headers.conf` in `nginxinc/nginx-unprivileged:stable-alpine`, or
the production image for the gzip column):

| Route | Base `f480344` | Lazy pages, no gzip `9a8d59e` | Lazy pages and gzip `dfccd0c` |
| --- | --- | --- | --- |
| `/` | 1 / 607,664 / 3734-3900 | 1 / 426,110 / 2856-2921 | 1 / 132,937 / 1146-1218 |
| `/login` | 1 / 607,664 / 3807-3840 | 1 / 426,110 / 2877-2937 | 1 / 132,937 / 1142-1197 |
| Game | 1 / 607,664 / 3801-3820 | 7 / 572,907 / 3882-3935 | 7 / 174,261 / 1496-1582 |

`vite preview`, which gzips on its own, for comparison:

| Route | Base `f480344` | Lazy pages `338f153` |
| --- | --- | --- |
| `/` | 1 / 177,006 / 1398-1443 | 1 / 131,673 / 1113-1153 |
| Game | 1 / 177,006 / 1439-1458 | 7 / 169,587 / 1505-1520 |

Per file through the production image (`curl` with `Accept-Encoding:
gzip`): entry JS 425,273 to 132,079 B, CSS 45,997 to 10,373 B, a piece SVG
5,090 to 2,255 B. Files under 1,024 B and every `/api` response stay
uncompressed. Level 5 was chosen from local `gzip` runs on the entry chunk:
152,685 / 132,406 / 131,304 / 130,609 B at levels 1 / 5 / 6 / 9.

Whether Render's edge already compressed the old responses was not checked.

### Idle prefetch

Command: `node /mnt/project-files/phase15/fixes/lazy/measure-first-load-split.cjs`
(same throttle; JS requests started before and after the window `load`
event), `vite preview` builds. Cells are files / wire bytes.

| Route | Before load, no prefetch `6b634f8` | Before load, prefetch `9e30683` | After load, prefetch |
| --- | --- | --- | --- |
| `/` | 1 / 131,802 | 1 / 131,923 | 15 / 59,140 |
| Game | 1 / 131,802 (+6 / 37,911 after load) | 1 / 131,923 | 15 / 59,140 |

The critical path does not change within noise (h1 1108-1154 ms without
prefetch, 1120-1168 ms with it on `/`). Every visit pays 15 more requests
and 59,140 B after load, for pages the visitor may never open.

In-app navigation after the first load settled, 400 ms RTT and 400 kbit/s,
desktop 1280 x 800, signed out
(`node /mnt/project-files/phase15/fixes/lazy/verify-lazy.cjs`, scenario E):

| Navigation | Base `9a8d59e` (click to h1, CLS) | Phase 15 `596f7df` |
| --- | --- | --- |
| `/` to Appearance | 1323 ms, 0.0214 | 80 ms, 0 |
| `/` to Practice | 1333 ms, 0.0221 | 58 ms, 0 |

Not measured: a phone viewport and signed-in `/history` after the prefetch
(the 0.6027 CLS case in P15-07), API contention from the prefetch, and
Render's edge.

### WebSocket delivery

The 100 ms opponent-delivery check is unchanged. `delivery_smoke.py` on the
e2e stack at `07caaea`, n=30 per run: one worker mean 26.2 / 26.8 / 29.0 ms,
max 32.9 / 34.1 / 36.5 ms; two workers mean 25.3 / 24.2 ms, max 33.4 /
40.6 ms. Phase 14 recorded mean 25.6 ms, max 31.5 ms.

## Decisions

### GamePage: one extraction

`GameSetup` (the `/games` form) shares no state with the game room, so it
moved to its own file unchanged; a diff of the old function body against
the new file shows only the added `export`. `GameRoom` stays one component.
Its socket effect calls about 12 state setters and uses 8 refs, and the
action row reads 6 refs that the effects and focus logic also use. A
`useGameSocket` hook would have to return nearly all of that, and moving
the action row out would need about 20 props or a context. That moves lines
without reducing coupling. The one clean seam left is the outcome-music
block (`useOutcomeMusic(state, id)`), which is optional and was not done.

### games.py: unchanged

The file already reads in order: frame schemas, `error_frame`, `act`, then
the HTTP routes and `game_socket`; domain logic lives in `app/services/`.
Tests patch names on this module: `games.locked_game` and
`games.charge_limit` in `tests/integration/test_social_play.py`, and
`games.time` through `fast_clock` in `tests/integration/test_socket_edges.py`.
If `act` or the socket loop moved to another module, those patches would
still succeed but no longer reach the code, and the race tests would pass
without testing the race. `game_socket`'s `finally` releases the slot,
unsubscribes, cancels three tasks and records presence, and needs the
handler's locals.

### Client addresses behind Render

The intended chain (`frontend/src/api/client.ts` keeps the API on the same
origin):

```
visitor -> Cloudflare -> Render load balancer (TLS ends) -> nginx web service
        -> private network -> API private service -> Render Postgres
```

Render's docs say every service sits behind Cloudflare's DDoS protection,
but do not describe `X-Forwarded-For` or the balancer's addresses. The layout used here
comes from a Render founder's comment, a third-party write-up that saw
`REMOTE_ADDR` 10.x and `X-Forwarded-For: <client>, <Cloudflare edge>`, and
Cloudflare's own header docs. It is unconfirmed until a real deploy.

The API takes the right-most `X-Forwarded-For` entry that is not trusted:

| `TRUSTED_PROXY_IPS` | Key the API uses |
| --- | --- |
| `[]` (default) | nginx's private address: one budget for the whole site |
| `["10.0.0.0/8"]` | the Cloudflare edge, shared by many visitors; a trap |
| `10.0.0.0/8` plus every Cloudflare range | the visitor; a forged prefix is ignored |

- **Option A (no code change).** Trust `10.0.0.0/8` plus the Cloudflare
  ranges. `10.0.0.0/8` instead of nginx's exact address because Render's
  private addresses change between deploys and no range is documented.
  Limit: anyone can run a Cloudflare Worker that sends a forged
  `X-Forwarded-For`; Cloudflare appends the Worker's address, which is
  inside a trusted range, so the forged value becomes the key. The
  Cloudflare list must also be kept current.
- **Option B (proposal, not applied).** nginx sets `real_ip_header
  CF-Connecting-IP` with `set_real_ip_from 10.0.0.0/8`, and the API trusts
  only `10.0.0.0/8`. A Worker then gets its fixed Worker address. Checked
  in a local nginx container with 172.16.0.0/12 standing in for 10/8. Not
  applied because the header layout on Render is unconfirmed, it changes
  nginx for every deployment, and the trusted range would need to be
  configurable.

Tests: `backend/tests/integration/test_render_proxy_chain.py` (real limiter
and database: separate budgets per visitor behind one edge, forged prefixes
ignored, a forged victim address neither spends nor borrows the victim's
budget, IPv6 /64, login lockout, the 10/8-only trap, the default) and
`backend/tests/test_render_proxy_sockets.py` (the game socket sees the same
address as HTTP; the limiter is mocked there).

### Render topology

Render's free web services can send private-network traffic but cannot
receive it, and private services have no free plan. So nginx plus a
private API cannot be all free. Kevin chose to document a paid private API
service and to deploy nothing. Two other shapes were raised: two public
web services, with nginx proxying to the API's public URL (rejected: a
separate API origin would break the refresh cookie, so nginx would need
more changes; every API request would pass Cloudflare twice; the API would
be reachable without nginx's caps and headers; and Render's shared outbound
addresses would join the trust chain), and one
free service running both nginx and the API (raised in review, not
evaluated). Free Render Postgres expires 30 days after creation and has no
backups; Phase 16 must say what that means for a portfolio link.

### Abuse measurements

Reproduced against the real API at `f480344` with time simulated by expiring
throttle rows (`/mnt/project-files/phase15/abuse/ABUSE_REVIEW.md`):

| Scenario | Result |
| --- | --- |
| Password checks per hour against one account, 1 / 2 / 3 / 4+ addresses | 120 / 240 / 360 / 400 (the per-email cap) |
| Owner lockout, 4 addresses | about 4 of 12 five-minute slots |
| Owner lockout, 10 addresses | the whole 15-minute window; refresh of signed-in sessions still 200 |
| No proxy trust: 10 wrong guesses by anyone | that email locked out of new sign-ins for up to 5 minutes |
| No proxy trust: 31st sign-in attempt on the site in a minute | 429 for everyone |
| Private rooms from one account to one target | 10 per hour, then 429 `Retry-After: 3600` |
| Private rooms from one address with fresh accounts | 9 accounts, 90 rooms per hour |
| What the target sees | no notification; aborted unrated rooms in their private history; ratings, rated search and public profile unchanged |

With Option A, a Worker can supply many addresses, so the multi-address
rows need one person rather than many. The per-email cap of 400 guesses
per hour holds either way.

### The page-failed message

"This page didn't load." / "Check your connection, then try again." / Try
again is new copy. It appears only on the failure path that lazy loading
created, where the app was blank before the fix, and it reuses the session
error's layout and button. Kevin should confirm the wording.

## Test quality

- **act() environment.** Testing Library sets `IS_REACT_ACT_ENVIRONMENT`
  only when Vitest exposes globals, which this config does not. The setup
  file now sets it, and any printed act() warning also fails the test that
  caused it (`frontend/src/test/setup.ts`). A probe test with a late state
  update failed as expected and was deleted.
- **FakeSocket `close()` and `drop()`.** `close()` is the plain socket API
  the page calls, often from React's effect cleanup, where a nested act()
  warns. Tests that simulate a server or network close call `drop()`, which
  wraps `close()` in act(). Each `close()` call in a test that stood for a
  server drop became `drop()`; no assertion changed. The rule is now in the
  `FakeSocket` comment in `frontend/src/test/fixtures.ts`.
- **Shuffled order.** `npx vitest run --sequence.shuffle
  --sequence.seed=<n>` found two order problems: WatchPage tests ran signed
  out after the redirect test (seed 1797735895734), and the routing title
  test could print a late act() warning (seed 1). Both were fixed in the
  tests.
- **The history contrast spec** now holds every history request while it
  audits the loading state, because the lazy page mounts after the session
  resolves and StrictMode fetches twice on the dev server. Production builds
  do not double-run effects.
- **916 vs 917.** `docs/PHASE14.md` records 916 backend tests. Those gate
  results were committed in `3dd97e0` (01:10 UTC); `3a008c6` (01:15 UTC)
  then added `test_one_user_holds_at_most_two_pending_turns` for P14-39.
  The base suite at `f480344` gave 917 passed, 9 skipped, twice. Phase 15
  adds 22 backend tests (`test_render_proxy_chain.py`,
  `test_error_headers.py`, `test_production_image.py`,
  `test_render_proxy_sockets.py`): 939 at `07caaea`.
- New frontend tests: `PageChunks.test.tsx` (failed chunk, focus guard,
  prefetch), `chunkReload.unit.test.ts`, `HeadingFocus.test.tsx`,
  `checkBundleSize.test.ts` and `checkDocLinks.test.ts`. Recorded as seen
  failing before their fix: `HeadingFocus.test.tsx` (P15-33),
  `test_production_image.py` (P15-16), and `test_error_headers.py`, whose
  three 500 tests fail with the handler removed (P15-13).
- **Not changed:** `test_presence.py` (P15-30). No test was removed,
  skipped or weakened.

## Verification (final gate)

| Check | Result |
| --- | --- |
| Backend pytest (`alembic upgrade head && alembic check && pytest -q --cov`), 3 runs | 939 passed, 9 skipped (deep perft) each run; coverage 98.91% |
| `ruff check`, `mypy` | All checks passed; no issues in 57 source files |
| Script tests (`python3 -m unittest discover -s scripts -p 'test_*.py'` at the repo root) | 13 tests OK (includes `test_render_blueprint.py`) |
| Migration round trip (upgrade, downgrade -1, upgrade, downgrade base, upgrade, `alembic check`) | clean; 6 migration tests passed |
| Engine perft (`pytest engine_tests --runslow`) | 415 passed |
| Frontend (`tsc --noEmit`, `npm run test:coverage`) | 46 files, 712 tests passed; statements 98.14%, branches 96.35%, functions 97.2%, lines 99.73% |
| act() warnings in the Vitest log (`--reporter=default`) | 0 |
| `npm run build`, `npm run size`, `npm run docs:links`, `npm run typecheck:e2e` | OK; entry 426.69 kB raw / 131.58 kB gzip (budget 140,000 B); licence file with 14 entries |
| Playwright on the e2e stack, 2 full runs | 14 passed each run (6.4 and 6.2 min) |
| Network smokes (wire, history, computer, matchmaking) | passed |
| `delivery_smoke.py` (100 ms limit) | one worker, 5 runs: max 30.6–40.7 ms; two workers, 3 runs: max 32.6–44.2 ms; dev stack, 2 runs: max 51.8 and 31.2 ms |
| Production images built and started | backend: `APP_ENV=production` without being set, `/docs` 404, `http://` origin refused; frontend: gzip + immutable cache on JS, all security headers, SPA routes 200, `/licenses/THIRD_PARTY_LICENSES.txt` 200 |
| `npm audit`, `pip-audit` (both locks, `--require-hashes`), gitleaks | 0 vulnerabilities; none found; 109 commits, no leaks |

Run on the merged head `c181c63` in a 4-vCPU Linux cloud container (Docker, Chromium 1243, host Node 22). Only documentation changed after that commit. Full log: `FINAL_VERIFICATION.md` in the project files (outside the repository).

Not run: macOS, Node 24 on the host, the Playwright-pinned browser revision, a real Render deploy (the Blueprint was only parsed and unit-tested).

## Plugin use

| Plugin | What it did | Evidence (outside the repo) |
| --- | --- | --- |
| Ponytail | Rules in every agent brief. Its review found the blank page on a failed chunk (P15-05) with a tested patch, the Matchmaking coupling (P15-04), the one-file `pages/game/` folder (GameSetup now sits in the flat `pages/`), the `type: ignore` (P15-12) and the test-only re-export. Its audit upheld the GameSetup extraction and the unchanged `games.py`. | `/mnt/project-files/phase15/plugins/ponytail/REVIEW.md` |
| Superpowers | Test-first fixes and verification before claims. The code review confirmed P15-05 offline and the blocked-storage case in Chromium and cleared the 500 handler, hashes and `APP_ENV`. The security verification red-green tested the 500 handler, probed the proxy parser, tamper-tested `--require-hashes`, checked each Action SHA with `git ls-remote`, and found the stale `SECURITY.md` lines (P15-21). | `/mnt/project-files/phase15/plugins/superpowers/CODE_REVIEW.md`, `SECURITY_VERIFY.md`; `/mnt/project-files/phase15/VERIFICATION.md` |
| Impeccable | Audit of the lazy routes, fallback, GameSetup and heading focus in real Chromium (17/20). Found P15-05, P15-06, P15-07 (CLS), P15-33 and the missing pending feedback that the prefetch addresses. | `/mnt/project-files/phase15/plugins/impeccable/AUDIT.md` |
| Unslop | Read-only review of the UI and README prose. Found P15-34 and P15-35, the stale screenshot and status lines, and wrote the Phase 16 screenshot plan. Its copy rules were applied to this file and `SECURITY.md`. | `/mnt/project-files/phase15/plugins/unslop/REVIEW.md` |
| Elephant Goldfish | Five lenses on round 1. Found the proxy advice contradiction (P15-17), stale limits, the dangling docstring (P15-36), the 916/917 gap, the unstated `close()`/`drop()` rule, the single-service Render option, free Postgres expiry and the per-configuration abuse risk. The design-critic and zoom-out lenses ran in one context, which the plugin says is not an isolated review. | `/mnt/project-files/phase15/plugins/egm/*.md` |
| Claude Code Setup | Automation scan. Its bundle-budget and doc-link scripts became `npm run size` and `npm run docs:links` in CI. It found the late act() warning in shuffled runs (P15-28). Its CI log grep for act() warnings and weekly shuffled run were not adopted (P15-31). | `/mnt/project-files/phase15/plugins/claude-code-setup/RECOMMENDATIONS.md` |

## Left for Phase 16

- Screenshots of the current app (Classic, Gilded, Nitro, multiplayer,
  computer play, profiles, leaderboard), an architecture diagram, the
  deployment guide (`docs/DEPLOY.md`) and an environment-variable
  reference.
- The deployment guide must: set `APP_ENV=production` explicitly; confirm
  the proxy chain with a forged `X-Forwarded-For` before setting
  `TRUSTED_PROXY_IPS`; note that the health check cannot see the API
  (P15-23); and say what happens to data when free Postgres expires.
- Build the production backend image from the real `backend/Dockerfile`
  with normal TLS and record the output. Here it was built only from a copy
  that adds the sandbox's CA.
- Ship runtime npm licence text or a notices file (P15-38) and recheck the
  third-party asset credits.
- Lower `public-read` once production trusts the proxy.

## Proposals that need Kevin

Each changes behaviour or configuration that a user or deployer would
notice, so none was applied.

| Proposal | Effect | Evidence |
| --- | --- | --- |
| Emit piece SVGs as files instead of inlining them | `Piece` chunk 105.09 to 4.39 kB; a cold game-room load 466,355 B decoded instead of 567,058 B. Conflicts with the current assertion in `frontend/src/test/viteConfig.unit.test.ts` that piece SVGs use Vite's default inlining. | `/mnt/project-files/phase15/perf/proposal-piece-svg-files.patch`, `MEASUREMENTS.md` |
| Rating chart wording (P15-35) | Use the rating before the first charted game, or reword | `/mnt/project-files/phase15/plugins/unslop/REVIEW.md` D2 |
| Private-room per-target cap | For example at most 3 rooms an hour from one creator to one opponent, in the existing throttle table, no migration | `ABUSE_REVIEW.md` option A |
| Login lockout option B | Do not let the per-email bucket refuse the owner's correct password from a known device, without revealing a correct guess | `ABUSE_REVIEW.md` |
| Login lockout option C | Per-account backoff instead of a fixed window; likely a migration | `ABUSE_REVIEW.md` |
| nginx takes `CF-Connecting-IP` (Option B) | Closes the Cloudflare Worker forgery, after the real chain is confirmed | `/mnt/project-files/phase15/proxy/RENDER_NOTES.md` section 3 |
| Refuse to start without `APP_ENV` | Changes every non-Docker run | `RENDER_NOTES.md` section 5 |
| Skip the idle prefetch when the browser asks to save data (`navigator.connection.saveData`) | Saves the 59,140 B prefetch on metered connections; not measured | this file, "Idle prefetch" |
| Render Postgres plan | Paid database, or free with a documented reset, or docs only | `/mnt/project-files/phase15/plugins/egm/design_critic.md` |
| Hash-pin `pip-audit` in CI (P15-22) | CI only | `SECURITY_VERIFY.md` S1 |
| Fail CI on any act() warning in the log, plus a weekly shuffled run (P15-31) | CI only | `RECOMMENDATIONS.md` C2 |
