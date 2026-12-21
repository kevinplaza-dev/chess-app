# Assets and notices

## Chess knight image

`frontend/src/assets/chess-knight.webp` is a decorative asset generated with the
built-in ImageGen tool for this remake. It is not a photograph of a real game,
evidence of gameplay, or a reference to a player. It is 1086 by 1448 pixels.
The selected generated PNG was encoded as WebP at quality 82 for delivery;
the shipped file is approximately 75 kB. No visual retouching was applied.

Final generation prompt:

```text
Use case: photorealistic-natural. Asset type: photographic background for Chess Room web application account pages, portrait 3:4 composition. Primary request: a beautifully simple editorial still-life of a real carved black wooden Staunton knight chess piece in close-up on a muted sage green chess table. A second pale ivory pawn sits out of focus farther behind it. Contemporary chess club atmosphere, honest tactile wood grain, soft natural window light from upper left, deep charcoal shadows, restrained forest green and off-white colors. The knight occupies the center-lower part of the frame, with generous clean negative space in the upper third for UI copy that will be implemented separately. Shot on a medium-format camera, shallow depth of field, subtle photographic texture. Cropped table surface, no need for full board or a chess position. No people, no hands, no text, no logos, no watermarks, no borders, no fake interface, no gradients or CGI gloss.
```

## Typeface and icons

Manrope is self-hosted through `@fontsource-variable/manrope`. Phosphor icons
come from `@phosphor-icons/react`. Their upstream notices are included in
`frontend/public/licenses/manrope.txt` and `frontend/public/licenses/phosphor.txt`
and copied into production frontend output by Vite.

Other npm dependencies are declared and locked rather than vendored into the
source archive. `npm run build` writes the licence text of every production npm
package, plus the piece-set notices, to `dist/licenses/THIRD_PARTY_LICENSES.txt`
(see `THIRD_PARTY_NOTICES.md`).

## Chess pieces

The Classic set is original: `frontend/src/components/Piece.tsx` holds SVG
paths created for this project (the same geometry is used in the editable Figma
reference, see `docs/PHASE5.md`). It uses no downloaded artwork or system chess
glyphs. The Staunton, Outline, Bold and Warm sets are third-party SVGs copied
unmodified from Lichess `lila`; their authors and licences are in
`THIRD_PARTY_NOTICES.md` and `frontend/public/licenses/pieces-<set>.txt`.

## Other files

- `frontend/public/favicon.svg`: original knight mark drawn for this project.
- `frontend/public/audio/placeholder/outcome-*.mp3`: short original placeholder
  tones made for this project (see `docs/OUTCOME_MUSIC.md`). Real songs stay
  out of git: `.gitignore` excludes everything else under `frontend/public/audio/`.
- `docs/images/`: nine screenshots of Chess Room itself, with fictional players and
  abstract avatars drawn for them.

