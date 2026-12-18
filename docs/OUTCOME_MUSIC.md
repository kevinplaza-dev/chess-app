# Outcome music

When a game you played ends, Chess Room plays one short clip: triumphant for a
win, honourable for a draw, reflective for a loss. It fades in over 1 second,
fades out over the last 2 seconds, plays once and never loops.

## How it works

- **Outcome:** `outcomeFor()` in `frontend/src/audio/outcomeMusic.ts` reads the
  server's game state (`result` and your `color`). `1-0` is a win for White,
  `0-1` for Black, `1/2-1/2` is a draw. Aborted games (`status` or
  `termination` = `aborted`) and games still in progress get no music.
- **When it plays:** only in the game room (`GamePage`), and only for a game the
  page saw in progress and then saw end. Opening an old finished game, a
  spectator watching, or reloading after the end plays nothing.
- **Once per game:** `playOutcomeMusic()` remembers each game id, so repeated
  WebSocket frames, reconnects and rerenders never start it twice. Only one
  clip plays at a time.
- **Stopping:** leaving the room, following a rematch or opening another game
  unmounts the room, which stops the clip with a 0.3 s fade. Turning the music
  off in another tab stops it too.
- **Autoplay rules:** browsers allow sound only after you click, tap or press a
  key on the page. The room unlocks audio on those gestures (you
  always make moves, so this is normally done). If the browser still blocks
  audio, the music is skipped silently; it is never forced.
- **Never in the way:** the music runs on its own. Rematch, replay, Find
  another game and leaving all work immediately; the music just fades out.
  A failed load is retried next time, and any audio error means silence, not
  a broken page.
- **Playback:** Web Audio (`AudioContext`, a gain node with scheduled ramps).
  Unlike an `<audio>` element's `volume`, this also fades on iPhone. No new
  dependencies.
- **Settings:** `/appearance` → **Sound**: an **Outcome music** switch, a
  **Music volume** slider (0–100 %, default 60 %) and Win/Draw/Loss preview
  buttons. Saved in `localStorage` under `chess-room-audio`, separate from the
  appearance key, and kept in step across tabs.

## Your own clips

The repository is public, so it ships only short original placeholder tones
(`frontend/public/audio/placeholder/`, made for this project). Your own clips
stay on your machine: everything else in `frontend/public/audio/` is
gitignored.

| Outcome | File the app looks for |
| --- | --- |
| Win | `frontend/public/audio/outcome-win.mp3` |
| Draw | `frontend/public/audio/outcome-draw.mp3` |
| Loss | `frontend/public/audio/outcome-loss.mp3` |

If a file is missing or can't be decoded, that outcome uses its placeholder. The placeholders are 6-second stand-ins so the feature works out of the box; the 15–25 second excerpts come from your own clips.

**Picking the excerpt.** You don't have to trim anything. Put the whole track
in place and set the excerpt in `outcomeClips` at the top of
`frontend/src/audio/outcomeMusic.ts`:

```ts
win: { src: "/audio/outcome-win.mp3", start: 62, end: 84 },
```

`start` and `end` are seconds into the file. Aim for 15–25 seconds; anything
longer is cut at 25 seconds (with the fade-out still applied). Use the preview
buttons on `/appearance` to listen. If you'd rather trim the file itself:

```bash
ffmpeg -ss 62 -t 22 -i input.mp3 -codec:a libmp3lame -b:a 160k frontend/public/audio/outcome-win.mp3
```

Then set `start: 0, end: 22` for that clip.

**Licensing.** Only use audio you have the right to use. Playing a clip
locally on your own machine is one thing; serving copyrighted music from a
public deployment is distribution and needs a licence from the rights
holders. Keep commercial soundtracks out of the repository and out of any
public build unless you have that licence. Never download or stream audio
from YouTube for this.

## Try it on a Mac

1. Get the branch.

   ```bash
   cd ~/Desktop/chess-app
   git fetch origin
   git switch claude/project-thread-7mncwt
   ```

2. Copy your clips in (from wherever you saved them; these lines assume
   `~/Music/chess-room/`).

   ```bash
   mkdir -p frontend/public/audio
   cp ~/Music/chess-room/win.mp3 frontend/public/audio/outcome-win.mp3
   cp ~/Music/chess-room/draw.mp3 frontend/public/audio/outcome-draw.mp3
   cp ~/Music/chess-room/loss.mp3 frontend/public/audio/outcome-loss.mp3
   git status --short
   ```

   `git status` should list nothing under `frontend/public/audio/`: the clips
   are ignored and won't be committed.

3. Start the stack (the frontend container mounts `frontend/public`, so new
   clips show up without a rebuild).

   ```bash
   docker compose up --build -d
   ```

4. Open http://localhost:5173/appearance, scroll to **Sound**, and press
   **Preview win**, **Preview draw** and **Preview loss**. Adjust `start`/`end`
   in `frontend/src/audio/outcomeMusic.ts` and press Preview again (Vite
   reloads the page on save).

5. Play a real game: create a Computer game at http://localhost:5173/games,
   make a move or two, then **Resign** → **Confirm resignation**. The loss clip
   should fade in. Click **Replay this game** to leave the page: it fades out.

## Tests

`frontend/src/test/OutcomeMusic.test.tsx` covers outcome selection, the
preferences (defaults, bad values, persistence, the settings controls), the
fade schedule, excerpt and 25 s cap, play-once and stop, the autoplay lock,
and the game room (repeated frames, reconnects, unmount, aborted games, old
results, music turned off).
