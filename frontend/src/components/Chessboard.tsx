import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { squareName, type BoardState } from "../api/board";
import { useAppearance } from "../appearance/AppearanceProvider";
import { motionAllowed } from "../appearance/appearance";
import { Piece } from "./Piece";

const squareIndex = (name: string) => (Number(name[1]) - 1) * 8 + name.charCodeAt(0) - 97;
const names: Record<string, string> = { p: "pawn", r: "rook", n: "knight", b: "bishop", q: "queen", k: "king" };
type Props = {
  state: BoardState; flipped: boolean; busy: boolean; lastMove: string | null;
  onMove: (move: string) => void;
  readOnly?: boolean;
  busyMessage?: string;
  /** Id of the caller's help text that describes how to use the board. */
  describedBy?: string;
};

export function Chessboard({ state, flipped, busy, lastMove, onMove, readOnly = false, busyMessage, describedBy }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const [promotion, setPromotion] = useState<string[]>([]);
  const [focus, setFocus] = useState("e2");
  const [drag, setDrag] = useState<{ source: string; x: number; y: number; piece: string } | null>(null);
  const origin = useRef<{ source: string; x: number; y: number; piece: string } | null>(null);
  const moved = useRef(false);
  const board = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const { appearance } = useAppearance();
  const dropped = useRef<string | null>(null);
  const shownMove = useRef(lastMove);
  const shownBoard = useRef(state.board);
  useEffect(() => { setSelected(null); setPromotion([]); setDrag(null); origin.current = null; }, [state.fen]);
  // Effects: slide the piece that just moved from its old square. A piece the
  // player dragged is already where it belongs, so it does not slide again.
  // After an undo, lastMove names an older move whose piece was not on its
  // source square a moment ago, so nothing slides.
  useLayoutEffect(() => {
    const move = lastMove;
    const before = shownBoard.current;
    shownBoard.current = state.board;
    if (move === shownMove.current) return;
    shownMove.current = move;
    const target = move?.slice(2, 4);
    const was = move ? before[squareIndex(move.slice(0, 2))] : undefined;
    const justMoved = !!move && (was === state.board[squareIndex(move.slice(2, 4))] || (move.length === 5 && was?.toLowerCase() === "p"));
    if (!move || !justMoved || readOnly || dropped.current === target || !motionAllowed(appearance)) { dropped.current = null; return; }
    const from = board.current?.querySelector(`[data-square="${move.slice(0, 2)}"]`);
    const to = board.current?.querySelector(`[data-square="${target}"]`);
    const piece = to?.querySelector<HTMLElement>(".piece");
    if (!from || !to || typeof piece?.animate !== "function") return;
    const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
    piece.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: "none" }],
      { duration: 220, easing: "cubic-bezier(.2, .8, .2, 1)" });
  }, [lastMove, state.fen, readOnly, appearance]);
  const locked = readOnly || busy || state.ending !== null;
  // The game can end, or the connection drop, while a piece is being chosen: the choice no longer counts.
  useEffect(() => { if (locked) setPromotion([]); }, [locked]);
  // Opened after render, so focus lands on the first piece and not on Cancel.
  useEffect(() => {
    if (promotion.length) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [promotion]);
  const squares = Array.from({ length: 64 }, (_, i) => flipped
    ? (Math.floor(i / 8) * 8 + 7 - i % 8) : ((7 - Math.floor(i / 8)) * 8 + i % 8));
  const legal = state.legal_moves.filter(move => move.slice(0, 2) === selected);
  const count = new Set(legal.map(m => m.slice(2, 4))).size;

  function attempt(source: string, target: string): boolean {
    const choices = state.legal_moves.filter(move => move.startsWith(source + target));
    if (!choices.length || locked) return false;
    if (choices.length > 1) {
      setPromotion(choices);
    } else if (choices[0]) {
      setSelected(null);
      onMove(choices[0]);
    }
    return true;
  }
  function select(name: string) {
    if (locked) return;
    dropped.current = null;
    if (selected && attempt(selected, name)) return;
    setSelected(selected === name ? null : state.legal_moves.some(m => m.startsWith(name)) ? name : null);
  }
  function keyboard(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    moved.current = false;
    if (event.key === "Escape") { setSelected(null); return; }
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = index + step;
    if (next < 0 || next >= 64 || (Math.abs(step) === 1 && Math.floor(next / 8) !== Math.floor(index / 8))) return;
    const square = squares[next];
    if (square === undefined) return;
    board.current?.querySelector<HTMLButtonElement>(`[data-square="${squareName(square)}"]`)?.focus();
  }
  function start(event: PointerEvent<HTMLButtonElement>, name: string, piece: string) {
    moved.current = false;
    if (locked || event.isPrimary === false || event.button !== 0 || !state.legal_moves.some(m => m.startsWith(name))) return;
    origin.current = { source: name, x: event.clientX, y: event.clientY, piece };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moving(event: PointerEvent<HTMLButtonElement>) {
    const from = origin.current;
    if (!from) return;
    if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > 5) moved.current = true;
    if (moved.current) { setSelected(from.source); setDrag({ ...from, x: event.clientX, y: event.clientY }); }
  }
  function finish(event: PointerEvent<HTMLButtonElement>) {
    const from = origin.current;
    origin.current = null;
    setDrag(null);
    if (!from || !moved.current) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-square]");
    if (target && board.current?.contains(target) && target.dataset.square && attempt(from.source, target.dataset.square))
      dropped.current = target.dataset.square;
  }
  function cancelPromotion() { dropped.current = null; setPromotion([]); }

  return <>
    <div className="chessboard" ref={board} role="group" aria-label="Chessboard" aria-busy={busy}
      aria-describedby={describedBy}>
      {squares.map((square, index) => {
        const name = squareName(square);
        const piece = state.board[square] ?? ".";
        const white = piece !== "." && piece === piece.toUpperCase();
        const destination = legal.some(move => move.slice(2, 4) === name);
        const check = state.check && piece === (state.turn === "w" ? "K" : "k");
        const last = lastMove?.slice(0, 2) === name || lastMove?.slice(2, 4) === name;
        return <button key={name} type="button" data-square={name} tabIndex={focus === name ? 0 : -1}
          aria-label={`${name}, ${piece === "." ? "empty" : `${white ? "White" : "Black"} ${names[piece.toLowerCase()]}`}${destination ? ", legal destination" : ""}${check ? ", in check" : ""}`}
          aria-pressed={selected === name} aria-disabled={locked}
          className={`square ${(Math.floor(square / 8) + square % 8) % 2 ? "light" : "dark"}${selected === name ? " selected" : ""}${last ? " last" : ""}${check ? " checked" : ""}`}
          onFocus={() => setFocus(name)} onKeyDown={event => keyboard(event, index)}
          onClick={() => { if (moved.current) { moved.current = false; return; } select(name); }}
          onPointerDown={event => start(event, name, piece)} onPointerMove={moving} onPointerUp={finish}
          onPointerCancel={() => { origin.current = null; moved.current = false; setDrag(null); }}
          onLostPointerCapture={() => { origin.current = null; setDrag(null); }}>
          {index % 8 === 0 && <span className="rank" aria-hidden="true">{name[1]}</span>}
          {index >= 56 && <span className="file" aria-hidden="true">{name[0]}</span>}
          {piece !== "." && <span aria-hidden="true" className={`piece${drag?.source === name ? " dragging" : ""}`}><Piece piece={piece} /></span>}
          {destination && <span aria-hidden="true" className={piece === "." ? "move-dot" : "capture-ring"} />}
        </button>;
      })}
    </div>
    {drag && <span aria-hidden="true" className="drag-piece piece"
      style={{ left: drag.x, top: drag.y }}><Piece piece={drag.piece} /></span>}
    {state.ending === null && <p className="board-selection" role="status">
      {busy && busyMessage ? busyMessage : selected ? `${selected} selected. ${count} legal destination${count === 1 ? "" : "s"}.` : "Select a piece to see its legal moves."}
    </p>}
    <dialog ref={dialog} className="promotion-dialog" aria-labelledby="promotion-title" onCancel={cancelPromotion}>
      <h2 id="promotion-title">Promote your pawn</h2>
      <div className="promotion-options">{promotion.map(move => <button key={move} className="button-quiet"
        onClick={() => { setPromotion([]); setSelected(null); onMove(move); }}>{names[move[4] ?? "q"]}</button>)}</div>
      <button className="button-quiet" onClick={cancelPromotion}>Cancel</button>
    </dialog>
  </>;
}
