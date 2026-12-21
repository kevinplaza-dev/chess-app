import { useEffect, useRef } from "react";

/**
 * The live move table for game and watch rooms: numbered pairs, White left and Black right (see game.css).
 * Each item keeps its "White: e4" text for assistive tech; the side name is visually hidden.
 */
export function MoveList({ moves }: { moves: { san: string }[] | undefined }) {
  const list = useRef<HTMLOListElement>(null);
  const count = moves?.length ?? 0;
  // Keep the newest move in view inside the list without scrolling the page.
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [count]);
  return <section className="move-panel" aria-labelledby="moves-title">
    <h2 id="moves-title">Moves</h2>
    {count === 0 && moves && <p className="board-hint">No moves yet. White starts.</p>}
    <ol ref={list} className="game-moves" aria-label="Move history">{moves?.map((move, index) =>
      <li key={index}><span className="visually-hidden">{index % 2 === 0 ? "White" : "Black"}: </span>{move.san}</li>)}</ol>
  </section>;
}
