import { Piece } from "./Piece";

/** A small still picture of a position, `color`'s side at the bottom. Decoration: the text beside it says what matters. */
export function BoardThumb({ fen, color }: { fen: string; color: "w" | "b" }) {
  const squares = [...(fen.split(" ")[0] ?? "").replaceAll("/", "")]
    .flatMap(char => /\d/.test(char) ? Array<string>(Number(char)).fill("") : [char]);
  if (color === "b") squares.reverse();
  return <div className="board-thumb" aria-hidden="true">{squares.map((piece, index) =>
    <span key={index} className={`mini-square ${(index + (index >> 3)) % 2 ? "is-dark" : "is-light"}`}>
      {piece && <Piece piece={piece} />}
    </span>)}</div>;
}
