import { describe, expect, it } from "vitest";
import { material, materialLabel } from "../chess/material";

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

describe("materialLabel", () => {
  it("names the pieces taken and the lead in words", () => {
    expect(materialLabel({ captured: ["p", "p", "r"], lead: 4 })).toBe("Captured 2 pawns, 1 rook. Up 4");
    expect(materialLabel({ captured: ["N"], lead: 0 })).toBe("Captured 1 knight");
    expect(materialLabel({ captured: [], lead: 0 })).toBe("No captures");
  });
});
