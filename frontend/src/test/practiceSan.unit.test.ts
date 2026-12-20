import { describe, expect, it } from "vitest";
import type { BoardState } from "../api/board";
import { practiceSan } from "../pages/practiceSan";

/** A position from a FEN placement, with the given legal moves; enough for notation. */
function position(placement: string, legal: string[] = [], extra: Partial<BoardState> = {}): BoardState {
  const board = placement.split("/").reverse().flatMap(rank =>
    [...rank].flatMap(char => /\d/.test(char) ? Array<string>(Number(char)).fill(".") : [char]));
  return { fen: placement, board, turn: "w", legal_moves: legal, check: false, ending: null, ...extra };
}
const quiet = position("8/8/8/8/8/8/8/8");

describe("practiceSan", () => {
  it("writes pawn pushes, captures and promotions", () => {
    expect(practiceSan(position("4k3/8/8/8/8/8/4P3/4K3"), "e2e4", quiet)).toBe("e4");
    expect(practiceSan(position("4k3/8/8/3p4/4P3/8/8/4K3"), "e4d5", quiet)).toBe("exd5");
    // En passant: the target square is empty but the pawn changes file.
    expect(practiceSan(position("4k3/8/8/3pP3/8/8/8/4K3"), "e5d6", quiet)).toBe("exd6");
    expect(practiceSan(position("4k3/P7/8/8/8/8/8/4K3"), "a7a8n", quiet)).toBe("a8=N");
  });

  it("writes piece moves, captures, castling, check and mate", () => {
    expect(practiceSan(position("4k3/8/8/8/8/8/8/4K1N1"), "g1f3", quiet)).toBe("Nf3");
    expect(practiceSan(position("4k3/8/8/8/8/5p2/8/4K1N1"), "g1f3", quiet)).toBe("Nxf3");
    expect(practiceSan(position("r3k2r/8/8/8/8/8/8/R3K2R"), "e1g1", quiet)).toBe("O-O");
    expect(practiceSan(position("r3k2r/8/8/8/8/8/8/R3K2R"), "e1c1", quiet)).toBe("O-O-O");
    expect(practiceSan(position("4k3/8/8/8/8/8/8/R3K3"), "a1a8", { ...quiet, check: true })).toBe("Ra8+");
    expect(practiceSan(position("rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR"), "d8h4",
      { ...quiet, check: true, ending: "checkmate" })).toBe("Qh4#");
  });

  it("names the file, rank or square when two pieces can reach the target", () => {
    expect(practiceSan(position("4k3/8/8/8/8/8/8/R3K2R", ["a1d1", "h1d1"]), "a1d1", quiet)).toBe("Rad1");
    expect(practiceSan(position("R3k3/8/8/8/8/8/8/R3K3", ["a1a4", "a8a4"]), "a1a4", quiet)).toBe("R1a4");
    expect(practiceSan(position("4k3/8/8/8/Q6Q/8/8/Q3K3", ["a4d4", "h4d4", "a1d4"]), "a4d4", quiet)).toBe("Qa4d4");
    // Only pieces of the same kind count.
    expect(practiceSan(position("4k3/8/8/8/8/8/8/R2QK3", ["a1c1", "d1c1"]), "a1c1", quiet)).toBe("Rc1");
  });
});
