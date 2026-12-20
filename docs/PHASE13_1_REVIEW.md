# Phase 13.1 — stabilization review between Phases 13 and 14

An outside review (ChatGPT with subagents) sent Kevin 12 findings against
Phase 13. Phase 13.1 checks each finding against the real code, reproduces
the real ones with tests that fail first, fixes them, and has fresh
reviewers check the fixes. No new features, no stack change, no migration,
no change to the chess engine or authentication.

Base: Phase 13 (`ebd965f`, PR 9). Result: 50 commits, 54 files,
about +2,300 / −230 lines, much of it tests.

## How the review ran

30 Claude agents in five rounds, each with its own files so no two edited
the same code. Rules came from Ponytail (smallest complete change),
Superpowers (failing test first, nothing called done without the command
output) and Impeccable (accessibility and UI audit lens).

| Round | Agents | Work |
| --- | --- | --- |
| Explore | 5 | Backend, frontend, security, accessibility/E2E, docs. Each finding was checked against the code; the backend agent reproduced both high-priority bugs in Docker. |
| Fix 1 | 8 | One agent per area: rematch and clocks, game room, invite redirect, E2E isolation, board contrast, profile flake, leaderboard, docs. |
| Review 1 | 7 | Fresh agents: backend, frontend, accessibility, security, test mutation, real-browser hunt, docs and maintainability. |
| Fix 2 | 4 | Backend, frontend, board CSS, docs and config. |
| Review 2 | 4 | Fresh agents: whole-diff correctness, real-browser check, test mutation (39 mutants), docs. |
| Fix 3 | 2 | Frontend, docs. |

The baseline was rerun first on unchanged Phase 13 and matched the
reviewer's numbers: 834 backend passed / 9 skipped, 609 Vitest in 37 files,
4 helper tests, ruff, mypy (57 files) and Alembic clean, and Playwright 8/8
twice.

## Findings

Status: **Confirmed** = reproduced, **Resolved** = fixed and covered by a
test that failed before the fix, **Partial** = some of the claim held.

| # | Finding | Verdict | Resolved | Main test |
| --- | --- | --- | --- | --- |
| 1 | Duplicate rematch creation | Confirmed, worse than reported | Yes | `test_social_play.py::test_simultaneous_rematch_frames_create_one_game[accept-accept, offer-offer]` |
| 2 | Clock jumps back after resign or agreed draw | Confirmed | Yes | `test_social_play.py::test_final_snapshot_freezes_the_clock[...]` |
| 3 | Chat drafts disappear; other tab acks this tab | Confirmed | Yes | `GameRoom.test.tsx` chat tests, `GameChat.unit.test.tsx` |
| 4 | Invite link loses its destination after sign-in | Confirmed | Yes | `authComponents.unit`, `AppRouting`, `e2e/game.spec.ts` (3 new tests) |
| 5 | Rematch errors vanish | Confirmed, affects draw, resign and move errors too | Yes | `GameRoom.test.tsx` action-error tests |
| 6 | Profile contrast flake "Outside screenshot" | Confirmed (race in the spec) | Yes | Repro on demand; 10/10 then 14/14 ×5 suites |
| 7 | Board contrast | Confirmed, wider than reported | Yes | new `e2e/board-contrast.spec.ts` |
| 8 | E2E stack imports the dev `.env` | Partial: real risk, no active leak | Yes | `scripts/test_e2e_compose.py`, `tests/test_smoke_guard.py` |
| 9 | Leaderboard "Show my row" past 25,000 | Confirmed | Yes | `test_leaderboard_page.py`, `Leaderboard.test.tsx` |
| 10 | Rematch rules not explained | Confirmed | Yes | `GameRoom.test.tsx` rematch hint test |
| 11 | Docs consistency | Confirmed (3 parts), partial (1) | Yes | `scripts/test_e2e_compose.py` guards e2e commands |
| 12 | Further review | 14 new issues found | 13 fixed, 1 left (below) | see "New findings" |

Nothing in the list was rejected outright. Two claims were narrower than
stated: item 8 had no live leak (no SMOKE_* keys are ever written to `.env`
and the defaults were loopback), and item 11's install instructions already
ran `configure_env.py` for the dev stack; only the e2e "Run it" block and
the Node version were missing.

### 1. Duplicate rematch creation (high)

**Cause, as suspected.** `act()` in `backend/app/api/games.py` read the game
without a lock to decide whether to charge the create-game limit. Sessions
keep loaded values after commit (`expire_on_commit=False`), so the later
`SELECT … FOR UPDATE` in `locked_game` handed back the cached object without
refreshing it. Both frames saw "no rematch yet".

