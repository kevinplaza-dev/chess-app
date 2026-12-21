// Captured pieces and material lead, derived from the current position alone.
const VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const START: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const ORDER = ["p", "n", "b", "r", "q"] as const;
const NAMES: Record<string, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen" };

/** What one side has taken (the opponent's pieces, in their own case) and how far ahead it is (0 unless ahead). */
export type Material = { captured: string[]; lead: number };

function side(board: string[], white: boolean) {
  const count = (type: string) => board.filter(piece => piece === (white ? type.toUpperCase() : type)).length;
  const counts = Object.fromEntries(ORDER.map(type => [type, count(type)])) as Record<string, number>;
  // A piece beyond the starting count came from a promoted pawn, so that pawn was not captured.
  const promoted = ORDER.slice(1).reduce((sum, type) => sum + Math.max(0, counts[type]! - START[type]!), 0);
  const missing = Object.fromEntries(ORDER.map(type => [type,
    Math.max(0, START[type]! - counts[type]! - (type === "p" ? promoted : 0))])) as Record<string, number>;
  const value = ORDER.reduce((sum, type) => sum + counts[type]! * VALUES[type]!, 0);
  return { missing, value };
}

const takenFrom = (missing: Record<string, number>, white: boolean) =>
  ORDER.flatMap(type => Array<string>(missing[type]!).fill(white ? type.toUpperCase() : type));

/** `board` is the server's 64-square array ("." for empty). */
export function material(board: string[]): { w: Material; b: Material } {
  const white = side(board, true), black = side(board, false);
  const diff = white.value - black.value;
  return {
    w: { captured: takenFrom(black.missing, false), lead: Math.max(0, diff) },
    b: { captured: takenFrom(white.missing, true), lead: Math.max(0, -diff) },
  };
}

/** The same facts in words, for screen readers. */
export function materialLabel({ captured, lead }: Material): string {
  const parts = ORDER.map(type => [type, captured.filter(piece => piece.toLowerCase() === type).length] as const)
    .filter(([, n]) => n > 0).map(([type, n]) => `${n} ${NAMES[type]}${n > 1 ? "s" : ""}`);
  const taken = parts.length ? `Captured ${parts.join(", ")}` : "No captures";
  return lead > 0 ? `${taken}. Up ${lead}` : taken;
}
