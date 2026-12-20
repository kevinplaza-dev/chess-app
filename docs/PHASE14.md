# Phase 14 — security review and fixes

Phase 14 adds no new screens. It reviews the nine areas of the app an
attacker can reach (listed under "How the swarm worked") and fixes what
the review found. Per-address rate limits can now
see the real client behind a proxy. The rated queue stops two accounts
farming rating and pauses players who keep aborting. Production refuses
every test key published in this repository. CI now audits dependencies
and scans the history for secrets. The protections are listed in one place
in [`SECURITY.md`](../SECURITY.md).

## What changed

### Client addresses and proxies

- **`TRUSTED_PROXY_IPS`** (JSON list of IPs or CIDR networks, default `[]`).
  When the TCP peer is listed, uvicorn's own `ProxyHeadersMiddleware` takes
  the right-most `X-Forwarded-For` address that is not listed. Unset, the
  peer address is used and the header is ignored, as before. Entries are
  validated at startup; `*`, hostnames, host bits set and `/0` are refused.
  No new dependency. (P14-01)
- nginx now sends `X-Forwarded-For $proxy_add_x_forwarded_for`, so the
  chain from an outer proxy survives. Values a client puts on the left of
  the header are ignored, because the right-most untrusted hop is taken.
  (P14-02)
- An IPv6 client counts as its /64; an IPv4-mapped address counts as the
  IPv4 address. Every per-address bucket and the socket cap use the same
  `client_address()`. (P14-03)
- uvicorn runs with `--no-server-header`. (P14-25)

### Sign-in

- The password field lost `maxLength={72}`, which cut pasted passwords
  without a message. The 72-byte rule is unchanged; the form now reports an
  over-long password instead. On sign-in the message is "This password is
  too long or has an unsupported character." (P14-07)
- Login limits: 30 per minute per address (unchanged), 10 per 5 minutes per
  address and email (the old per-email numbers), and 100 per 15 minutes per
  email across addresses. Once `TRUSTED_PROXY_IPS` is set, one address can
  no longer lock an owner out; until then it still can (see Known limits in
  `SECURITY.md`). (P14-10)
- Production refuses any `JWT_SECRET` containing `e2e-only`, `test-only` or
  `never-use`, which covers every key in compose, CI and the tests.
  (P14-08)
- Signing in deletes that user's expired refresh rows. Before, every
  rotation added a row and nothing ever removed one. (P14-09)

### WebSockets

- A move sent after the flag fell gets an error frame with code `ended`
  tied to its `request_id`. Before, the move got no reply. (P14-18)
- At most 8 unauthenticated sockets per address (player and watch sockets
  together), so one address cannot fill the 128-socket budget with
  sockets that never authenticate. (P14-19)
- The flood limit (120 frames per minute: an error frame, then close 1008)
  is now pinned by a test.

### Matchmaking

- **Repeat pairs.** The queue does not pair two accounts that already have
  `REPEAT_PAIR_LIMIT` (3) rated games together in `REPEAT_PAIR_WINDOW_HOURS`
  (24), in either colour. Blocking the pair was chosen over pairing them
  unrated, which would clutter public profiles. (P14-11)
- **Abort cooldown.** Each side of a new timed game has 30 s for its first
  move (the first-move window); missing it aborts the game. Migration 0008
  adds `games.aborted_by`. It is set for rated games only: on a first-move
  timeout to the side to move, and on a resign before both first moves are
  made (a resign-abort) to the resigner only when
  it was their turn. After `ABORT_LIMIT` (3) of them in games created within
  `ABORT_WINDOW_MINUTES` (15), `POST
  /api/v1/matchmaking` answers 429 "You aborted too many rated games before
  the first move, so rated search is paused." with `Retry-After`.
  (P14-12, P14-13)

### Avatars and imports

- Avatar responses are `private` (`private, max-age=31536000, immutable`
  for the current `?v=` URL, `private, no-cache` otherwise). A shared cache
  must not store them, so none keeps serving a picture after its owner
  removes it. (P14-14)
- `DELETE /users/me/avatar` is limited to 30 per user per hour, in its own
  bucket. (P14-15)
- The avatar download has no rate limit. A per-address limit was added in
  round 1 and removed in round 2 (see "How the swarm worked"): without
  `TRUSTED_PROXY_IPS` it was one site-wide budget, and a few leaderboard
  pages would have made every avatar fail for everyone. (P14-16)
