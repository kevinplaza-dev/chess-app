# Phase 11 — spectators, chat, draws, resignation and rematch

Open a game against another player. Under the board are **Offer draw** and
**Resign**, and a **Chat** panel sits below the move list. The **Spectators**
panel creates a secret watch link that a signed-in friend can open to follow
the game live. After the game, either player can offer a rematch with colours
swapped. In a rated game, leaving for 60 seconds while your opponent stays
loses the game.

## What was built

- **Chat.** Players send short messages during the game and for 10 minutes
  after it ends. The server trims, normalises and masks the text before it is
  stored. Each player can mute the opponent locally. Computer games have no
  chat.
- **Draw offers.** After both players have moved, either can offer a draw.
  The opponent accepts or declines. An opponent's move clears the offer; the
  offerer's own move does not. An accepted draw settles ratings like any
  other result.
- **Resignation.** A two-step confirm ends the game as a win for the
  opponent. In a timed game, resigning while either side has not made a first
  move aborts the game unrated.
- **Rematch.** After a multiplayer game, one player offers and the other
  accepts. The server creates one unrated game with colours swapped and the
  same time control, and both pages move to it.
- **Spectator links.** A player creates a link of the form
  `/watch/{id}#k=<key>`. The server stores only the key's SHA-256. Creating a
  new link rotates the key, and turning watching off drops every watcher at
  once. The watch page is read-only and receives no chat, user IDs or legal
  moves.
- **Presence and rated disconnect forfeit.** Each player socket keeps a
  `game_presence` row refreshed every 10 seconds. The page shows whether the
  opponent is online. In a rated game, a player with no live socket while the
  opponent stays forfeits after `FORFEIT_GRACE_SECONDS` (60 by default). If
  both players are gone, the clocks decide; when one returns, the other's
countdown continues from the time served before both were gone.
- **Migration 0006 (`0006_social_play`).** New `games` columns
  `activity_version`, `watch_key_hash`, `draw_offer_from`, `white_gone_at`,
  `black_gone_at`, `rematch_offer_from` and `rematch_game_id`; new tables
  `game_messages` and `game_presence`; and a recreated `termination_result`
  CHECK that allows `abandoned`. Downgrade maps `abandoned` to `resignation`
  for decisive rows and `timeout` for draws.

Every game-ending action goes through `finish_game()`. It runs under the
game's write lock and settles a flag that is already due first, so a flag
beats a late resignation or draw.

## Public contracts

### Second counter

Chat, offers, presence and watch-link changes bump `activity_version`, not
`version`. A move sent with the current `version` still succeeds after the
opponent chats. Each socket sends `state` when either counter changes.

### Player socket `/api/v1/games/{id}/ws`

Authentication stays in the first frame. Client frames are strict (extra
fields rejected) and at most 1024 bytes.

| Frame | Allowed | Effect |
| --- | --- | --- |
| `{"type":"move","version","request_id","uci"}` | Unchanged | An opponent's move clears a pending draw offer. |
| `{"type":"chat","request_id","text"}` | Multiplayer; active or ended under 10 min ago | Stores the masked text. A repeat with the same ID and body is a no-op; a different body is a conflict. |
| `{"type":"draw","action":"offer"\|"accept"\|"decline"}` | Multiplayer, active, `ply_count >= 2` | Accepting the opponent's offer ends `1/2-1/2` by `agreement`. |
| `{"type":"resign"}` | Active | Opponent wins by `resignation`; aborts unrated while either side has not made a first move (timed games). |
| `{"type":"rematch","action":"offer"\|"accept"\|"decline"\|"cancel"}` | Multiplayer, not active | Accept creates one unrated game with colours swapped. |

Errors are `{"type":"error","code","message"}` with code `invalid`,
`conflict`, `forbidden`, `rate_limited`, `ended` or `not_found`. The socket
stays open. Limits: chat 5 per 10 s and 60 per game per user; draw, rematch
and watch-link changes share `game-action` at 20 per 60 s; rematch accept
also charges `create-game` for both players. Phase 13.1 added `action` and
`request_id` to error frames and changed when the rematch charge happens;
see Later changes at the end.

