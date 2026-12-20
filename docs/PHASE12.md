# Phase 12 — leaderboard, public profiles and avatars

Choose **Leaderboard** in the top bar to see every player ranked by speed.
Select a name to open their public profile: ratings for bullet, blitz and
rapid, a rating history chart and their last ten rated games. Your own
profile has an **Avatar** section where you can upload or remove a
picture. Avatars appear in the top bar, on the home page, on the leaderboard,
on profiles and beside the names in games, watch pages and replays.

## What was built

- **Leaderboard** at `/leaderboard?speed=blitz&page=1`. Tabs switch between
  bullet, blitz and rapid. A player appears once they have finished at least
  one rated game in that speed and their account is active. Fewer than five
  games marks the rating provisional, shown as `1290?` with the word
  "provisional" for screen readers. Ties share a rank (1, 2, 2, 4). A
  signed-in player sees **Your rank** with a **Show my row** link to the page
  that holds their row, which is marked **You**. 25 rows per page, up to
  page 1000 (the API serves no page past 1000, so `has_more` is false there,
  the page count stops at 1000, and a viewer whose row is past page 1000
  sees their rank without the **Show my row** link; `me.page` is `null`).
- **Public profiles** at `/players/{username}`. The header shows the avatar,
  the username and "Member since Month YYYY". Each speed lists rating, peak,
  rank, wins, losses, draws and win rate. The rank links to
  `/leaderboard?speed=X` (the first page of that speed). It names no page,
  because with tied ratings the rank alone does not say which page holds the
  row; signed-in players reach their own row with **Show my row**.
  The rating chart is an inline SVG line with a speed selector, a summary
  sentence ("Blitz rating went from X to Y over N games") and a data table behind
  **Show rating data**. Recent games list only rated, finished games. A
  **Replay** link appears only when the viewer played in that game. A name
  with capitals redirects to the lowercase URL; an unknown name shows
  **Player not found** with a link to the leaderboard.
- **Avatars.** The server accepts PNG, JPEG, WebP and GIF up to 2 MiB and
  2048 x 2048 pixels, detected by their first bytes. It re-encodes every
  upload to a 256 x 256 WebP with no metadata and stores only that, in
  PostgreSQL. Without an
  avatar, a player gets their first letter on the theme accent colour.
- **Navigation.** A **Leaderboard** link (trophy icon) is visible to
  everyone. When signed in, `@username` in the top bar becomes a link to your
  profile with your avatar beside it. The home page shows a larger avatar and
  a **View public profile** link. After a game ends, the opponent's name on
  the game page links to their profile (not for computer games).
- **Sign-in return paths.** After signing in from a redirect, the app may now
  return to `/leaderboard` (with its query) or `/players/{name}`, as well as
  `/watch/{id}`. Phase 13.1 added game rooms (`/games/{id}`, lowercase UUID
  only) and made registering and the top-bar Sign in / Create account links
  use the same list (`returnPaths` in `frontend/src/components/AuthForm.tsx`).
- **Migration 0007 (`0007_profiles`).** New table `user_avatars` and index
  `ix_rating_changes_user_speed_created`. The `users.avatar_key` column
  already existed and is now filled in.

## Public contracts

All paths are under `/api/v1`. Errors are JSON `{"detail": "..."}` with a
string, except 422 validation errors, whose `detail` is a list of
`{"loc","msg","type"}` objects (input values are never echoed).

### Optional sign-in on public reads

The leaderboard and profile reads accept a bearer token but never require
one. A missing, malformed, expired or revoked token is treated as anonymous,
never as 401. The token only fills in `me`, `is_me` and `viewer_can_replay`.
The rating-history read does not look at the token at all.

### Consistent reads

The leaderboard and profile reads run in one `REPEATABLE READ` transaction,
so every count, rank and row in one response comes from the same snapshot.
The transaction is read-only, so it never fails with a serialization error;
it only stops a game that finishes mid-request from making `total`, the ranks
and the rows disagree.

### `GET /leaderboard?speed=blitz&page=1`

`speed` is `bullet`, `blitz` (default) or `rapid`. `page` is 1 to 1000
(default 1). Anything else is 422.

```json
{"speed": "blitz", "page": 1, "page_size": 25, "total": 57, "has_more": true,
 "items": [{"rank": 1, "username": "ada", "avatar_key": "0123abcd0123abcd",
            "rating": 1650, "games": 12, "wins": 8, "losses": 3, "draws": 1,
            "provisional": false}],
 "me": {"rank": 14, "page": 1, "rating": 1290, "games": 3, "provisional": true}}
```

