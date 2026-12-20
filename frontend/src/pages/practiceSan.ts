import type { BoardState } from "../api/board";

const FILES = "abcdefgh";
const index = (square: string) => FILES.indexOf(square[0] ?? "") + (Number(square[1]) - 1) * 8;

/**
 * Standard algebraic notation for a practice move, from the position before it (its legal moves give
 * disambiguation) and the position after it (check and mate). The server only speaks UCI.
 */
export function practiceSan(before: BoardState, uci: string, after: BoardState): string {
  const from = uci.slice(0, 2), to = uci.slice(2, 4), promotion = uci[4];
  const piece = before.board[index(from)] ?? ".";
  const type = piece.toUpperCase();
  const suffix = after.ending === "checkmate" ? "#" : after.check ? "+" : "";
  if (type === "K" && Math.abs(FILES.indexOf(from[0]!) - FILES.indexOf(to[0]!)) === 2) return (to[0] === "g" ? "O-O" : "O-O-O") + suffix;
  const capture = before.board[index(to)] !== "." || (type === "P" && from[0] !== to[0]);
  if (type === "P") return `${capture ? `${from[0]}x` : ""}${to}${promotion ? `=${promotion.toUpperCase()}` : ""}${suffix}`;
  const rivals = [...new Set(before.legal_moves
    .filter(move => move.slice(2, 4) === to && move.slice(0, 2) !== from && before.board[index(move.slice(0, 2))] === piece)
    .map(move => move.slice(0, 2)))];
  const sameFile = rivals.some(square => square[0] === from[0]);
  const sameRank = rivals.some(square => square[1] === from[1]);
  const hint = rivals.length === 0 ? "" : !sameFile ? from[0] : !sameRank ? from[1] : from;
  return `${type}${hint}${capture ? "x" : ""}${to}${suffix}`;
}