New additive `state` fields:

| Field | Value |
| --- | --- |
| `activity_version` | Integer, bumped by chat, offers, presence and watch-link changes. |
| `termination` | `checkmate`, `stalemate`, `repetition`, `fifty_move`, `seventy_five_move`, `insufficient_material`, `timeout`, `resignation`, `agreement`, `abandoned`, `aborted` or `null`. |
| `draw_offer` | `"w"`, `"b"` or `null`. |
| `presence` | `{"white": bool, "black": bool}`; live means a row seen within 20 s. A computer seat is always `false`. |
| `forfeit` | `{"color","ms"}` while a rated, active player is counting down, otherwise `null`. |
| `rematch` | `{"offer_from","game_id"}` after a multiplayer game ends, otherwise `null`. |
| `watchable` | `true` while a watch link exists. |

Chat travels in separate frames:
`{"type":"chat","messages":[{"id","color","text","sent_at"}]}` (items gain
`request_id` in Phase 13.1, see Later changes). The last 50
are sent once after auth, then only messages with higher IDs.

### Watch-link REST

| Method | Path | Behavior |
| --- | --- | --- |
| POST | `/api/v1/games/{id}/watch-link` | Players only. Returns 201 `{"key": ...}` and rotates any earlier key. |
| DELETE | `/api/v1/games/{id}/watch-link` | Players only. Returns 204 and turns watching off. |

Anyone else gets 404. The frontend builds the share URL as
`${location.origin}/watch/${id}#k=${key}`. Neither the key nor its hash is
logged.

### Spectator socket `/api/v1/games/{id}/watch`

The watch page removes the fragment from the address bar before any request.
It keeps the key in that tab's sessionStorage, so a sign-in or reload keeps
watching, and removes it when the server rejects the link (1008 or 4403).
The first frame is `{"type":"auth","token","watch_key"}`, using the signed-in
user's access token. The server sends only `state` frames (usernames,
ratings, clock, position without legal moves, moves without request IDs,
result and termination) and `heartbeat` frames. It reads in a read-only
transaction without row locks, so watchers never block moves or the sweep.
Spectators share the per-user limit of 4 sockets and may use at most 64 of
the 128 slots. The socket closes 60 s after the game ends.

| Close code | Meaning | Watch page |
| --- | --- | --- |
| 1008 | Unknown game, wrong key, watching off, or a bad first frame. All look the same. | "This watch link is no longer valid", no retry. |
| 4403 | The link was rotated or turned off while watching. | Same message, no retry. |
| 4401 | The access token failed after the socket was accepted. | Reconnects with a fresh token. |

Later change (Phase 13): the normal 1000 close sent 60 s after the game ends now
stops the watch page with the final position shown. Before, it reconnected
about once a second for as long as the page stayed open.

## Decisions the plan left open

- **Crossing draw offers agree.** If a player offers a draw while the
  opponent's offer is pending, the game ends `1/2-1/2` by agreement. Rematch
  offers that cross also create the game.
- **A repeated own offer is a no-op.** Offering again while your draw or
  rematch offer is pending changes nothing.
- **Re-offering after a decline** waits until both sides move only on the
  page that saw the decline. The server accepts a new offer at once, capped
  by the draw/rematch rate limit.
- **After the rematch game exists**, `offer` and `accept` return it unchanged
  (both players are sent to it); `decline` and `cancel` return a conflict.
- **Computer games**: draw, chat and rematch are forbidden; resign is allowed.
- **Watch links** are allowed on computer games and on finished games.
- **Forfeit countdown** runs from the latest of `<color>_gone_at`, that
  player's last `last_seen` and the clock worker's start. A server restart
  therefore gives the absent player a fresh window. The start is per process:
  with several workers, the oldest one's sweep decides.
- **Presence lag.** `<color>_gone_at` bumps `activity_version` only when it
  changes. An opponent's first "online" can therefore lag by up to the 15 s
  heartbeat.
- **PGN `Termination`.** `abandoned` for aborted and abandoned games,
  `time forfeit` for timeouts and `normal` otherwise (including resignation
  and agreement).
