# Online multiplayer chess: complete project plan

## Goal and stack

Build a complete, production-quality multiplayer chess application. This is
the target for the finished project, not a claim that the current snapshot is
ready for production deployment.

- Frontend: React, TypeScript in strict mode, Vite, hand-written CSS (no Tailwind).
- Backend: Python FastAPI with WebSockets.
- Database: PostgreSQL, SQLAlchemy 2.0, Alembic migrations.
- Authentication: JWT access and refresh tokens, bcrypt password hashing.
- Chess: our own Python board representation and move generator; no python-chess.
- Tests: pytest, Vitest, and React Testing Library.
- Deployment: Docker and Docker Compose, deployable to Render.

## Required features

1. User accounts: registration, login, logout, profile page, avatar.
2. Full chess rules: castling, en passant, promotion, check, checkmate,
   stalemate, threefold repetition, 50-move rule, insufficient material.
3. Real-time multiplayer over WebSockets with reconnect handling.
4. Matchmaking queue pairing players by ELO rating.
5. Bullet, blitz, and rapid time controls with server-authoritative clocks.
6. ELO rating updates after every rated game.
7. Game history and complete move replay with forward/back controls.
8. PGN export and import.
9. Spectator mode for live games.
10. In-game chat with basic profanity filtering.
11. Computer opponent: minimax with alpha-beta pruning and three difficulties.
12. Paginated leaderboard.
13. Draw offers, resignation, and rematch requests.

## Phase sequence

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Project structure, Docker Compose, database models, Alembic setup | Done (no separate record) |
| 2 | Authentication backend and frontend login/register pages | Done — [PHASE2.md](PHASE2.md) |
| 3 | Chess engine: board representation, move generation, all rules | Done — [PHASE3.md](PHASE3.md) |
| 4 | Full engine pytest suite, including perft tests | Done — [PHASE4.md](PHASE4.md) |
| 5 | Chessboard UI, drag-and-drop, legal move highlights | Done — [PHASE5.md](PHASE5.md) |
| 6 | WebSocket game server, state synchronization, reconnect | Done — [PHASE6.md](PHASE6.md) |
| 7 | Time controls and server-side clocks | Done — [PHASE7.md](PHASE7.md) |
| 8 | Matchmaking queue and ELO system | Done — [PHASE8.md](PHASE8.md) |
| 9 | Game history, replay viewer, PGN import/export | Done — [PHASE9.md](PHASE9.md) |
| 10 | Minimax AI with alpha-beta pruning | Done — [PHASE10.md](PHASE10.md) |
| 11 | Spectators, chat, draw/resign/rematch | Done — [PHASE11.md](PHASE11.md) |
| — | Themes, piece sets and animated effects (after Phase 11) | Done — [THEMES.md](THEMES.md) |
| 12 | Leaderboard and profile pages | Done — [PHASE12.md](PHASE12.md) |
| 13 | Frontend tests, backend integration tests, Playwright in CI, every-phase review | Done — [PHASE13.md](PHASE13.md) |
| 13.1 | Stabilization review of Phase 13 and fixes | Done — [PHASE13_1_REVIEW.md](PHASE13_1_REVIEW.md) |
| 14 | Security review and fixes | Pending |
| 15 | Performance review and refactoring | Pending |
| 16 | README, Mermaid architecture diagram, setup and Render deployment guides | Pending |

