# Themes, piece sets and effects

Players choose how the app looks at `/appearance`. Nothing is sent to the server: the choice lives in
`localStorage` on that device under `chess-room-appearance`, as JSON:

```json
{ "theme": "classic", "pieces": "classic", "effects": true }
```

Unknown or missing values fall back one field at a time (`parseAppearance` in
`frontend/src/appearance/appearance.ts`), so an old or hand-edited value can never break the page.

## How it is applied

`applyAppearance` writes three attributes on `<html>`:

| Attribute | Values | Used by |
| --- | --- | --- |
| `data-theme` | `classic`, `gilded`, `nitro` | Token overrides in `frontend/src/themes.css` |
| `data-pieces` | `classic`, `staunton`, `outline`, `bold`, `warm` | Informational; `Piece.tsx` reads the choice from context |
| `data-effects` | `on`, `off` | Animated effects in `themes.css` |

`main.tsx` calls it once before React renders, so a saved theme never flashes the default colours.
`AppearanceProvider` keeps it in sync after that, including changes made in another tab (the
`storage` event). It also updates the two `theme-color` meta tags so the mobile browser bar matches.

## Tokens

Every colour the board and pieces use is a CSS custom property declared in `:root` in
`frontend/src/styles.css` (the Classic values). `board.css` and `history.css` contain no colour
literals. A theme is just a block of overrides:

```css
:root[data-theme="gilded"] { --accent: #8a6512; --board-light: #f3e4bf; /* ... */ }
```

The attribute selector outranks plain `:root`, so stylesheet order does not matter. DESIGN.md lists
every token and each theme's values.

## Adding a theme

1. Add a token block to `themes.css` (and a `prefers-color-scheme: dark` block if it supports both schemes).
2. Add an entry to `themes` and to `browserColors` in `appearance.ts`.
3. Give its card a board preview: add `[data-theme-preview="<id>"]` to the theme's main token selector in
   `themes.css` (`:root[data-theme="<id>"], [data-theme-preview="<id>"] { ... }`), so the card's mini-board on
   `/appearance` is drawn with that theme's tokens whatever theme the page uses. There are no swatch colours to
   copy. If the theme frames its board (as Gilded and Nitro do), add a `.mini-board[data-theme-preview="<id>"]`
   rule for the frame in `appearance.css`; this is optional.
4. Check contrast (below) in every scheme the theme supports, and document it in DESIGN.md.

## Adding a piece set

1. Use permissively licensed art only (MIT, Apache, BSD, CC0, CC BY). No NC, GPL/AGPL, share-alike or "personal use".
2. Put the twelve SVGs in `frontend/src/assets/pieces/<id>/` named `wK wQ wR wB wN wP bK bQ bR bB bN bP`.
   Check them for `<script>`, event handlers, `foreignObject` and external links first.
3. Add its licence or attribution file to the folder, a copy of it at `frontend/public/licenses/pieces-<id>.txt`
   (so it ships in the build; `licences.test.ts` checks), an entry to `pieceSets` in `appearance.ts`,
   and a section to `THIRD_PARTY_NOTICES.md`.

`Piece.tsx` finds the files with `import.meta.glob`. Vite inlines small SVGs as data URLs and
fingerprints the rest, so there is nothing else to register.

## Effects

Effects run only when **both** `data-effects="on"` and `prefers-reduced-motion: no-preference` match.
Under `reduce`, a global rule sets `animation: none`, and the piece slide in `Chessboard.tsx` checks
`motionAllowed()` before calling `element.animate`. Pieces the player dragged do not slide again, and
read-only replays never slide. Animate only `transform`, `opacity`, `filter` or `--fx-angle`.
One exception: the Nitro username gradient (`fx-name`) animates `background-position`, which repaints
the header name every frame; don't copy it into new effects.

## Checking contrast

`frontend/e2e/history-contrast.spec.ts` (a Playwright test) measures text, coordinates, pieces and
square indicators in light and dark schemes, and `frontend/e2e/profile-contrast.spec.ts` checks the
leaderboard and profile pages. `frontend/e2e/board-contrast.spec.ts` measures every board indicator
(coordinates, last move, selection, check, legal-move dots, capture rings, focus) and their
combinations on the practice board, at desktop and phone sizes, with Nitro's pulse at its peak, and
checks they stay visible in forced colours. Computer, multiplayer and watch boards use the same
board CSS; the replay board's small-board rules are measured by `history-contrast.spec.ts`.
All three run in every theme; to check one, pass its saved appearance JSON
(`theme`, `pieces`, `effects`) in `APPEARANCE`. Start the disposable e2e stack first
(`docker compose -p chess-e2e -f compose.e2e.yaml up -d --build --wait`), then from `frontend`:

```bash
APPEARANCE='{"theme":"nitro","pieces":"classic","effects":false}' npx playwright test history-contrast
```

Targets: text and coordinates 4.5:1, pieces and square indicators 3:1.
