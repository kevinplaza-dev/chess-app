import { useEffect, useRef, useState } from "react";
import { Play, Stop } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { useAppearance } from "../appearance/AppearanceProvider";
import { pieceSets, themes, type ThemeId } from "../appearance/appearance";
import { Piece } from "../components/Piece";
import { playOutcomeMusic, useMusicPrefs, type Outcome } from "../audio/outcomeMusic";

// A fixed middlegame moment that shows every board state a theme has to style:
// a selected piece, legal destinations, a capture, the last move and coordinates.
const previewRows = ["r.bqkb.r", "pppp.ppp", "..n..n..", "....p...", "..B.P...", ".....N..", "PPPP.PPP", "RNBQK..R"];
const selectedSquare = "c4";
const destinations = new Set(["a6", "b5", "d5", "e6", "b3", "d3"]);
const captures = new Set(["f7"]);
const lastMove = new Set(["g1", "f3"]);

function PreviewBoard() {
  return <div className="chessboard appearance-board" aria-hidden="true">
    {previewRows.flatMap((row, r) => [...row].map((piece, f) => {
      const name = `${"abcdefgh"[f]}${8 - r}`;
      const classes = ["square", (r + f) % 2 ? "dark" : "light"];
      if (name === selectedSquare) classes.push("selected");
      if (lastMove.has(name)) classes.push("last");
      return <div key={name} className={classes.join(" ")}>
        {f === 0 && <span className="rank">{8 - r}</span>}
        {r === 7 && <span className="file">{name[0]}</span>}
        {piece !== "." && <span className="piece"><Piece piece={piece} /></span>}
        {destinations.has(name) && <span className="move-dot" />}
        {captures.has(name) && <span className="capture-ring" />}
      </div>;
    }))}
  </div>;
}

// Ranks 6 to 3 of the same position: pieces of both colours, the selected bishop with its destinations
// and the last move, which is what a theme has to style, at card size.
const miniRows = previewRows.slice(2, 6);

/** A small static board slice drawn in `theme` (whatever theme the page uses) with the current piece set. */
function MiniBoard({ theme }: { theme: ThemeId }) {
  return <span className="mini-board" data-theme-preview={theme} aria-hidden="true">
    {miniRows.flatMap((row, r) => [...row].map((piece, f) => {
      const rank = 6 - r;
      const name = `${"abcdefgh"[f]}${rank}`;
      const classes = ["mini-square", (r + f) % 2 ? "is-dark" : "is-light"];
      if (name === selectedSquare) classes.push("is-selected");
      if (lastMove.has(name)) classes.push("is-last");
      return <span key={name} className={classes.join(" ")}>
        {piece !== "." && <Piece piece={piece} />}
        {destinations.has(name) && <span className="mini-dot" />}
      </span>;
    }))}
  </span>;
}

/** One rank of four squares for a piece set's row: both colours, on the current theme's board. */
const sampleRow = ["K", "q", "N", "p"];

function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const list = matchMedia(query);
    const change = () => setReduced(list.matches);
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, []);
  return reduced;
}

const previews: Outcome[] = ["win", "draw", "loss"];
const previewNames: Record<Outcome, string> = { win: "Win", draw: "Draw", loss: "Loss" };

function SoundSettings() {
  const [music, update] = useMusicPrefs();
  const stopPreview = useRef<(() => void) | null>(null);
  useEffect(() => () => stopPreview.current?.(), []);
  const off = !music.enabled;

  return <fieldset className="appearance-section">
    <legend><h2>Sound</h2></legend>
    <div className="sound-group">
      <label className="effects-toggle">
        <span className="piece-text">
          <span className="option-name" id="music-label">Outcome music</span>
          <span className="option-description" id="music-help">
            Music plays once when a game you played ends: one tune for a win, another for a draw or a loss. Leaving the game stops it.
          </span>
        </span>
        <input type="checkbox" role="switch" checked={music.enabled} aria-labelledby="music-label" aria-describedby="music-help"
          onChange={event => { if (!event.target.checked) stopPreview.current?.(); update({ enabled: event.target.checked }); }} />
      </label>
      {/* Previews sit right under the switch they belong to, one button per tune, then the volume they play at. */}
      <div className="music-previews" role="group" aria-labelledby="music-preview-label">
        <span className="music-preview-label" id="music-preview-label">Preview outcome music</span>
        <div className="music-preview-buttons">
          {previews.map(outcome => <button key={outcome} type="button" className="button-quiet" disabled={off || music.volume === 0}
            aria-label={`Preview ${outcome}`}
            onClick={() => { stopPreview.current = playOutcomeMusic(outcome, music.volume); }}>
            <Play size={16} weight="fill" aria-hidden="true" />{previewNames[outcome]}</button>)}
          <button type="button" className="button-quiet" disabled={off} onClick={() => stopPreview.current?.()}>
            <Stop size={16} weight="fill" aria-hidden="true" />Stop</button>
        </div>
      </div>
      <div className="field-group music-volume">
        <label htmlFor="music-volume">Music volume <span aria-hidden="true">{music.volume}%</span></label>
        <input id="music-volume" type="range" min={0} max={100} step={5} value={music.volume} disabled={off}
          aria-valuetext={`${music.volume}%`} onChange={event => update({ volume: Number(event.target.value) })} />
      </div>
    </div>
  </fieldset>;
}