| Field | Meaning |
| --- | --- |
| `rank` | Standard competition rank: 1 + the number of qualifying players in that speed with a higher rating. |
| order | `rating DESC, user_id ASC`. Tied players keep a stable order across pages. |
| `total` | Qualifying players in that speed. |
| `has_more` | The server reads 26 rows; a 26th row means another page exists. Always `false` on page 1000, the last page the API accepts. |
| `provisional` | `games < 5`. |
| `me` | `null` when anonymous or when the viewer does not qualify in that speed. `me.page` is the page that holds the viewer's row, by position, not by rank; `null` when that page is past 1000. |

A page past the end returns `items: []` with the real `total`.

**How it is computed.** The page walks the existing index
`ix_user_ratings_leaderboard (speed, rating DESC, user_id)` in order with
`OFFSET`/`LIMIT 26`. The first row's rank is one count query ("qualifying
players rated higher"); each later row either shares the previous row's rank
(same rating) or takes its position as its rank. `total` and the viewer's
rank and position are range counts over the same index. No window function
runs over the whole table. With 60,000 seeded users in the cloud Linux
container, an anonymous page went from 82 ms to 32 ms and a signed-in page
(with `me`) from 156 ms to 55 ms compared with the first window-function
version.

### `GET /users/{username}`

The name must match `^[A-Za-z0-9_]{3,24}$` and is lowercased for the lookup.
A malformed, unknown or inactive name is 404 `"Player not found"`.

```json
{"username": "ada", "avatar_key": null, "created_at": "2026-12-01T10:00:00Z",
 "is_me": false,
 "ratings": [{"speed": "bullet", "rating": 1200, "games": 0, "wins": 0,
              "losses": 0, "draws": 0, "peak": 1200, "rank": null,
              "provisional": true}],
 "recent_games": [{"id": "uuid", "speed": "blitz", "time_control": "3+2",
                   "color": "white", "opponent": "grace",
                   "opponent_avatar_key": null, "opponent_active": true,
                   "result": "1-0",
                   "outcome": "win", "termination": "checkmate",
                   "rating_before": 1200, "rating_after": 1216,
                   "ended_at": "2026-12-16T18:30:00Z",
                   "viewer_can_replay": false}]}
```

- `ratings` always has three entries in the order bullet, blitz, rapid. A
  speed with no ratings row reports 1200 and zero games.
- `peak` is the larger of the current rating and the highest `rating_after`
  in that speed. `rank` is `null` with zero games.
- `recent_games` holds up to 10 rated, finished games, newest `ended_at`
  first (ties by game ID). Rated games only come from matchmaking. Friend
  rooms, computer games and imported games are never listed.
- `outcome` is `win`, `loss` or `draw` from this player's side.
- `opponent_active` is `false` when the opponent's account has since been
  deactivated. Their profile then answers 404, so a client should show the
  name as plain text instead of a profile link.
- `time_control` is a `"3+2"` style string, or `null` for legacy untimed
  games (rated games are always timed, so in practice it is a string).
- `viewer_can_replay` is true only when the signed-in viewer is one of the
  two players. There is no public replay endpoint; the link goes to the
  existing private `/history/online/{id}`.
- No email address is selected anywhere in these queries.

### `GET /users/{username}/rating-history?speed=blitz`

Same name rules and 404. Returns the latest 200 rating changes for that speed,
oldest first. An empty `points` list means no rated games yet.

```json
{"speed": "blitz",
 "points": [{"at": "2026-12-16T18:30:00Z", "rating": 1216, "game_id": "uuid"}]}
```

### `GET /users/{username}/avatar?v={avatar_key}`

Public, no sign-in. Rate limited per client IP (`avatar-read`, Phase 14). The name is matched exactly as stored
(lowercase). 404 `"Avatar not found"` for an unknown or inactive user, or a
user with no avatar. The 404 and the 304 are answered from
`users.avatar_key` alone; the picture's bytes are read from `user_avatars`
only when a 200 is sent. A 200's `ETag` is computed from the bytes actually
sent, so an upload racing the request can never be cached under the wrong
key.

| Header | Value |
| --- | --- |
| `Content-Type` | `image/webp` |
| `Cache-Control` | `private, max-age=31536000, immutable` when `v` equals the current key; otherwise `private, no-cache`. `private` keeps CDNs and shared proxies from storing a copy that would outlive a removal (Phase 14). |
| `ETag` | `"<avatar_key>"`. `If-None-Match` with that tag (or `*`) returns 304. |
| `X-Content-Type-Options` | `nosniff` |
| `Content-Security-Policy` | `default-src 'none'; sandbox` |
| `Content-Disposition` | `inline; filename="avatar.webp"` |

