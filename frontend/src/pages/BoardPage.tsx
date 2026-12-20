import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { loadPosition, START_FEN, type BoardState } from "../api/board";
import { Chessboard } from "../components/Chessboard";
import { errorMessage } from "../auth/session";
import "../practice.css";

type Entry = { state: BoardState; move: string | null };
const draws: Record<string, string> = {
  stalemate: "Draw by stalemate", insufficient_material: "Draw by insufficient material",
  fifty_move: "Draw by the fifty-move rule", seventy_five_move: "Draw by the seventy-five-move rule",
  repetition: "Draw by repetition", threefold_repetition: "Draw by repetition", fivefold_repetition: "Draw by repetition",
};

export function BoardPage() {
  const [history, setHistory] = useState<Entry[]>([]);
  // Busy from the first render: the first position is requested on mount.
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [fen, setFen] = useState(START_FEN);
  const sequence = useRef(0);
  const pending = useRef(false);
  const entry = history.at(-1);

  async function update(position: string, move?: string) {
    if (pending.current) return;
    pending.current = true;
    const id = ++sequence.current;
    setBusy(true); setError(null);
    try {
      const state = await loadPosition(position, move);
      if (id !== sequence.current) return;
      const next = { state, move: move ?? null };
      setHistory(previous => move ? [...previous, next] : [next]);
      setFen(state.fen);
    } catch (failure: unknown) {
      if (id === sequence.current) setError(errorMessage(failure));
    } finally {
      if (id === sequence.current) { setBusy(false); pending.current = false; }
    }
  }
  useEffect(() => {
    void update(START_FEN);
    return () => { sequence.current++; pending.current = false; };
  }, []);
  const state = entry?.state;
  const turn = state?.turn === "b" ? "Black" : "White";
  const status = state?.ending === "checkmate"
    ? `${state.turn === "w" ? "Black" : "White"} wins by checkmate`
    : state?.ending ? draws[state.ending] ?? `Draw by ${state.ending.replaceAll("_", " ")}`
    : `${turn} to move${state?.check ? ", in check" : ""}`;
  return <section className="practice practice-board page-width">
    <div className="practice-heading"><h1 tabIndex={-1}>Practice board</h1><span className="practice-label">Unrated · not saved</span></div>
    <div className="board-toolbar">
      <div role="status"><h2 className="turn-status">{busy ? "Checking position…" : state ? status : "Board unavailable"}</h2></div>
      <div className="board-actions"><button className="button-quiet" disabled={busy || history.length < 2} onClick={() => { const previous = history.at(-2); if (previous) { setHistory(history.slice(0, -1)); setFen(previous.state.fen); } }}>Undo move</button>
        <button className="button-quiet" disabled={busy} onClick={() => setFlipped(!flipped)}>Flip board</button>
        <button className="button-quiet" disabled={busy} onClick={() => { void update(START_FEN); }}>Reset board</button></div>
    </div>
    <div className="practice-layout"><div className="board-column">
      <div className="player-strip"><span className={`player-disc ${flipped ? "white-disc" : "black-disc"}`} />{flipped ? "White" : "Black"}</div>
      {state ? <Chessboard state={state} flipped={flipped} busy={busy} lastMove={entry.move} describedBy="board-help"
        onMove={move => { void update(state.fen, move); }} /> : <div className="board-loading" role="status">{busy ? "Preparing your board…" : "The board didn’t load. Use Reload position to try again."}</div>}
      <div className="player-strip"><span className={`player-disc ${flipped ? "black-disc" : "white-disc"}`} />{flipped ? "Black" : "White"}</div>
    </div><aside className="board-sidebar">
      <p id="board-help">Play both sides. Drag a piece, or tap it and then a square. Keyboard: arrow keys move, Enter selects, Escape clears.</p>
      {error && <div className="error-banner" role="alert"><p>{error}</p><button className="button-quiet" disabled={busy} onClick={() => { void update(state?.fen ?? START_FEN); }}>Reload position</button></div>}
      <div className="practice-note"><p>Refreshing the page resets the board. Draws by repetition aren’t detected.</p>
        <p>For clocks, ratings and opponents, go to <Link to="/play">Play</Link>.</p></div>
      <details className="position-tools"><summary>Set up a position</summary><form onSubmit={event => { event.preventDefault(); void update(fen); }}>
        <label htmlFor="fen">FEN</label><textarea className="field" id="fen" value={fen} onChange={event => setFen(event.target.value)} maxLength={120} required disabled={busy} spellCheck={false} />
        <button className="button-quiet" disabled={busy}>Load position</button></form></details>
    </aside></div>
  </section>;
}
