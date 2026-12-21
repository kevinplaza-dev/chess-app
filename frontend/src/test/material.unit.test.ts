import { describe, expect, it } from "vitest";
import { START_BOARD, material, materialFromMoves, materialLabel, playMoves } from "../chess/material";

/** A 64-square board (a1 first, as the server sends it) from a FEN placement. */
function board(placement: string): string[] {
  const ranks = placement.split("/").reverse();
  return ranks.flatMap(rank => [...rank].flatMap(c => /\d/.test(c) ? Array<string>(Number(c)).fill(".") : [c]));
}
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

describe("material", () => {
  it("is level with nothing captured at the start", () => {
    expect(material(board(START))).toEqual({ w: { captured: [], lead: 0 }, b: { captured: [], lead: 0 } });
  });

  it("lists what each side took, pawns first, and the lead on the side ahead", () => {
    // White is missing a knight; Black is missing two pawns and a rook.
    const result = material(board("1nbqkbnr/pp1pp1pp/8/8/8/8/PPPPPPPP/R1BQKBNR"));
    expect(result.w).toEqual({ captured: ["p", "p", "r"], lead: 4 });
    expect(result.b).toEqual({ captured: ["N"], lead: 0 });
  });

  it("counts a promoted pawn as gone, not a captured queen", () => {
    // White promoted a pawn (7 pawns, 2 queens); Black lost its queen.
    const result = material(board("rnb1kbnr/pppppppp/8/8/8/Q7/PPPPPPP1/RNBQKBNR"));
    expect(result.b.captured).toEqual([]);
    expect(result.w.captured).toEqual(["q"]);
    // White: 39 - 1 pawn + 9 for the new queen; Black: 39 - 9.
    expect(result.w.lead).toBe(17);
    expect(result.b.lead).toBe(0);
  });

  it("shows the lead for Black when Black is ahead", () => {
    const result = material(board("rnbqkbnr/pppppppp/8/8/8/8/8/RNBQKBNR"));
    expect(result.b).toEqual({ captured: ["P", "P", "P", "P", "P", "P", "P", "P"], lead: 8 });
    expect(result.w.lead).toBe(0);
  });
});

describe("material from a set-up start", () => {
  it("counts missing pieces against the start it is given", () => {
    // Queen odds: White began without a queen, so nothing is missing for White.
    const odds = board("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR");
    expect(material(odds, odds)).toEqual({ w: { captured: [], lead: 0 }, b: { captured: [], lead: 9 } });
  });
});

describe("playMoves", () => {
  it("starts from the standard position", () => { expect(START_BOARD).toEqual(board(START)); });

  it("plays plain moves, captures, castling, en passant and promotion on the 64-square array", () => {
    expect(playMoves(board(START), ["e2e4", "a7a6", "e4e5", "d7d5", "e5d6"]))
      .toEqual({ board: board("rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR"), taken: ["p"] });
    expect(playMoves(board("r3k3/8/8/8/8/8/8/4K2R"), ["e1g1", "e8c8"]))
      .toEqual({ board: board("2kr4/8/8/8/8/8/8/5RK1"), taken: [] });
    expect(playMoves(board("4k3/P7/8/8/8/8/7p/4K3"), ["a7a8q", "h2h1n"]))
      .toEqual({ board: board("Q3k3/8/8/8/8/8/8/4K2n"), taken: [] });
  });

  it("gives up (null) on a move from an empty square", () => {
    expect(playMoves(board(START), ["e3e4"])).toBeNull();
  });
});

describe("materialFromMoves", () => {
  it("shows a promoted queen taken as a queen, not a pawn", () => {
    const start = board("r3k3/1P6/8/8/8/8/8/4K3");
    const now = board("1r2k3/8/8/8/8/8/8/4K3");
    expect(materialFromMoves(start, ["b7b8q", "a8b8"], now)).toEqual({ w: { captured: [], lead: 0 }, b: { captured: ["Q"], lead: 5 } });
    // From the position alone the queen reads as a pawn.
    expect(material(now, start).b.captured).toEqual(["P"]);
  });

  it("lists captures pawns first, whatever order they were taken in", () => {
    const start = board("4k3/8/8/8/3q1p2/4P3/8/4K2R");
    expect(materialFromMoves(start, ["e3d4", "e8d8", "d4d5", "d8c8", "h1f1", "c8b8", "f1f4"], board("1k6/8/8/3P4/5R2/8/8/4K3")).w.captured)
      .toEqual(["p", "q"]);
  });

  it("falls back to the position when the moves do not lead to it", () => {
    const now = board("rnbqkbnr/pppppppp/8/8/8/8/8/RNBQKBNR");
    expect(materialFromMoves(board(START), ["e2e4"], now)).toEqual(material(now));
  });
});

describe("materialLabel", () => {
  it("names the pieces taken and the lead in words", () => {
    expect(materialLabel({ captured: ["p", "p", "r"], lead: 4 })).toBe("Captured 2 pawns, 1 rook. Up 4");
    expect(materialLabel({ captured: ["N"], lead: 0 })).toBe("Captured 1 knight");
    expect(materialLabel({ captured: [], lead: 0 })).toBe("No captures");
  });
});
