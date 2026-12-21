// Captured pieces and material lead. From the moves when we have them (so a promoted queen that is taken counts
// as a queen), otherwise from the current position counted against the start.
const VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const STANDARD: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const ORDER = ["p", "n", "b", "r", "q"] as const;
const NAMES: Record<string, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen" };

/** What one side has taken (the opponent's pieces, in their own case) and how far ahead it is (0 unless ahead). */
export type Material = { captured: string[]; lead: number };

const typeCounts = (board: string[], white: boolean) => Object.fromEntries(ORDER.map(type =>
  [type, board.filter(piece => piece === (white ? type.toUpperCase() : type)).length])) as Record<string, number>;

function side(board: string[], white: boolean, startBoard?: string[]) {
  const START = startBoard ? typeCounts(startBoard, white) : STANDARD;
  const counts = typeCounts(board, white);
  // A piece beyond the starting count came from a promoted pawn, so that pawn was not captured.
  const promoted = ORDER.slice(1).reduce((sum, type) => sum + Math.max(0, counts[type]! - START[type]!), 0);
  const missing = Object.fromEntries(ORDER.map(type => [type,
    Math.max(0, START[type]! - counts[type]! - (type === "p" ? promoted : 0))])) as Record<string, number>;
  const value = ORDER.reduce((sum, type) => sum + counts[type]! * VALUES[type]!, 0);
  return { missing, value };
}

const takenFrom = (missing: Record<string, number>, white: boolean) =>
  ORDER.flatMap(type => Array<string>(missing[type]!).fill(white ? type.toUpperCase() : type));

const byOrder = (pieces: string[]) => ORDER.flatMap(type => pieces.filter(piece => piece.toLowerCase() === type));

/** `board` is the server's 64-square array ("." for empty); `start` the position the game began from (default: the standard start). */
export function material(board: string[], start?: string[]): { w: Material; b: Material } {
  const white = side(board, true, start), black = side(board, false, start);
  const diff = white.value - black.value;
  return {
    w: { captured: takenFrom(black.missing, false), lead: Math.max(0, diff) },
    b: { captured: takenFrom(white.missing, true), lead: Math.max(0, -diff) },
  };
}

/** The standard start as the server's 64-square array, a1 first. */
export const START_BOARD = [..."RNBQKBNR", ..."P".repeat(8), ...".".repeat(32), ..."p".repeat(8), ..."rnbqkbnr"];

const index = (square: string) => (square.charCodeAt(1) - 49) * 8 + square.charCodeAt(0) - 97;

/** Plays UCI moves on a 64-square array: castling moves the rook, en passant removes the pawn, promotion swaps the
 *  piece. Returns the final board and every piece taken, in order, or null if a move starts on an empty square. */
export function playMoves(start: string[], moves: readonly string[]): { board: string[]; taken: string[] } | null {
  const board = [...start];
  const taken: string[] = [];
  for (const uci of moves) {
    const from = index(uci.slice(0, 2)), to = index(uci.slice(2, 4));
    const piece = board[from];
    if (!piece || piece === ".") return null;
    const pawn = piece.toLowerCase() === "p", white = piece === piece.toUpperCase();
    if (board[to] !== ".") taken.push(board[to]!);
    else if (pawn && from % 8 !== to % 8) {
      // A pawn moving diagonally to an empty square takes en passant: the pawn beside it, on the starting rank.
      const passed = to - (white ? 8 : -8);
      taken.push(board[passed]!); board[passed] = ".";
    }
    if (piece.toLowerCase() === "k" && Math.abs(to - from) === 2) {
      const [rookFrom, rookTo] = to > from ? [from + 3, from + 1] : [from - 4, from - 1];
      board[rookTo] = board[rookFrom]!; board[rookFrom] = ".";
    }
    board[to] = uci[4] ? (white ? uci[4].toUpperCase() : uci[4].toLowerCase()) : piece;
    board[from] = ".";
  }
  return { board, taken };
}

/** Captures from the moves played since `start`, with the lead from `board`. If the moves don't lead to `board`
 *  (an unknown start, say), falls back to counting the position. */
export function materialFromMoves(start: string[], moves: readonly string[], board: string[]): { w: Material; b: Material } {
  const played = playMoves(start, moves);
  const counted = material(board, start);
  if (!played || played.board.join("") !== board.join("")) return counted;
  const white = played.taken.filter(piece => piece === piece.toLowerCase());
  return {
    w: { captured: byOrder(white), lead: counted.w.lead },
    b: { captured: byOrder(played.taken.filter(piece => piece !== piece.toLowerCase())), lead: counted.b.lead },
  };
}

/** The same facts in words, for screen readers. */
export function materialLabel({ captured, lead }: Material): string {
  const parts = ORDER.map(type => [type, captured.filter(piece => piece.toLowerCase() === type).length] as const)
    .filter(([, n]) => n > 0).map(([type, n]) => `${n} ${NAMES[type]}${n > 1 ? "s" : ""}`);
  const taken = parts.length ? `Captured ${parts.join(", ")}` : "No captures";
  return lead > 0 ? `${taken}. Up ${lead}` : taken;
}