Earlier phases may include necessary focused tests; Phase 4 adds the
comprehensive engine/perft suite, and Phase 13 adds broader frontend and
integration coverage. Work still open for Phases 14–16 is gathered in
[Open backlog for Phases 14–16](#open-backlog-for-phases-1416).

## Original Phase 3 implementation brief (completed)

Implement an independent Python chess engine that can later support the
WebSocket server, replay, PGN, and AI. Document the selected board representation,
pseudo-legal versus legal moves, and king-safety filtering. Cover every required
rule, including edge cases involving castling and en passant. Keep the engine
independent of FastAPI and SQLAlchemy so it can be tested and searched directly.

Do not silently redefine draw rules. Document which outcomes are automatic and
which require a player claim, and how the API exposes that distinction.
Use appropriate correctness checks during implementation; the comprehensive
pytest/perft suite remains Phase 4.

## Accepted requirements from the independent Phase 4 review

These were requirements for the named phases; each item now carries its
status. The auth timezone fix was delivered before Phase 5. See
[AUTH_TIMEZONE_FIX.md](AUTH_TIMEZONE_FIX.md) for its regression tests and
verification.

### Phase 6 prerequisites and draw policy

- Keep the Phase 5 practice endpoint's shared PostgreSQL rate limit. Add
  WebSocket connection/message limits, explicit trusted-proxy configuration
  and ingress-wide limits before any public deployment.
  **Status:** WebSocket open and message limits done in Phase 6
  ([PHASE6.md](PHASE6.md), "Resource controls and deployment boundaries").
  Trusted-proxy configuration and ingress-wide limits are **open, moved to
  Phase 14** (see [SECURITY.md](../SECURITY.md#known-limits)). There is no
  public deployment yet; deployment is Phase 16.
- Add SAN generation and parsing in the custom engine, with engine_tests cases.
  Cover legal-move disambiguation (Nbd2, R1e2, and file plus rank when required),
  captures, pawn capture files, promotions, O-O/O-O-O, and check/mate suffixes.
  Reject illegal or ambiguous input. Generate SAN from the pre-move position.
  The moves.san column is required and nonempty, and Phase 9 PGN import needs parsing.
  **Status:** done in Phase 6 ([PHASE6.md](PHASE6.md), "SAN and endings");
  PGN import done in Phase 9 ([PHASE9.md](PHASE9.md)).
- Introduce an explicit server mapping from engine outcome reasons to database
  termination values. Map threefold_repetition and fivefold_repetition to
  repetition, fifty_moves to fifty_move, and seventy_five_moves to seventy_five_move.
  Preserve the existing matching reasons. Test that every engine outcome can
  actually be stored in PostgreSQL with the corresponding result and ended_at.
  **Status:** done in Phase 6 (table in [PHASE6.md](PHASE6.md), "SAN and
  endings"; `TERMINATIONS` in `backend/app/services/games.py`).
- The project owner chose automatic threefold and 50-move draws for online play.
  After accepting a move, the server checks claimable_draws() on the resulting
  position and calls claim_draw when nonempty. Persist the resulting outcome
  atomically with the move. Keep the engine's claim API. Do not claim based on
  hypothetical intended moves before they are played. Existing automatic
  terminal outcomes, including checkmate, retain precedence.
  **Status:** done in Phase 6 ([PHASE6.md](PHASE6.md), "SAN and endings").

### Phase 7 timeout adjudication

Determine whether the player with time remaining can ever checkmate by any
legal sequence. The current insufficient_material() checks both players
together and cannot answer that one-sided question. Add tests for asymmetric
material before implementing timeout wins and draws.
**Status:** done in Phase 7 ([PHASE7.md](PHASE7.md), "Timeout draw policy
and limits"; `has_mating_material` in `backend/app/services/clocks.py`).

### Phase 10 AI execution and profiling

Run AI search in a separate process, such as ProcessPoolExecutor, to keep
FastAPI and WebSocket handling responsive. Bound pending work and handle stale
results when the game changes. The independent reviewer measured roughly 85k
perft leaves/sec and about 40% of runtime in Position.__post_init__. Reprofile
on the target environment and consider a private trusted constructor for
internal _apply transitions while preserving external input validation.
**Status:** done in Phase 10 ([PHASE10.md](PHASE10.md), "API and worker
lifecycle" and "Checks actually executed"): two spawn worker processes, eight
pending searches per API process, late results discarded, and private
transitions that cut a depth-4 perft from 2.469 s to 2.016 s. Reprofiling on
the deployment target is still open (see Phase 15 below).

## Follow-ups from the independent Phase 8 review

- **Phase 11** added resignation and a disconnect-forfeit timer for rated
  games (60 s by default, see [PHASE11.md](PHASE11.md)). A player who
  reconnects before the deadline can continue the game. **Status:** done.
- Limit repeat pairings between the same two accounts and add a cooldown for
  repeated first-move aborts. **Status:** open; timing is an open decision
  below.

## Open backlog for Phases 14–16

One list of work that other documents and the code assign to a later phase.
This is a list of known items, not a design; each phase still starts with its
own review.

### Phase 14 (security)

- Trusted-proxy configuration (`--forwarded-allow-ips`) and a per-client limit
  again, plus ingress-wide limits. Today uvicorn runs with `--no-proxy-headers`
  and nginx sets `X-Forwarded-For` to `$remote_addr`, so behind a proxy every
  IP-based limit is one site-wide budget. Sources:
  [SECURITY.md](../SECURITY.md#known-limits), [PHASE12.md](PHASE12.md)
  ("Rate limits"), `TODO(Phase 14)` in `backend/app/api/leaderboard.py`,
  Phase 6 item above.
- Rate limits for the avatar download and `DELETE /users/me/avatar`. Sources:
  [SECURITY.md](../SECURITY.md#known-limits), [PHASE12.md](PHASE12.md),
  [PHASE13.md](PHASE13.md), [PHASE13_1_REVIEW.md](PHASE13_1_REVIEW.md#remaining-known-limitations).
- Year-long `immutable` caching of an avatar after it is removed. Source:
  [PHASE13_1_REVIEW.md](PHASE13_1_REVIEW.md#remaining-known-limitations).
- An oversized avatar body gets the generic "Request body is too large", not
  the 2 MB message. Sources: [PHASE13.md](PHASE13.md),
  [PHASE12.md](PHASE12.md) ("Where the code differs from the plan").
- nginx matches the avatar path on the normalised URI while the API gets the
  raw one; add `limit_except GET` and forward the normalised path. Source:
  [PHASE12.md](PHASE12.md) ("Where the code differs from the plan").
- Password field `maxLength=72` versus PHASE2's "never silently truncated"
  wording. Sources: [PHASE13.md](PHASE13.md),
  [PHASE13_1_REVIEW.md](PHASE13_1_REVIEW.md#remaining-known-limitations).
- Piece-set licence files are not copied into the build. Sources:
  [PHASE13.md](PHASE13.md),
  [PHASE13_1_REVIEW.md](PHASE13_1_REVIEW.md#remaining-known-limitations).
- Repeat-pairing limit and first-move-abort cooldown. Sources: Phase 8
  follow-ups above, [PHASE8.md](PHASE8.md).

### Phase 15 (performance and refactoring)

- The 500 kB JS chunk warning. Sources: [PHASE13.md](PHASE13.md),
  [PHASE13_1_REVIEW.md](PHASE13_1_REVIEW.md#remaining-known-limitations).
- Reprofile on the deployment target. Source: Phase 10 item above.

### Phase 16 (docs and deployment)

- Render networking, TLS, trusted proxy addresses, production secrets and
  origins, and the deployment itself. Sources: [PHASE2.md](PHASE2.md),
  [PHASE6.md](PHASE6.md) ("Resource controls and deployment boundaries").
- Outcome music: keep commercial songs out of any public build unless they
  are licensed. Source:
  [OUTCOME_MUSIC.md](OUTCOME_MUSIC.md).
- README, Mermaid architecture diagram, setup and Render guides (phase table).

### No phase assigned yet

- `GamePage.tsx` is large; a reducer or extracted hooks would make it easier
  to change. Source:
  [PHASE13_1_REVIEW.md](PHASE13_1_REVIEW.md#remaining-known-limitations).
- Focus after "Cancel search" (small accessibility item). Source:
  [PHASE13.md](PHASE13.md).
- The other test and layout limits listed in
  [PHASE13_1_REVIEW.md](PHASE13_1_REVIEW.md#remaining-known-limitations).

## Open decisions for Kevin

- **Render topology.** One site (nginx in front of the API, same origin) or
  two services. The refresh cookie is `__Host-chess_refresh` with
  `SameSite=Lax` (`backend/app/config.py`, `backend/app/api/dependencies.py`),
  so two services on separate `onrender.com` hostnames would likely be
  cross-site and break refresh; check against Render's docs. The choice also
  sets the proxy hop count the Phase 14 trusted-proxy fix needs.
- **Staging stack.** Stand up a private Render staging stack at the start of
  Phase 14, so the proxy and performance checks run on the real topology, or
  keep all deployment in Phase 16. Staging costs money and needs its own
  secrets.
- **Quality bar.** The goal says "production-quality"; SECURITY.md says
  "a portfolio project, not a production service". Which bar the deployed
  instance must meet decides whether monitoring, backups and similar work are
  goals or non-goals.
- **Phase briefs.** Whether each of Phases 14–16 gets a short brief with
  exit criteria (and, for Phase 14, a threat model) before it starts.
- **Phase 15 targets.** Which budgets define "done" (for example the existing
  100 ms opponent-delivery check, the Hard reply time, a bundle size).
- **Hard depth.** Hard is set to 5 plies, 1.5 s and 50,000 positions
  (`_LIMITS` in `backend/app/chess/search.py`; [PHASE10.md](PHASE10.md)).
  The position budget is shared across depths, so from the starting position
  Hard finishes depth 4 only. PHASE10.md now says so; changing the budget is a
  behaviour change for Phase 15.
- **Repeat-pairing limit and abort cooldown.** Build them in Phase 14, or only
  after public launch if abuse is seen.