**Worse than reported.** Two simultaneous accepts created **3** games (not
2), and both frames wrote the same `activity_version`, so one socket never
saw the change. Two crossing offers created **no** rematch and lost White's
offer.

**Fix (Kevin's supplied patch, integrated and extended).**
- The unlocked pre-read is gone. Create-game is charged inside the game's
  locked transaction, only when this frame really creates the rematch
  (`rematch_creates`), for both players in user-id order. A refusal rolls
  back the rematch and both charges together.
- `charge_limit` in `services/rate_limit.py` does the count inside the
  caller's transaction; `enforce_rate_limit` is unchanged for every other
  route.
- `locked_game` uses `populate_existing=True` as a cheap guard if a caller
  ever pre-reads again.
- When the *opponent's* budget is spent, the player now sees "Your
  opponent can't start another game right now. Try again later." instead of
  the generic message.
- A due flag now settles before a rematch frame, as it already did for draw
  and resign frames.

**Deadlocks.** The only throttle write made while a game row is locked is
`charge_limit`, always game row first, then throttle rows sorted by user
id. Every other rate limit is its own short transaction with no game lock.
A test rematches two finished games between the same pair at once; with the
sort removed it fails with a real `DeadlockDetected` 10 out of 10 times.

**Tests (all through the real `games.act()` handler, held at a barrier):**
accept+accept and crossing offers (one game, colours swapped, unrated, charges
exactly (2,1), both sockets see the same game id); two games between one
pair at once without deadlock; a refused rematch rolls back and the socket
keeps working; whose budget ran out (own / opponent, including the partial
rollback); flag beats a rematch frame.

### 2. Clock jumps back after resignation or agreed draw (high)

**Cause, as suspected.** `end_game()` called `finish_game()`, which set the
status to finished without freezing the running clock, so `remaining()`
fell back to the balance stored at the start of the turn (2:35 became 3:00).

**Fix.** `end_game()` freezes both balances at the ending timestamp before
it finishes the game. Timeout (`expire`), disconnect forfeit (`abandon`) and
checkmate/stalemate/auto draws in `play()` already froze the clocks; freezing
inside `finish_game` instead would have charged the elapsed time twice in
`abandon()`. Increments, the 30 s first-move window and rating settlement
are unchanged.

**Tests.** Resign on White's turn, resign on Black's turn, draw accept and
crossing draw offers: the final frame on both sockets shows `running: false`
and the same balances as the stored row, the stored balance is 180000 minus
the elapsed time (within 1 ms), and a reconnect shows the same. A checkmate
case guards the unchanged path. In a real browser, resign and draw at about
25 s showed 2:35 / 3:00 on both screens, 4 s later and after a reload, which
matched the database.

### 3. Chat drafts disappearing (medium)

**Confirmed.** The client treated any chat message in its own colour as the
acknowledgement, so a late ack wiped text typed afterwards, another tab of
the same account acked this tab's message, a chat error after a move landed
on the board, and a resend after a timeout used a new request id (a stored
message could post twice).

**Fix.** The server now sends each chat message's `request_id` and names the
`action` (and `request_id`) in error frames. The client waits for its own
request id, live or in the reconnect history; clears the draft only if that
draft was actually sent and not edited since; reuses the same request id
when the same text is resent; routes chat errors to the chat; keeps focus in
the input. Server ids are validated with `z.guid()`, because the backend
accepts any 128-bit UUID and a non-RFC id (found in review) would otherwise
have broken every state frame and looped reconnects for everyone in the
room (this also affected move ids before 13.1).

### 4. Private invitations losing their destination (medium)

**Confirmed.** The "Sign in to play" link passed no return path and the
allowlist had no `/games/…` entry, so both sign-in and registration ended
on `/`.

**Fix.** `AuthForm.tsx` accepts `/games/<lowercase uuid>`; the in-page link,
the header Sign in / Create account links, and the login ↔ register switch
all carry it. The path still travels only in router state (never `?next=`),
so URLs can't drive a redirect. Uppercase room links now redirect to the
lowercase id (before, they never loaded). Open-redirect cases tested:
`//evil`, `/\evil`, `https://`, `javascript:`, `%2F%2F`, `../`, `?next=//`,
wrong-length ids, 36 dashes, a leading space and uppercase.

**Browser tests (`e2e/game.spec.ts`):** an invitee signs in from the room
link and lands connected in the room; a new account registers from it and
returns to that room (where it is not a player); an aborted room shows
"Game aborted — first move missed" after sign-in. The aborted test waits out
the real 30 s first-move window (about 35 s), because there is no test hook
for it.

### 5. Rematch errors disappearing (medium)

**Confirmed, and not just rematch.** Every state frame cleared the error,
and the server always sends a state frame right after an error frame, so
draw, resign and move errors vanished too, often too fast for a screen
reader to announce.

**Fix.** Action errors are separate from connection errors. They show in
the action row with `role="alert"` (remounted per attempt so a repeat is
announced again) and a Dismiss button that returns focus to the row. They
clear on Dismiss, on a retry or another action, or when the related state
changes (offer made, rematch started, game ended). Round 3 found the text
had turned muted grey in the sidebar; it is red again (6.8:1 to 11.6:1 in
every theme).

### 6. Intermittent profile contrast failure (medium)

**Root cause.** The own-profile step never waited for the rating chart,
which loads in a second request. `ContrastAudit.run` takes the screenshot
first and reads element positions afterwards; if the chart arrived in
between, the page grew by 285 px and text below it sat outside the
screenshot. Viewport, DPR, fonts, scrolling and animation were ruled out:
19 natural runs, including under CPU load, never failed, and the nearest
sample points stayed 19–174 px inside the edges every time.

**Reproduced on demand** by holding the chart request until just after the
first capture: the exact "Outside screenshot: text" error. With the chart
delayed 2 s instead, the old spec *passed* while auditing the loading
page, so it could also sample the wrong pixels silently.

**Fix (no sleeps, retries or weaker thresholds).** The spec waits for the
chart summary text, as the other-player step already did. `contrast.ts`
records the page size and every audited box before the screenshot and again
after measuring, and fails with "Layout changed between capture and
measurement …" if anything moved. Reliability: both contrast specs 10/10;
the full suite then passed 14/14 five times in total (see Verification).

### 7. Chessboard accessibility and contrast (medium)

**Measured in Chromium from rendered pixels** (each indicator against the
same pixels without it). The reviewer's numbers were exact (Classic
dark-square coordinates 3.92, Classic selection 1.66 / 2.04, Nitro
selection on light 1.38), and many more failed: Classic coordinates on a
last-move square 2.86, last-move tint 1.04–1.57 in every theme, move dots
1.88–2.80, capture rings 2.03–2.41, check 1.41–2.08 (Nitro 1.59). Review
added: a selected king in check showed no selection at all (1.00), Gilded
focus on a selected square 1.06, focus on a checked square 2.32–2.62, and
in forced-colours mode selection, check and dots disappeared.