`avatar_key` is the first 16 hex characters of the SHA-256 of the stored
WebP. A new picture gets a new key, so the `?v=` URL changes and browsers
fetch it fresh.

### `POST /users/me/avatar`

Bearer token required. Multipart form with one field, `file`. Returns 200 with
the same user object as `GET /auth/me`, including the new `avatar_key`.

Order of checks: the middleware caps the body size and read time, then the
route authenticates (401 without a valid token) and charges the rate limit
(429), and only then parses the multipart body itself with
`request.form(max_files=1, max_fields=1, max_part_size=1024)`. An anonymous
or rate-limited request is refused before any multipart parsing or temporary
file is written.

| Status | `detail` | When |
| --- | --- | --- |
| 400 | `Choose an image to upload.` | No `file` part (or `file` is a plain text field). |
| 400 | Starlette's message | More than one file part, more than one plain field, or a plain field over 1 KiB. |
| 400 | `That image could not be read.` | Empty, corrupt or truncated image, or a JPEG with more than 32 scans. |
| 400 | `That image is too large in pixels (max 2048 x 2048).` | Either side over 2048, or Pillow's decompression-bomb check. |
| 400 | `That image is too small (min 32 x 32).` | Either side under 32. |
| 413 | `Avatar images must be 2 MB or smaller.` | The file part is over `AVATAR_MAX_BYTES`. |
| 413 | `Request body is too large` | The whole body is over `AVATAR_MAX_BYTES + 64 KiB` (middleware), or over 3 MiB at nginx. |
| 408 | `Request body timed out` | The body took longer than 30 s to arrive. |
| 415 | `Use a PNG, JPEG, WebP or GIF image.` | The first bytes are not PNG, JPEG, GIF87a/GIF89a or RIFF....WEBP. SVG, HTML, PDF, BMP, TIFF and everything else land here. |
| 429 | `Too many attempts. Please try again later.` | More than 10 uploads per user per hour (`avatar-user`), with `Retry-After`. |

The rate limit is charged before the body is parsed, so rejected uploads
count too. Decoding runs in a worker thread, one at a time per API process
(`CapacityLimiter(1)`). The client's `Content-Type` and filename are ignored.
Saving locks the user's row (`SELECT ... FOR UPDATE`), so two uploads, or an
upload and a delete, from the same account run one after the other and
`avatar_key` always names the stored bytes.

### `DELETE /users/me/avatar`

Bearer token required. Removes the stored picture and sets `avatar_key` to
`null`, under the same row lock as an upload. Returns 200 with the user
object. Repeating it is harmless. Rate limited per user (`avatar-remove`, Phase 14).

### Rate limits

| Bucket | Limit | Applies to |
| --- | --- | --- |
| `public-read` | 600 per 60 s per client IP | Leaderboard, profile and rating history. The IP is the ASGI peer address unless `TRUSTED_PROXY_IPS` lists it (Phase 14). |
| `avatar-user` | 10 per 3600 s per user | Avatar upload. |
| `avatar-remove` | 30 per 3600 s per user | Avatar removal (Phase 14). Separate from uploads, so removing is never blocked by a spent upload budget. |
| `avatar-read` | 600 per 60 s per client IP | Avatar download, including 304 and 404 answers (Phase 14). |