- PGN imports are capped at 50 stored per user per day (`pgn-day`). The
  charge sits inside the insert transaction, so a rejected PGN does not
  spend it. (P14-17)

### Headers and the built frontend

- nginx: `img-src` allows `blob:` (the avatar preview was blocked in the
  production image, P14-20). New `Strict-Transport-Security:
  max-age=31536000`, `Cross-Origin-Opener-Policy: same-origin` and
  `Permissions-Policy` (P14-23).
- The API sends `X-Frame-Options: DENY` on every response and
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` on
  `/api/v1/` unless the route sets its own. (P14-24)
- zod runs jitless (`frontend/src/zodConfig.ts`, imported first in
  `main.tsx`), so it never calls `Function` and never trips `script-src
  'self'`. (P14-21)
- Vite never inlines `.woff2` fonts, so `font-src 'self'` loads all six
  Manrope files and the CSP needs no `data:` for fonts. (P14-22)

### Supply chain

- Vite 7.3.7 to 7.3.8 (GHSA-p4f5-76q4-ffq7, dev server remote code
  execution). dnspython 2.9.2 and opentelemetry-api 1.45.2 in both locks
  (neither reachable from the app). (P14-04, P14-05)
- New `.github/workflows/security.yml`: pip-audit, npm audit and gitleaks
  on pushes to `main`, pull requests, manual runs and weekly.
- New `.github/dependabot.yml`: pip, npm, GitHub Actions and Docker,
  weekly. (P14-27)
- Every CI checkout sets `persist-credentials: false`. (P14-26)
- Piece-set licence and attribution files ship in the build at
  `/licenses/pieces-<set>.txt`. Appearance links each one in place of a
  pointer to a file only the repository had. (P14-06, P14-29)

### Small UI fixes

- A 429 hint reads "Try again in 15 minutes." instead of "900 seconds", and
  no longer repeats "Please try again later." (P14-28)
- After a failed join or cancel on the matchmaking page, focus moves to the
  error message. Background errors do not move focus. (P14-30)

## Findings

Severity is the reviewer's rating for this app; Info means no risk on its
own, recorded for completeness. Status is the state on this branch: Fixed,
Mitigated, Accepted or Open.

| ID | Area | Finding | Severity | Status | File |
| --- | --- | --- | --- | --- | --- |
| P14-01 | Proxy | Every per-address limit was one site-wide budget behind a proxy | Medium | Fixed (needs `TRUSTED_PROXY_IPS` at deploy) | `backend/app/main.py`, `backend/app/config.py` |
| P14-02 | Proxy | nginx replaced `X-Forwarded-For` with its peer, losing the chain | Medium | Fixed | `frontend/nginx.conf.template` |
| P14-03 | Proxy | IPv6 clients could rotate addresses inside a /64 to dodge limits | Medium | Fixed | `backend/app/api/dependencies.py` |
| P14-04 | Deps | Vite dev server remote code execution (GHSA-p4f5-76q4-ffq7); dev only | High | Fixed | `frontend/package-lock.json` |
| P14-05 | Deps | dnspython and opentelemetry-api advisories, not reachable | Low | Fixed | `backend/requirements*.lock` |
| P14-06 | Deps | Built site shipped piece art without its MIT and Apache licence text | Medium | Fixed | `frontend/public/licenses/` |
| P14-07 | Auth | Password field truncated pasted passwords at 72 characters | Medium | Fixed | `frontend/src/components/AuthForm.tsx` |
| P14-08 | Auth | Production accepted the published CI, compose and unit-test JWT keys | Medium | Fixed | `backend/app/config.py` |
| P14-09 | Auth | `refresh_sessions` grew without bound | Low | Fixed | `backend/app/services/auth.py` |
| P14-10 | Auth | Per-email login limit let anyone lock a known account out | Low | Mitigated (needs `TRUSTED_PROXY_IPS`; see Known limits in `SECURITY.md`) | `backend/app/api/auth.py` |
| P14-11 | Matchmaking | Two accounts could farm rating in the queue | Medium | Fixed | `backend/app/services/matchmaking.py` |
| P14-12 | Matchmaking | First-move aborts let a player dodge opponents at no cost | Medium | Fixed | `backend/app/services/games.py`, `clocks.py`, `backend/app/api/matchmaking.py` |
| P14-13 | Matchmaking | A resign-abort blamed a player whose opponent was stalling | Low | Fixed | `backend/app/services/games.py` |
| P14-14 | Avatars | `public, immutable` let shared caches serve a removed avatar for a year | Medium | Fixed | `backend/app/api/avatars.py` |
| P14-15 | Avatars | Avatar removal had no rate limit | Low | Fixed | `backend/app/api/avatars.py` |
| P14-16 | Avatars | Round 1's download limit would 429 every avatar site-wide | Medium | Fixed (limit removed) | `backend/app/api/avatars.py` |
| P14-17 | Imports | Unbounded PGN import storage per account (about 0.9 GB a day) | Medium | Fixed | `backend/app/api/history.py` |
| P14-18 | WebSocket | A move after the flag got no reply | Low | Fixed | `backend/app/services/games.py`, `backend/app/api/games.py` |
| P14-19 | WebSocket | One address could fill the socket budget with unauthenticated sockets | Low | Fixed | `backend/app/api/sockets.py`, `games.py`, `watch.py` |
| P14-20 | Headers | CSP blocked the avatar preview (`blob:`) | Medium | Fixed | `frontend/security-headers.conf` |
| P14-21 | Headers | zod's eval probe caused a CSP violation on every page | Low | Fixed | `frontend/src/zodConfig.ts` |
| P14-22 | Headers | An inlined `data:` font was blocked by `font-src 'self'` | Low | Fixed | `frontend/vite.config.ts` |
| P14-23 | Headers | No HSTS, COOP or Permissions-Policy | Low | Fixed | `frontend/security-headers.conf` |
| P14-24 | Headers | API responses had no framing or content policy | Low | Fixed | `backend/app/middleware.py` |
| P14-25 | Infra | uvicorn sent `server: uvicorn` | Low | Fixed | `backend/Dockerfile` |
| P14-26 | CI | Checkouts kept the GitHub token in `.git/config` | Low | Fixed | `.github/workflows/ci.yml`, `security.yml` |
| P14-27 | CI | No dependency audit or secret scan | Low | Fixed | `.github/workflows/security.yml`, `.github/dependabot.yml` |
| P14-28 | UI | 429 hint said "900 seconds" and repeated the advice | Low | Fixed | `frontend/src/api/client.ts` |
| P14-29 | UI | Appearance pointed to a notices file the site does not serve | Low | Fixed | `frontend/src/pages/AppearancePage.tsx` |
| P14-30 | UI | Focus was lost after a failed join or cancel | Low | Fixed | `frontend/src/pages/MatchmakingPage.tsx` |
| P14-31 | Authz | Private rooms need no consent from the named opponent | Low | Open (product decision) | `backend/app/api/games.py` |
| P14-32 | Authz | History reads have no rate limit | Low | Accepted (indexed, owner-only) | `backend/app/api/history.py` |
| P14-33 | Infra | Unhandled-exception 500s skip the API's security headers | Low | Open (nginx adds them); fixed in Phase 15 (`4d6ae6f`) | Starlette `ServerErrorMiddleware` |
| P14-34 | WebSocket | The ticket route returns the caller's access token, not a one-use ticket | Info | Accepted | `backend/app/api/games.py` |
| P14-35 | CI | Actions pinned to tags, not SHAs | Info | Open; fixed in Phase 15 (`ce12b0d`) | `.github/workflows/*.yml` |
| P14-36 | Deps | Runtime npm licence text is not in the build | Low | Open | `frontend/dist` |
| P14-37 | Deps | pip locks have no hashes | Info | Open; fixed in Phase 15 (`af24919`) | `backend/requirements*.lock` |
| P14-38 | Infra | `APP_ENV` defaults to `development` | Info | Open (Phase 16 deploy must set `APP_ENV=production`); mitigated in Phase 15: the production image sets it (`dcc3cd3`) | `backend/app/config.py` |
| P14-39 | Computer | One account could hold half of a process's 8 computer-search slots | Low | Fixed (2 per user) | `backend/app/services/computer.py` |
| P14-40 | Auth | All logins and sign-ups share 4 bcrypt slots per process; ~30 addresses can queue logins past the 10 s client timeout | Low | Accepted (design decision) | `backend/app/services/security.py` |
| P14-41 | Auth | Register answers 409 for a taken email or username, revealing that the account exists | Info | Accepted (product choice; register rate limit) | `backend/app/services/auth.py` |

P14-34 is accepted because the token grants nothing the caller does not
already hold, it is sent only in the first frame, and an open socket is
governed by the session family, which is rechecked at least every 5 s. A
real one-use ticket would need shared storage across API processes.

### Later changes

The table records the state when Phase 14 closed, with later fixes added
after a semicolon. Phase 15 ([`PHASE15.md`](PHASE15.md)) fixed P14-33,
P14-35 and P14-37 and set `APP_ENV=production` in the production image
(P14-38). It also added tests for the intended Render proxy chain, but
P14-01 and P14-10 still need `TRUSTED_PROXY_IPS` on a real deploy. The
500 kB chunk under "Left for later" was split in Phase 15; `public-read`
was not lowered, because production does not trust a proxy yet.

The backend count under Verification (916) was recorded before commit
`3a008c6` added `test_one_user_holds_at_most_two_pending_turns` (P14-39),
so the Phase 14 head (`f480344`) runs 917 tests.

## Checked and sound

- JWT: HS256 pinned, every claim required, strict `aud` and `iss`, access
  and refresh tokens not interchangeable, at most 4,096 characters.
- Refresh rotation locks the family root; reuse revokes the family and
  commits before the 401. Tabs share refresh through `navigator.locks`.
- No session fixation: sign-in and registration always start a new family.
- CSRF on every cookie route; cookie flags (`HttpOnly`, `SameSite=Lax`,
  `__Host-` and `Secure` in production) match on set and clear.
- Login enumeration: one generic message, bcrypt on a dummy hash for an
  unknown email.
- Usernames are ASCII `[a-z0-9_]{3,24}` with a DB check, so no confusables.
- IDOR: every game route goes through `locked_game()`; history replay and
  PGN answer 404 for both unknown and foreign games.
- Over-posting: every request model and WebSocket frame uses
  `extra="forbid"`; no route returns a user row; no public query selects
  `email`.
- SQL: every `text()` is a constant.
- Input work: PGN and FEN fuzzed (20,000 random FENs, deep nesting, 60,000
  NAGs) with only `ChessError` raised and nothing over 200 ms.
- Spectators: 32-byte watch key stored as SHA-256 and compared in constant
  time; `public_state` omits chat, legal moves and user IDs.
- WebSocket: Origin check, 5 s first-frame timeout, 8 KiB uvicorn frame
  cap, malformed frames handled, slots released synchronously.
- Avatars: every claim in the Avatar section of `SECURITY.md` re-verified,
  including an animated WebP that claims a 16384 x 16384 canvas (refused
  in under 1 ms).
- Frontend: no `dangerouslySetInnerHTML`, `innerHTML` or `eval` in app
  code; the sign-in return path follows only an anchored allowlist; tokens
  stay in memory; no source maps or third-party requests in `dist/`.
- nginx: every location sends all seven headers; `server_tokens off`; body
  limits mirror the API's.
- Containers run as non-root users; `.env` is in `.dockerignore`; compose
  binds ports to 127.0.0.1.
- gitleaks over the whole history: no leaks. No GPL or AGPL dependency.

## Settings added

All optional, documented in `.env.example`.

| Setting | Default | Range | Effect |
| --- | --- | --- | --- |
| `TRUSTED_PROXY_IPS` | `[]` | IPs or networks, no `/0` | Peers whose `X-Forwarded-For` is honoured |
| `REPEAT_PAIR_LIMIT` | 3 | 1 to 100 | Rated games between two accounts before the queue stops pairing them |
| `REPEAT_PAIR_WINDOW_HOURS` | 24 | 1 to 720 | Window for the repeat-pair count |
| `ABORT_LIMIT` | 3 | 1 to 100 | First-move aborts that pause rated search |
| `ABORT_WINDOW_MINUTES` | 15 | 1 to 1440 | Window for the abort count |

`TRUSTED_PROXY_IPS=` (an empty string) fails at startup, as
`CORS_ORIGINS` does; use `[]`.

## Migration 0008

`0008_aborted_by` adds `games.aborted_by` (`VARCHAR(1)`, nullable) and the
check constraint `ck_games_aborted_by_seat`: `aborted_by IS NULL OR
(aborted_by IN ('w', 'b') AND status = 'aborted')`. Existing rows stay
`NULL`, so past aborts never count toward a cooldown. Downgrade drops the
constraint and the column. Head is now `0008`.

## Tests added

Backend:

- `tests/test_trusted_proxy.py` (new): header ignored by default, untrusted
  peer cannot spoof, right-most untrusted hop, an exact /32 entry trusts
  only that host, IPv6 /64 bucketing, env parsing, bad entries refused.
  HTTP and WebSocket paths both covered.
- `tests/integration/test_queue_abuse.py` (new, 10 tests): repeat-pair limit
  in either colour and its window, private rooms unlimited, resign-abort
  and timeout blame, unrated aborts record nothing, cooldown until the
  window passes.
- `tests/integration/test_auth.py`: lockout from one address spares the
  owner, guessing across addresses is capped per email, sign-in prunes only
  that user's expired rows.
- `tests/integration/test_socket_edges.py`: unauthenticated socket cap per
  address, flood refusal then close, `ended` reply after the flag.
- `tests/integration/test_avatars.py`: removal limit, download has no limit,
  `private` caching.
- `tests/integration/test_history.py`: daily import limit, and the refused
  charge rolls back.
- `tests/test_register_limit_setting.py`: all three published secrets
  refused in production and accepted otherwise.
- `tests/test_request_limits.py`: API framing and content policy, a route's
  own policy kept, development `/docs` keeps its scripts.
- `tests/test_server_command.py` (new): the Dockerfile command parsed with
  uvicorn's own CLI has no server header and no proxy headers.

Frontend:

- `csp.unit.test.tsx` (new): starting the app never constructs `Function`.
- `viteConfig.unit.test.ts`: fonts are never inlined.
- `licences.test.ts` (new): each licensed piece set's shipped copy exists
  and matches its source.
- `api.unit.test.ts`: readable `Retry-After` waits, advice not repeated.
- `Auth.test.tsx`, `authComponents.unit.test.tsx`: an 80-character password
  is reported, not truncated; sign-in wording.
- `Appearance.test.tsx`: notice links; `MatchmakingPage.test.tsx`: focus
  after a failed join, not after a background error.

Each test for a fixed behaviour was seen failing before its fix. The flood
test and the private-room and unrated-abort guards pin behaviour that was
already right, so they passed from the start.

## How the swarm worked

Phase 14 ran as a set of Claude Code agents, each in its own git worktree
and branch, with notes written per agent. A lead agent merged the branches
and wrote the briefs.

1. **Round 1, nine area agents:** proxy, ws, matchmaking, avatars, auth,
   infra, deps, authz and frontend. Each read its area, wrote a failing
   test, made the smallest fix, and listed what it checked and did not
   change.
2. **Follow-ups:** one agent took the three Low items round 1 left open
   (login lockout, the server header, unauthenticated socket cap).
3. **Review round** over the merged branch:
   - an adversarial security review;
   - a correctness review;
   - a mutation test of the new code: 55 mutants, 48 killed, 7 survived.
     Five of the survivors led to stronger tests afterwards;
   - an Unslop and Impeccable pass over the changed UI and copy;
   - a Claude Code Setup scan for security automation.
4. **Round 2 fixes:** one backend agent (IPv6 /64, avatar download limit
   removed, resign-abort blame, checkout tokens, `.env.example`, the five
   stronger tests) and one frontend agent (429 wording, notice links,
   sign-in copy, focus).
5. **Docs:** this file, `SECURITY.md`, the plan and the README, checked
   against the code rather than the agent notes.
6. **Elephant Goldfish review** of the docs (see below).

## Plugin evidence

| Plugin | How it was used | Evidence |
| --- | --- | --- |
| Ponytail | Rules in every agent brief: smallest complete change, deletion beats addition, never cut validation or security. Examples: uvicorn's own proxy middleware instead of a new parser; the avatar download limit deleted rather than tuned; one marker check for all published secrets. | Commit sizes in `git log --grep 'Phase 14:'`; agent notes (not in the repo) |
| Superpowers | Test-first debugging: every fix started with a test that was run and seen failing, then the root cause was fixed once in shared code (for example one `client_address()` for every bucket). | "seen failing first" lines in the agent notes; the five strengthened tests in round 2 |
| Unslop | Copy pass on the changed UI text (429 wording, abort message, sign-in error, notice links) and on these docs. | `frontend/src/api/client.ts`, `backend/app/api/matchmaking.py`, `AuthForm.tsx`; screenshots of the 429 states in `/mnt/project-files/phase14/screens/` (outside the repo) |
| Impeccable | Harden lens on the changed UI: error states, focus after failure, readable waits. Found the matchmaking focus loss. | `MatchmakingPage.tsx` and its test |
| Elephant Goldfish | Review of the Phase 14 docs. | See "EGM review" below |
| Claude Code Setup | Read-only scan for cheap security automation. Top three picks: a PreToolUse guard that keeps `.env` and the lock files out of edits and blocks `git add -f` and `--no-verify`; a PreToolUse hook that runs the CI gitleaks image on the staged diff before a commit; a repo-specific read-only `security-reviewer` subagent. None was added: `.claude/` is kept out of the public repo, as `AGENTS.md` and `.impeccable/` already are. | Report in `/mnt/project-files/phase14/claude-code-setup.md` (outside the repo) |
| Figma | A FigJam threat-model diagram of the trust boundaries in `SECURITY.md`. | [FigJam board](https://www.figma.com/board/c9JCv6vfb3mvXNdWQMBIYl) |

### EGM review

Five Elephant Goldfish lenses (zoom out, comprehension, design critic,
structural, style) reviewed `SECURITY.md` and this file, each in a fresh
context. An earlier pass ran the same lenses in one context and its edits
were already in. The reports and the synthesis are in
`/mnt/project-files/phase14/egm/`, outside the repo.

42 points raised, 29 kept, 13 dropped. Every kept point was checked against
the code. Dropped points were new design work (refusing to start without
`APP_ENV`, key rotation, logging, renaming the ticket route, one pinning
policy) or cosmetic. Main edits:

- The login lockout claim, and every per-address limit, now say they hold
  only once `TRUSTED_PROXY_IPS` is set. P14-10 is Mitigated, not Fixed.
- `APP_ENV` defaults to `development`, so production checks run only when
  it is set; stated in Production config checks and Known limits.
- Socket caps are per API process. The CSRF token, the ticket route and the
  first-move window are explained.
- Limit numbers live in the rate-limit table only; prose refers to it.
- Every fix and Left-for-later item cites its P14 ID.

## Verification

Run on Linux in Docker (4 vCPU cloud container) on the final code, before the doc-only commits. CI is the gate for merging.

| Check | Result |
| --- | --- |
| Backend pytest (`alembic upgrade head && alembic check && pytest -q`) | 916 passed, 9 skipped (deep perft, `--runslow`) |
| Frontend (`tsc --noEmit`, `vite build`, Vitest) | 40 files, 689 tests passed |
| Vitest coverage (`npm run test:coverage`) | 98.39 / 96.43 / 97.82 / 99.79, thresholds met |
| `ruff check`, `mypy` | clean (57 source files) |
| Script tests (`unittest discover -s scripts`) | 9 passed |
| Migration round trip (test DB and seeded dev DB, 0008 down and up) | passed |
| Playwright on the e2e stack | 14 passed |
| Network smokes (wire, history, computer, matchmaking) | passed |
| `delivery_smoke.py` (100 ms limit) | n=30, mean 25.6 ms, max 31.5 ms |
| `npm audit`, `pip-audit` (both locks), gitleaks (full history) | 0 findings |

Not run here: the new `security.yml` workflow on GitHub (first run is on this PR), macOS, and a real Render deploy.

## Left for later

Phase 15 (performance):

- Lower `public-read` (600 per minute) once production trusts the proxy
  (P14-01).
- The 500 kB JavaScript chunk.

Phase 16 (docs and deployment):

- Confirm Render's proxy hop layout on a real deploy, then set
  `TRUSTED_PROXY_IPS` (P14-01, P14-10). nginx's private address may change
  per deploy.
- The deploy guide must set `APP_ENV=production` (P14-38).

Not scheduled:

- Private room consent (P14-31) is a product decision.
- Pin GitHub Actions by SHA (P14-35), hash the pip locks (P14-37), ship
  runtime npm licence text (P14-36).
- Security headers on unhandled 500s when the API is reached directly
  (P14-33).
- A password-change endpoint, if added, must revoke the session family (not
  a finding; see Known limits in `SECURITY.md`).