**Fix, keeping each theme's colours:**
- a per-theme `--board-ink` (Classic `#081008`, Gilded `#241a05`, Nitro
  `#0b0720`);
- selection and check keep their theme colour as a 3 px edge with a 2 px
  ink band inside; selected + check shows both rings;
- the 2 px last-move outline now shows on every board (it was only on
  computer games and replays);
- dots and rings in ink at partial opacity; Nitro's pulse keeps its scale
  but no longer fades;
- Classic dark-square coordinates are dark instead of cream (cream can't
  reach 4.5:1 on that green; even white is 4.20);
- on a selected or checked square the focus ring sits inside the ring;
- a small `forced-colors` block uses system colours.

**Result (lowest measured ratio):**

| Indicator | Target | Classic | Gilded | Nitro |
| --- | --- | --- | --- | --- |
| Coordinates | 4.5 | 4.60 | 5.45 | 5.12 |
| Last move | 3.0 | 3.26 | 5.13 | 3.35 |
| Selected / check / both | 3.0 | 4.60 | 5.45 | 3.85 |
| Dots and rings (incl. pulse peak) | 3.0 | 3.96 | 4.02 | 3.59 |
| Focus ring (incl. on rings) | 3.0 | 3.26 | 5.45 | 3.85 |

Forced colours: every indicator ≥ 8.73 against Chromium's emulated palette.
`e2e/board-contrast.spec.ts` checks all of this in every theme, light and
dark, desktop and phone, with combinations (selected+check, focus on
rings, dots on last-move squares, coordinates on ringed squares). With the
old CSS it fails in all three themes. The multiplayer, watch, computer and
replay boards share the same square CSS. Before/after screenshots:
`/mnt/project-files/phase13.1/screens/`.

### 8. E2E environment isolation (medium)

**Partial.** `env_file: .env` copied every dev setting into the e2e API, and
any SMOKE_* key in `.env` would have pointed the smokes elsewhere. Nothing
wrote those keys, so there was no live leak.