uvicorn runs with `--no-proxy-headers`, so behind nginx (or Render's proxy)
every visitor has the proxy's address and `public-read` acts as one
site-wide budget. That is why the limit is 600 rather than a per-person
number. Phase 14 added `TRUSTED_PROXY_IPS`: with the proxies listed, every
IP limit (this one included) keys on the real client address.

### Body limits and caching

- The request-body middleware gives `POST /api/v1/users/me/avatar` a limit of
  `AVATAR_MAX_BYTES + 65,536` bytes and a 30 s read timeout. Auth routes keep
  16 KiB and 10 s; PGN import keeps 512 KiB.
- API responses still get `Cache-Control: no-store` and `Pragma: no-cache`,
  but only when the route has not set its own `Cache-Control`. The avatar
  download is the only route that does.
- nginx has two new blocks: `location = /api/v1/users/me/avatar` with
  `client_max_body_size 3m` and `client_body_timeout 30s` (response forced to
  `no-store`), and `location ~ "^/api/v1/users/[a-z0-9_]{3,24}/avatar$"`,
  which passes the upstream caching headers through unchanged. The page CSP
  keeps `img-src 'self' data:`.

### Setting

| Variable | Default | Range |
| --- | --- | --- |
| `AVATAR_MAX_BYTES` | `2097152` (2 MiB) | 1024 to 3,000,000 |

The error copy always says "2 MB" and the frontend checks against 2 MiB, so
change this only together with that copy. nginx caps the whole body at 3 MiB.

### Game and watch frames

Additive and optional, so older clients ignore them:

- Player socket `state` adds `player_avatar_key` and `opponent_avatar_key`
  (string or `null`; the computer is always `null`).
- Spectator `state` seat objects add `avatar_key`.

## Migration 0007

Revision `0007`, down revision `0006`, file
`backend/alembic/versions/0007_profiles.py`.

Upgrade:

- Creates `user_avatars`: `user_id` UUID primary key referencing `users.id`
  `ON DELETE CASCADE`; `content` BYTEA NOT NULL; `content_type` VARCHAR(32)
  NOT NULL default `'image/webp'`; `updated_at` timestamptz NOT NULL default
  `now()`; CHECK `ck_user_avatars_content_size`:
  `octet_length(content) <= 262144`.
- Creates index `ix_rating_changes_user_speed_created` on
  `rating_changes (user_id, speed, created_at)` for the rating chart and peak.

Downgrade:

1. Drops the index.
2. Drops `user_avatars` (every uploaded picture is deleted).
3. Runs `UPDATE users SET avatar_key = NULL`, so no user points at a missing
   picture.

Accounts, games, moves and ratings are untouched in both directions.
`test_migration_0007.py` runs `0006 → 0007 → 0006 → 0007` on the test database
with seeded rows, checks every pre-existing row is unchanged, checks the
avatar keys are cleared, and checks the constraints match the models.
The `UserAvatar` model matches the migration, so `alembic check` is clean.

## Avatar security

- **Type by content, not by label.** The first bytes decide the format. The
  upload's `Content-Type` and filename are never read. Pillow is opened with
  `formats=[...]` pinned to that one decoder, so no other image plugin ever
  parses the bytes. SVG is never accepted, so no script can ride in.
- **Size checked before decoding.** The middleware caps the body, the route
  reads at most `AVATAR_MAX_BYTES + 1` bytes, and the pixel dimensions are
  read from the header and checked (32 to 2048 per side, at most 2048 x 2048
  = 4,194,304 pixels) before any pixel is decoded. JPEGs are decoded at
  reduced size with `draft()`.
- **JPEG scan limit.** A progressive JPEG can hold thousands of tiny scans,
  and each one makes the decoder walk the whole image again (a "scan bomb":
  one 2 MB file could burn minutes of CPU). Before Pillow sees a JPEG, the
  server counts its start-of-scan markers, skipping segment payloads the way
  libjpeg does, and refuses more than 32 with `That image could not be read.`
  Real camera and browser JPEGs use about 10 to 12.
- **Re-encoded, metadata stripped.** Only the first frame is used. EXIF
  orientation is applied, then the image is centre-cropped and resized to
  256 x 256 (Lanczos), pasted into a fresh image with no info dictionary, and
  saved as WebP quality 85, method 4 (method 6 costs noticeably more CPU for
  a tiny file). No EXIF, GPS, ICC, XMP or comments survive. The
  original upload is never stored or served.
- **Stored size is bounded** by the database CHECK (256 KiB).
- **Served defensively** with `nosniff`, `Content-Security-Policy:
  default-src 'none'; sandbox` and an `inline` disposition, so even a
  directly opened avatar URL cannot run anything.
- **Bounded CPU and memory.** One decode runs at a time per API process, in a
  thread, so the event loop keeps serving games and peak memory stays near one
  2048 x 2048 decode. Uploads are limited to 10 per user per hour, and the
  limit is checked after sign-in but before the multipart body is parsed.
- **Consistent keys.** Upload and delete lock the user row, and the download
  labels its bytes with their own hash, so a `?v=` URL never caches the wrong
  picture.
- **No private data on public pages.** Profiles never include email, and only
  rated games are listed.

## Where the code differs from the plan

Most of these came from the security, backend and frontend reviews before
merge.

- **Source size.** The plan allowed 4096 x 4096 and 16.7 million pixels. The
  code allows 2048 x 2048 (4,194,304 pixels): plenty for a 256 px output, and
  it keeps one decode near 80 MB instead of several hundred.
- **JPEG scan limit.** Not in the plan. JPEGs with more than 32 scans are
  refused as unreadable (400).
- **WebP method 4**, not 6, to cut encoder CPU.
- **One decode at a time** per API process (`CapacityLimiter(1)`), not two.
- **Missing file is 400 `"Choose an image to upload."`**, not 422. The route
  parses the multipart body itself, after sign-in and the rate limit, instead
  of declaring a `File()` parameter that FastAPI would parse first.
- **`public-read` is 600 per minute**, not 120, because behind a proxy it is
  shared by every visitor (see Rate limits). Per-client limits wait for the
  Phase 14 trusted-proxy work.
- **Pages stop at 1000.** `has_more` is false on page 1000 and `me.page` is
  capped at 1000, so no link points at a page the API rejects.
  Later changes (Phase 13.1): the cap pointed viewers past position 25,000
  at page 1000, which did not hold their row. `me.page` is now `null` there;
  the page shows the rank without a "Show my row" link, and the page count
  stops at 1000.
- **`recent_games[].opponent_active`** is a new, additive field.
- **The profile's rank link** goes to `/leaderboard?speed=X` without a page.
- **Snapshot reads.** Leaderboard and profile reads use `REPEATABLE READ`.
- The avatar 404 detail is `"Avatar not found"`; the profile 404 is
  `"Player not found"`.
- An oversized body that trips the middleware or nginx gets the generic
  `"Request body is too large"`, not the friendly 2 MB message. The frontend
  checks size and type before uploading, so users normally see the friendly
  copy.
- The upload rate limit counts every attempt, including rejected ones.
- `DELETE /users/me/avatar` and the avatar download have no rate limit.
- The rating-history endpoint ignores any token.

Known and left for later: nginx matches the avatar regex on the normalised
URI while the API receives the raw one. It is harmless today, because the
API 404s such paths and its middleware still adds `no-store`; Phase 14 can
add `limit_except GET` and forward the normalised path.

Later changes (Phase 13 audit): the frontend does read `opponent_active`. A
deactivated opponent's name in a profile's recent games is plain text, not
a link (`Profile.test.tsx`, "…and a deactivated opponent").

## Upgrade and verify on a Mac

Follow [the Mac guide](DOCKER_MAC.md) steps 1 to 3 first: Docker running,
Terminal in the new project folder, your `.env` and Compose project name in
place. Keep the old environment and volume. Run each command on its own line
and wait for it to finish.

1. Build and start. Expect `migrate` **Exited (0)** and `db` and `api`
   healthy.

```bash
docker compose up --build -d
docker compose ps -a
```

2. Check the database reached the new migration. Expect `0007 (head)` and a
   successful readiness response.

```bash
docker compose exec api alembic current
curl -fsS http://localhost:8000/health/ready
```

3. Round-trip migration 0007 on your development database. Do this before
   uploading any avatar: the downgrade deletes uploaded pictures. Expect
   `0006` after the first `current` and `0007 (head)` after the second.

```bash
docker compose exec api alembic downgrade 0006
docker compose exec api alembic current
docker compose exec api alembic upgrade head
docker compose exec api alembic current
docker compose exec api alembic check
```

4. Run the container gate. Expect `772 passed, 9 skipped` from the first
   command, `Tests  204 passed (204)` from the second, **All checks
   passed!** from Ruff, **Success: no issues found in 44 source files** from
   mypy, **No new upgrade operations detected** and a final **OK**.

```bash
docker compose --profile test run --build --rm test
docker compose --profile test run --build --rm frontend_test
docker compose exec api ruff check --no-cache app alembic tests engine_tests scripts
docker compose exec api mypy --cache-dir=/tmp/chess-mypy
docker compose exec api alembic check
python3 -m unittest discover -s scripts -p 'test_*.py' -v
```

5. Run only the 0007 round-trip test on the disposable test database. Expect
   a `passed` line and no failures.

```bash
docker compose --profile test run --build --rm test sh -c "alembic upgrade head && pytest -q tests/integration/test_migration_0007.py"
```

6. Install the frontend tools and the test browser (Node.js 22.12 or later).

```bash
cd frontend
npm ci
npx playwright install chromium
```

7. Run the profile smoke. It registers three players, plays one rated blitz
   game through matchmaking, checks the leaderboard, the **You** row, the
   profile page and chart text, uploads a generated PNG avatar, checks it in
   the top bar, checks an SVG is refused with the 415 message, removes the
   avatar, and sweeps 320, 375 and 1280 px widths in light and dark. Expect a final line starting with
   **Profile smoke passed**.

```bash
node scripts/profile-smoke.mjs
```

8. Run the earlier browser smokes.

```bash
node scripts/board-smoke.mjs
node scripts/game-smoke.mjs
node scripts/history-smoke.mjs
node scripts/history-contrast.mjs
node scripts/computer-smoke.mjs
node scripts/social-smoke.mjs
```

9. Run the leaderboard and profile contrast check (new, written after the
   Linux gate run, so it has no recorded result yet). It checks text and
   control contrast at 320 and 1440 px in light and dark in every theme.
   Expect a final line starting with **Leaderboard and profile contrast
   passed**. It registers two more accounts; if it stops on a "Too many
   attempts" error from sign-up, wait an hour and run it again. The second
   command returns to the project root.

```bash
node scripts/profile-contrast.mjs
cd ..
```

10. Check the avatar headers by hand. Open
   [the leaderboard](http://localhost:5173/leaderboard), open your profile,
   upload a picture, then use the browser's developer tools (Network tab) on
   the avatar request. Expect `image/webp`, `immutable`, `nosniff` and the
   sandbox CSP.

The smokes create real accounts and games in your development database.

## Checks

<!-- RESULTS -->
Linux, in Docker (Docker 29.9 in the cloud build container), Dec 17 2026.
**Not run on macOS.** Kevin's Mac run (the steps above) is still to do.
Each line is one step of a single full gate run after the review fixes.

### RUN

- Image build: all images built.
- Backend Docker gate (`alembic upgrade head`, `alembic check`, `pytest -q`):
  **772 passed, 9 skipped** in 144 s. Phase 11 was 673 passed; the 9 skips
  are the deep perft cases that need `--runslow`.
- `alembic check`: clean (no new upgrade operations).
- `ruff check`: clean.
- `ruff format --check` (informational, not part of CI): 3 files would be
  reformatted (`app/db/models.py`, `app/services/games.py`,
  `tests/test_foundation.py`), 97 already formatted.
- `mypy`: clean (44 source files; Phase 11 was 38).
- Frontend `tsc --noEmit` and production build: JS 600.81 kB (gzip
  174.26 kB), CSS 55.90 kB (gzip 15.02 kB). Phase 11 was JS 460.94 kB, CSS
  35.48 kB. Vite warns that the JS chunk is over 500 kB (splitting is Phase
  15 work).
- Vitest: **204 passed** in 18 files (128 previous + 76 new).
- Scripts unittest: 4 tests, OK.
- Browser smokes with Playwright's Chromium against the Docker dev stack:
  board, game, history, history-contrast, computer, social and
  **profile-smoke.mjs (new)** all passed. Profile smoke: rated matchmaking
  game, leaderboard rows with **You** and provisional marks, profile ratings,
  chart text, Replay visibility, SVG refused (client check and 415), PNG
  avatar shown as WebP in the top bar, remove, not-found page, keyboard tabs
  and upload, layouts at three sizes in light and dark.
- `computer_smoke.py`: live move 52.2 ms, Hard reply 2.06 s.
- `delivery_smoke.py`: one worker mean 45.0 ms, max 62.0 ms; two workers
  mean 43.5 ms, max 65.8 ms (n=30 each, both passed on the first try). The
  100 ms check holds. These are slower than Phase 11's 20.6 ms / 17.8 ms on
  a busier shared host; the limit was not changed.
- Migration round trips: on the test database `0007 → 0006 → 0007`, then a
  full downgrade to base and back to head, `alembic check` clean, and the 6
  migration tests (including `test_migration_0007.py`) passed. On a seeded
  development database `0007 → 0006 → 0007` with row counts unchanged
  (users 2, games 1, moves 3) and `alembic check` clean.
- Leaderboard timing with 60,000 seeded users (see the leaderboard section):
  anonymous page 32 ms, signed-in page 55 ms.

### NOT RUN

- Any macOS Docker Desktop run (Kevin runs the Mac steps above).
- `engine_tests --runslow` deep perft (the engine is untouched).
- `frontend/scripts/profile-contrast.mjs` (leaderboard and profile contrast
  in every theme): written after this gate run, so not part of it.
- Browsers other than Chromium (no Safari or Firefox run).
- A real deployment behind nginx with many clients, so the shared
  `public-read` budget was not load-tested.
- Render deploy (never deploy).
<!-- /RESULTS -->