- **Chat mask list.** Whole words matched after NFKC + casefold: ass,
  asshole, bastard, bitch, cunt, dick, fuck, fucking, shit and twat. Words
  that contain them, such as "Scunthorpe", "classic" and "assess", are left
  alone. Control, format, surrogate and private-use characters, and more than
  three combining marks in a row, are rejected.

## Upgrade and verify

Follow [the Mac guide](DOCKER_MAC.md). Keep the old environment and volume
when upgrading. The migration service applies `0006`; existing accounts,
games, moves and ratings are preserved. Step 5 of the guide runs the
container gate and step 6 runs the social and delivery smokes. The browser
smokes that used to be `frontend/scripts/*.mjs` were replaced in Phase 13 by
Playwright specs in `frontend/e2e/` (`social.spec.ts` covers this phase); run
them as [PHASE13.md](PHASE13.md) describes (`npm run e2e` from `frontend`).

## Checks

Linux container, Dec 16 2026.

### RUN

- Backend Docker gate: 673 passed, 9 skipped (deep perft needs `--runslow`).
- `alembic check`: clean.
- `ruff check`: clean.
- `mypy`: clean (38 source files).
- Frontend build: JS 460.94 kB (gzip 140.79 kB), CSS 35.48 kB
  (gzip 11.00 kB). Phase 10 was JS 442.20 kB, CSS 32.99 kB.
- Vitest: 128 passed (80 previous + 48 new).
- Scripts unittest: OK.
- Browser smokes on Linux Chromium (google-chrome): board, game, history,
  computer, history-contrast and social-smoke (new) passed.
- `delivery_smoke`: single worker mean 20.6 ms, max 22.8 ms; two workers
  mean 17.8 ms, max 20.4 ms. The 100 ms check holds.
- `computer_smoke.py`: live move 24.3 ms, Hard reply 1.51 s.
- Migration `0005 → 0006 → 0005 → 0006` round trip with seeded rows, in
  `test_migration_0006.py`.

### NOT RUN

- macOS Docker run (Kevin runs it).
- `engine_tests --runslow` deep perft (the engine is untouched).
- Render deploy (never deploy).

## Review fixes

A security reviewer and an accessibility reviewer read the whole diff before
merge. Fixed, each with a test:

- Rematch `create-game` is charged to both players only when a game would
  really be created (accept, or a crossing offer, with no rematch yet). Before,
  repeated accepts let an opponent burn your hourly limit.
- Spectator socket closes 1013 (retry) for rate limits and timeouts; 1008 only
  for a bad key or frame, so a busy server no longer kills a valid link.
- The sweep deletes presence rows older than a day (left by crashes).
- Chat filter: rejects unassigned and invisible-letter characters; masks words
  with accents stripped (`fúck`, combining marks, fullwidth).
- One failing forfeit no longer aborts the whole sweep.
- The 1024 frame cap counts bytes, not characters.
- An opponent coming online updates the other player at once, not at the
  next 15 s heartbeat.
- Focus moves to the next control after your own action (never after the
  opponent's); actions and banners sit at the top of the sidebar on desktop;
  Escape cancels resignation from anywhere; disabled buttons explain why;
  presence line always rendered; forfeit timer labelled; empty chat text inside
  the log; quiet buttons next to fields use the field border; a malformed watch
  key no longer crashes the page.

## Later changes (Phase 13.1)

- Error frames replying to a parsed frame also carry `"action"` (that frame's
  `type`), and `"request_id"` when it was a move or chat frame:
  `{"type":"error","code","message","action"?,"request_id"?}`.
- Chat items carry the sender's `request_id`:
  `{"id","request_id","color","text","sent_at"}`, so a client can match its
  own message to the send it made.
- A rematch charges `create-game` once per player, only for the frame that
  creates the game (an accept, or an offer that crosses the opponent's), inside
  the game transaction: a 429 rolls the rematch back, and concurrent accepts
  create one game.
- Resignation (including a resign before the first move, which aborts) and
  agreed draws freeze both clocks at the end time; before,
  the final state showed the mover's clock back at its turn-start balance.
