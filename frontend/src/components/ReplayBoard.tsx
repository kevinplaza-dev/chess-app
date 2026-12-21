import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { replayPosition, type Replay } from "../api/history";
import { materialFromMoves } from "../chess/material";
import { resultHeading } from "../types/api";
import { Chessboard } from "./Chessboard";
import { CapturedPieces } from "./Piece";

const ROSTER = ["Event", "Site", "Date", "Round", "White", "Black", "Result"];
/** PGN order: the Seven Tag Roster first, then any other tags (the stored JSON object loses tag order). */
function headerEntries(headers: Record<string, string>) {
  const rank = (name: string) => { const index = ROSTER.indexOf(name); return index < 0 ? ROSTER.length : index; };
  return Object.entries(headers).sort(([a], [b]) => rank(a) - rank(b));
}

/** `backLink` is the way out (a link to the game list); it sits at the end of the title row. */
export function ReplayBoard({ game, backLink }: { game: Replay; backLink?: ReactNode }) {
  const [ply, setPly] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const moveList = useRef<HTMLOListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const focusedControl = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const current = game.moves[ply - 1];
  const fen = current?.fen_after ?? game.initial_fen;
  const initial = game.initial_fen.split(" ");
  const blackFirst = initial[1] === "b";
  const startNumber = Number(initial[5]);
  /** Score-sheet number of the move at `index`: "3." for White, "3..." for Black. */
  const moveNumber = (index: number) => {
    const half = index + Number(blackFirst);
    return `${startNumber + Math.floor(half / 2)}${half % 2 ? "..." : "."}`;
  };
  const moveLabel = (index: number) => `${moveNumber(index)} ${game.moves[index]?.san ?? ""}`;
  function select(value: number) {
    // A disabled button can lose focus as soon as React updates the DOM.
    focusedControl.current = controls.current?.querySelector<HTMLButtonElement>("button:focus") ?? null;
    setPly(Math.max(0, Math.min(game.moves.length, value)));
  }
  useLayoutEffect(() => {
    const previous = focusedControl.current;
    if (previous?.disabled && (document.activeElement === previous || document.activeElement === document.body)) {
      (ply === 0 ? next : back).current?.focus();
    }
  }, [ply]);
  useEffect(() => {
    const selected = moveList.current?.querySelector<HTMLElement>('[aria-current="step"]');
    if (selected && moveList.current) {
      const list = moveList.current;
      if (selected.offsetTop < list.scrollTop) list.scrollTop = selected.offsetTop;
      else if (selected.offsetTop + selected.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = selected.offsetTop + selected.offsetHeight - list.clientHeight;
    }
  }, [ply]);
  function keyboard(event: KeyboardEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest(".chessboard, textarea")) return;
    const target = event.key === "ArrowLeft" ? ply - 1 : event.key === "ArrowRight" ? ply + 1 :
      event.key === "Home" ? 0 : event.key === "End" ? game.moves.length : null;
    if (target !== null) { event.preventDefault(); select(target); }
  }
  function download() {
    setDownloadError(null);
    try {
      const url = URL.createObjectURL(new Blob([game.pgn], { type: "application/x-chess-pgn;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url; link.download = `chess-room-${game.id}.pgn`;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setDownloadError("Could not download the PGN. Try again."); }
  }
  const outcome = game.termination === "aborted" ? "Aborted"
    : game.result === "*" ? "Unfinished"
    : resultHeading(game.result, game.termination);
  // Each side's result once the game has one; the outcome line above the board says how it ended.
  const points = (side: "White" | "Black") => game.result === "1/2-1/2" ? "Draw" : game.result === "*" ? null
    : (game.result === "1-0") === (side === "White") ? "Won" : "Lost";
  const position = replayPosition(fen);
  // Captures count from the game's own start, so set-up and odds games show them too.
  const taken = materialFromMoves(replayPosition(game.initial_fen).board, game.moves.slice(0, ply).map(move => move.uci), position.board);
  const seat = (side: "White" | "Black") => {
    const score = points(side);
    return <div className="player-strip">
      <span className={`player-disc ${side === "White" ? "white-disc" : "black-disc"}`} aria-hidden="true" />
      <span className="player-info"><span className="replay-player"><span className="player-name">{game.headers[side] ?? "?"}</span>
        {game.headers[`${side}Elo`] && <span className="player-rating">{game.headers[`${side}Elo`]}</span>}</span>
        <CapturedPieces material={taken[side === "White" ? "w" : "b"]} /></span>
      {score && <span className={`replay-score${score === "Won" ? " won" : ""}`} aria-hidden="true">{score}</span>}</div>;
  };
  return <section className="replay" aria-label="Game replay" onKeyDown={keyboard}>
    <div className="replay-heading">
      <div className="replay-title"><h1 ref={heading} tabIndex={-1}>{game.headers.White ?? "?"} <span>vs</span> {game.headers.Black ?? "?"}</h1>
        <span className="replay-meta">{game.result}{game.source === "import" && " · Imported, unrated"}</span></div>
      {backLink}
    </div>
    <p className="replay-outcome">{outcome}</p>
    <div className="replay-layout"><div className="board-column">
      {seat(flipped ? "White" : "Black")}
      <Chessboard state={position} flipped={flipped} busy={false} readOnly describedBy="replay-help" lastMove={current?.uci ?? null} onMove={() => {}} />
      {seat(flipped ? "Black" : "White")}
    </div><aside className="replay-sidebar">
      {/* The stepper heads the rail: beside the board on desktop, straight under it on phones. */}
      <div className="replay-stepper">
        <div ref={controls} className="replay-controls" role="group" aria-label="Replay controls">
          <button className="button-quiet" disabled={ply === 0} onClick={() => select(0)} aria-label="First position">First</button>
          <button ref={back} className="button-quiet" disabled={ply === 0} onClick={() => select(ply - 1)} aria-label="Back one move">Back</button>
          <button ref={next} className="button-quiet" disabled={ply === game.moves.length} onClick={() => select(ply + 1)} aria-label="Next move">Next</button>
          <button className="button-quiet" disabled={ply === game.moves.length} onClick={() => select(game.moves.length)} aria-label="Last position">Last</button>
        </div>
        <p className="replay-position" role="status">{ply === 0 ? "Starting position" : `After ${moveLabel(ply - 1)}${ply === game.moves.length ? " · final position" : ""}`}</p>
      </div>
      <div className="board-actions replay-actions"><button className="button-quiet" onClick={() => setFlipped(value => !value)}>Flip board</button>
        <button className="button-quiet" onClick={download}>Download PGN</button></div>
      {downloadError && <p role="alert" className="error-banner">{downloadError}</p>}
      <section className="replay-move-panel" aria-labelledby="replay-moves-title">
        <h2 id="replay-moves-title">Moves</h2>
        {game.moves.length === 0 ? <p className="board-hint">No moves were recorded.</p> :
        <ol ref={moveList} className="move-table" aria-label="Recorded moves">{game.moves.map((move, index) => {
          const half = index + Number(blackFirst);
          const label = moveNumber(index);
          return <li key={index} style={index === 0 && blackFirst ? { gridColumn: 2 } : undefined}><button className="replay-move" aria-current={ply === index + 1 ? "step" : undefined}
            aria-label={`Go to move ${label} ${move.san}`} onClick={() => select(index + 1)}>
            {/* Score-sheet style: black's number is implied by the white move beside it. */}
            <span className={half % 2 && index !== 0 ? "visually-hidden" : "move-number"}>{label}</span> {move.san}</button></li>;
        })}</ol>}
      </section>
      <details className="replay-details"><summary>Game details</summary><dl>{headerEntries(game.headers).map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
        <label htmlFor="replay-fen">Current FEN</label><textarea className="field" id="replay-fen" readOnly value={fen} rows={3} /></details>
      <p id="replay-help" className="board-hint">Left and Right step through moves; Home and End jump to the start or end.</p>
    </aside></div>
  </section>;
}