**Fix.** `compose.e2e.yaml` takes no env file and sets everything it needs,
including a clearly test-only `JWT_SECRET`; production refuses any secret
containing "e2e-only". The stack starts on a fresh clone with no `.env`, and
a scratch `.env` with `SMOKE_API_URL=https://example.com` had no effect. All
five smokes refuse non-loopback API, peer and origin URLs unless
`SMOKE_ALLOW_REMOTE=1`. Every e2e command in CI and the docs passes
`-p chess-e2e`, because a `COMPOSE_PROJECT_NAME` in `.env` or the shell (the
Mac guide exports one) would otherwise put the e2e stack in the dev project.
CI's e2e job no longer creates a `.env`. Dev database and volumes are never
touched (tmpfs database, no named volumes; a test enforces both).

### 9. Leaderboard pagination (low)

`me.page` is now `null` when the viewer's row is past page 1000, so there is
no link to a page that doesn't hold it; the rank text stays and a line says
only the top 25,000 places are listed. The page count also stops at 1000
("Page 1000 of 1001" before). The old test asserted the capped page 1000 for
rank 25,002; that assertion encoded the bug and now expects `null`. Boundary
tests: positions 25,000 (page 1000) and 25,001 (null).

### 10. Rematch communication (low)

The rematch buttons are described by "Rematches are unrated. You swap
colours and keep the 10+0 clock." (the game's own control), checked against
`rematch()` (`new_timed_game(black, white, time_control(game), rated=False)`).

### 11. Documentation (low)

README now says Phase 13 completed plus this review; CI wording is exact
(pushes to `main`, pull requests, manual runs, weekly schedule for
`perft-slow`); `APPEARANCE` takes saved-appearance JSON
(`{"theme":…,"pieces":…,"effects":…}`), which the old `APPEARANCE=gilded`
example would have crashed on; Node 22.12+ is listed; Phase 11/12/13 docs
got short "Later changes (Phase 13.1)" notes; SECURITY.md's advisory link
and rate-limit wording were corrected; DOCKER_MAC.md has the new expected
counts. A script test now fails if any e2e command in the docs, CI or the
Playwright config lacks `-p chess-e2e`.

### 12. New findings from the additional review

| Found by | Issue | Severity | Status |
| --- | --- | --- | --- |
| Frontend review | Non-RFC UUID in a chat or move id broke every state frame and looped reconnects | Medium | Fixed (`z.guid`) |
| Accessibility review | Selected king in check showed no selection (1.00:1) | Medium | Fixed |
| Accessibility review | Gilded focus ring invisible on a selected square (1.06:1) | Medium | Fixed |
| Backend review | Lock order and refused-charge rollback were untested | Medium (test gap) | Tests added |
| Browser re-check | In-room errors rendered muted grey (introduced by round 1) | Medium/low | Fixed |
| Explorer | 5th tab (code 1013) showed "Reconnecting…" forever with no reason | Low | Fixed |
| Browser review | Header Sign in / Create account lost the invite | Low | Fixed |
| Frontend review | Move error outlived the game | Low | Fixed |
| Frontend review | Uppercase room links never loaded | Low | Fixed (redirect) |
| Code review | Late ack of an older message could clear an unsent draft | Low | Fixed |
| Backend review | Opponent's spent budget gave a generic message | Low | Fixed |
| Backend review | Rematch frame beat a due flag | Low | Fixed |
| Security review | Production accepted the published e2e secret | Low | Fixed |
| Security review | `COMPOSE_PROJECT_NAME` could merge the e2e and dev projects | Low | Fixed (`-p chess-e2e`) |
| Accessibility review | No forced-colours support on the board | Low | Fixed |

Checked and found sound (no change): moves vs resign vs flag races (all
serialised on the row lock), ratings settle exactly once (also under
concurrent resigns and resign vs sweeper), token expiry mid-game (by design,
rechecked each loop; revoked sessions close with 4401), stale WS state
(`isNewer`), reconnection and offline/online cycles (no duplicate chat),
avatar validation and privacy (magic bytes, size and pixel caps, re-encode
to WebP without EXIF, no SVG), the spectator socket (gets no chat, so no
request ids), mobile layouts at 320, 375, 390×844 and 844×390 (no overflow).

## Verification

All runs in the cloud Linux container (4 vCPU, Docker 29.9.3, Chromium
1243). Not run on macOS.

