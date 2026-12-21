import { useAppearance } from "../appearance/AppearanceProvider";
import type { PieceSetId } from "../appearance/appearance";
import { materialLabel, type Material } from "../chess/material";

// Original vector artwork: same geometry on every browser, with no emoji fallback.
export const piecePaths: Record<string, string> = {
  "p": "M18 17a6 6 0 1 0 12 0a6 6 0 1 0-12 0M20 23h8l3 12H17z",
  "r": "M14 10h5v5h3v-5h4v5h3v-5h5v12l-5 3 2 10H17l2-10-5-3z",
  "n": "M16 35l1-8 9-7-8 1-5-4 5-8 6-3 2 5c9 4 9 15 7 24zM22 14h2",
  "b": "M24 6c-3 4-9 8-9 13 0 5 4 7 9 7s9-2 9-7c0-5-6-9-9-13zM25 12l-5 8M21 26h6l4 9H17z",
  "q": "M12 15l5 20h14l5-20-8 8-4-12-4 12zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0M21 8a3 3 0 1 0 6 0a3 3 0 1 0-6 0M33 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  "k": "M24 17c-14-9-16 8-7 12l1 6h12l1-6c9-4 7-21-7-12z"
};

const BLACK_CROSS = "M24 5v12M20 9h8", WHITE_CROSS = "M24 5v10M20 9h8";

// Third-party sets ship as static SVG files (see assets/pieces/*/ for licences).
const artwork = import.meta.glob<string>("../assets/pieces/*/*.svg", { eager: true, query: "?url", import: "default" });

export function pieceUrl(set: PieceSetId, piece: string): string | undefined {
  const white = piece === piece.toUpperCase();
  return artwork[`../assets/pieces/${set}/${white ? "w" : "b"}${piece.toUpperCase()}.svg`];
}

export function Piece({ piece, set }: { piece: string; set?: PieceSetId }) {
  const { appearance } = useAppearance();
  const chosen = set ?? appearance.pieces;
  const url = chosen === "classic" ? undefined : pieceUrl(chosen, piece);
  if (url) return <img className="piece-art" src={url} alt="" draggable={false} decoding="async" />;
  const white = piece === piece.toUpperCase();
  // Colours come from the active theme's --piece-* tokens.
  return <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false" width="100%" height="100%">
    <g className={white ? "piece-white" : "piece-black"} strokeLinejoin="round" strokeLinecap="round" style={{
        fill: white ? "var(--piece-white-fill)" : "var(--piece-black-fill)",
        stroke: white ? "var(--piece-white-stroke)" : "var(--piece-black-stroke)",
        strokeWidth: "var(--piece-stroke-width)",
      }}>
      {/* The cross is only a line. In the outline colour alone it vanishes: the black king's outline is the light
          square's colour. So the outline goes round a line in the piece's own fill. */}
      {piece === "k" && <path d={BLACK_CROSS} style={{ strokeWidth: 5.4 }} />}
      {piece === "k" && <path d={BLACK_CROSS} style={{ strokeWidth: 2.2, stroke: "var(--piece-black-fill)" }} />}
      {piece === "K" && <path d={WHITE_CROSS} />}
      <path d={piecePaths[piece.toLowerCase()]} />
      <path d="M16 35h16l3 6H13z" />
    </g>
  </svg>;
}

/**
 * One player's captures in the active piece set, grouped by type, with "+N" when that side is ahead.
 * The pieces sit on a tray in a board square colour (white pieces on the dark square, black on the light one),
 * so at this size they keep the contrast the board gives them, on any page colour.
 */
export function CapturedPieces({ material }: { material: Material }) {
  const groups = [...new Set(material.captured)].map(piece => material.captured.filter(taken => taken === piece));
  const white = material.captured[0] === material.captured[0]?.toUpperCase();
  return <span className="material">
    {(groups.length > 0 || material.lead > 0) && <span className="visually-hidden">{materialLabel(material)}</span>}
    {groups.length > 0 && <span className={`material-tray ${white ? "material-white" : "material-black"}`} aria-hidden="true">
      {groups.map(group => <span key={group[0]} className="material-group">
        {group.map((piece, index) => <span key={index} className="material-piece"><Piece piece={piece} /></span>)}
      </span>)}
    </span>}
    {material.lead > 0 && <span className="material-lead" aria-hidden="true">+{material.lead}</span>}
  </span>;
}