export function AppearancePage() {
  const { appearance, update } = useAppearance();
  const reducedMotion = useReducedMotion();
  const licensed = pieceSets.filter(set => set.licenseUrl);

  return <div className="appearance-page page-width">
    <div className="appearance-intro">
      <h1 tabIndex={-1}>Appearance</h1>
      <p>Saved on this device. Applies to every board, game and replay.</p>
    </div>
    <div className="appearance-layout">
      <figure className="appearance-preview">
        <PreviewBoard />
        <figcaption><Link className="text-link" to="/practice">Try a move on the practice board</Link> to see pieces slide.</figcaption>
      </figure>

      <div className="appearance-settings">
        <fieldset className="appearance-section" aria-describedby="theme-help">
          <legend><h2>Theme</h2></legend>
          <p id="theme-help" className="section-description">Colours for the whole app, board included.</p>
          <div className="theme-options">
            {themes.map(theme => <label key={theme.id} className="theme-option">
              <input type="radio" name="theme" value={theme.id} checked={appearance.theme === theme.id}
                aria-label={theme.name} aria-describedby={`theme-${theme.id}-help`}
                onChange={() => update({ theme: theme.id })} />
              <MiniBoard theme={theme.id} />
              <span className="option-row">
                <span className="option-name">{theme.name}</span>
                <span className="radio-mark" aria-hidden="true" />
              </span>
              <span className="option-description" id={`theme-${theme.id}-help`}>{theme.description}</span>
            </label>)}
          </div>
        </fieldset>

        <fieldset className="appearance-section" aria-describedby="pieces-help">
          <legend><h2>Pieces</h2></legend>
          <p id="pieces-help" className="section-description">Classic follows your theme colours. The other sets keep their own art.</p>
          <div className="piece-options">
            {pieceSets.map(set => <label key={set.id} className="piece-option">
              <input type="radio" name="pieces" value={set.id} checked={appearance.pieces === set.id}
                aria-label={`${set.name} pieces`} aria-describedby={`pieces-${set.id}-help`}
                onChange={() => update({ pieces: set.id })} />
              <span className="piece-sample" aria-hidden="true">
                {sampleRow.map((piece, index) => <span key={piece} className={index % 2 ? "is-dark" : "is-light"}>
                  <Piece piece={piece} set={set.id} /></span>)}
              </span>
              <span className="piece-text">
                <span className="option-name">{set.name}</span>
                <span className="option-description" id={`pieces-${set.id}-help`}>{set.author} · {set.license}</span>
              </span>
              <span className="radio-mark" aria-hidden="true" />
            </label>)}
          </div>
          {/* Each row already names the artist and licence, so this line only carries the links. */}
          <p className="piece-credits">
            Licences: {licensed.map((set, index) => <span key={set.id}>
              {index > 0 && ", "}<a className="text-link" href={set.licenseUrl ?? undefined}
                target="_blank" rel="noreferrer">{set.license}</a>
            </span>)}. Full notices: {licensed.map((set, index) => <span key={set.id}>
              {index > 0 && ", "}<a className="text-link" href={`/licenses/pieces-${set.id}.txt`}
                target="_blank" rel="noreferrer">{set.name}</a>
            </span>)}.
          </p>
        </fieldset>

        <fieldset className="appearance-section">
          <legend><h2>Effects</h2></legend>
          <label className="effects-toggle">
            <span className="piece-text">
              <span className="option-name" id="effects-label">Animated effects</span>
              <span className="option-description" id="effects-help">
                Sliding pieces, a glowing selection, shine and moving borders in Gilded and Nitro.
              </span>
            </span>
            <input type="checkbox" role="switch" checked={appearance.effects} aria-labelledby="effects-label" aria-describedby="effects-help"
              onChange={event => update({ effects: event.target.checked })} />
          </label>
          {reducedMotion && appearance.effects && <p className="effects-note" role="status">
            Your device asks for reduced motion, so effects stay still until that setting changes.
          </p>}
        </fieldset>

        <SoundSettings />
      </div>
    </div>
  </div>;
}