| Check | Phase 13 baseline | Phase 13.1 |
| --- | --- | --- |
| Backend pytest | 834 passed, 9 skipped | 869 passed, 9 skipped |
| Backend coverage (gate 97.8%) | 98.85% | 98.86% |
| Deep perft `--runslow` | 415 passed | 415 passed |
| Vitest | 609 passed, 37 files | 669 passed, 37 files |
| Frontend coverage (98 / 95 / 96 / 97) | lines 99.8, branches 96.4 | statements 98.37, branches 96.4, functions 97.81, lines 99.79 |
| Ruff check | pass | pass |
| mypy strict | 57 files clean | 57 files clean |
| TypeScript, e2e typecheck, Vite build | pass | pass |
| Alembic check + migration round trip | pass | pass (head → −1 → head → base → head, check clean, 6 migration tests) |
| Environment helper tests (`scripts/`) | 4 OK | 9 OK |
| Playwright (real Chromium) | 8 tests, 8/8 twice | 14 tests in 9 files; 14/14 in 5 full runs (3 + 2 final) |
| Network smokes (wire, history, computer, matchmaking) | pass | pass (computer: live move 24.7 ms, hard reply 1.53 s) |
| Docker Compose builds (dev, test, e2e images) | pass | pass |

`ruff format --check` is not part of the gate or CI. It reports 3 files
that were already unformatted before 13.1 (`app/db/models.py`,
`app/services/games.py`, `tests/integration/test_auth.py`); the one new
file it flagged was formatted.

### Performance (100 ms opponent-delivery check)

Measured back to back on a quiet machine, same container, e2e stack, n=30
moves per run:

| | Phase 13 (`ebd965f`) | Phase 13.1 |
| --- | --- | --- |
| Delivery mean, 5 runs | 30.1 – 32.9 ms | 23.7 – 32.1 ms |
| Delivery max, 5 runs | 41.3 – 49.6 ms | 31.3 – 43.6 ms |
| Computer live move / hard reply | 39.9 ms / 2.03 s | 51.8 ms / 1.97 s |

No regression: the changes add one row lock per rematch and nothing to the
move path. The differences are within run-to-run noise. Final-gate
delivery runs: means 27.9–30.9 ms, max 35.8–45.2 ms (3 runs).

## Remaining known limitations

- The aborted-invite browser test waits out the real 30 s first-move
  window (about 35 s); there is no test hook to shorten it.
- The board-contrast spec measures the practice board and relies on the
  other boards sharing its CSS; it doesn't open real watch or replay pages.
  The small replay board's check and focus-on-selected are not sampled.
- Forced colours was checked with Chromium's emulation only, not a real
  Windows High Contrast session.
- Some small links (profile rank "#2" 21×18 px, nav icons 20×44) are under
  24 px; they pass WCAG 2.5.8 through the spacing exception.
- In landscape phones (844×390) the board is 240 px and the player's own
  clock is below the fold (existing Phase 13 clamp).
- "Create account" from a room link returns to the room, but invites name an
  existing user, so a brand-new account can only see the "not a player"
  state there.
- The 25,000-place line is written for the current 25 × 1000 cap; with ties a
  shown rank can be ≤ 25,000 while the row sits past the cap.
- `GamePage.tsx` is large and coordinates chat, errors and the socket with
  several refs; it works and is well tested, but a reducer or a couple of
  extracted hooks would make it easier to change.
- For Phase 14 (security): rate limits on the public avatar route and
  behind a proxy, year-long `immutable` caching of avatars after removal,
  password `maxLength=72` wording, piece-set licence files in the build,
  avatar delete/download limits.
- For Phase 15: the 500 kB JS chunk warning.

## Rating and readiness

**Independent rating: 8 / 10** for a student portfolio project (the fresh
round-2 code reviewer, who saw none of the earlier rounds, gave 7.5).

Up: careful, tested concurrency on the backend (row locks, charges inside the
transaction, deadlock and rollback tests through the real handler); a custom
engine with deep perft passing; accessibility measured from real pixels in
every theme; strong test depth with high coverage and 38 of 39 deliberate
mutants caught.

Down: the game room page is one large stateful component; docs repeat
counts and flags in many places, which drift; some tests pin exact copy and
pixel offsets, which costs upkeep; real macOS runs of this exact code are
still to do.

**Recommendation: ready to begin Phase 14** once Kevin has merged Phase 13
(PR 9) and this work, and run the Mac Docker steps once. No high or medium
findings remain open.

## Later corrections

- Dec 20 2026 plugin re-review (Ponytail, phase13 #8): finding 8 above says a
  test enforces both the tmpfs database and "no named volumes". At the time
  `scripts/test_e2e_compose.py` checked only for no top-level `volumes:` and no
  `${`; deleting the `tmpfs:` lines still passed. The test now also requires
  the tmpfs mount on `/var/lib/postgresql/data`. The text above is kept as
  written.
