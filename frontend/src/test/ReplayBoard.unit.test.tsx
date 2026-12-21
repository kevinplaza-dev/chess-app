import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import type { Replay } from "../api/history";
import { ReplayBoard } from "../components/ReplayBoard";

const game: Replay = {
  id: "33333333-3333-4333-8333-333333333333", source: "online",
  headers: { White: "Ada", Black: "Grace", WhiteElo: "1500", BlackElo: "1450" },
  initial_fen: START_FEN, result: "1-0", termination: "rules_infraction", pgn: "1. e4 e5 2. Nf3 1-0\n",
  moves: [
    { uci: "e2e4", san: "e4", fen_after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1" },
    { uci: "e7e5", san: "e5", fen_after: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2" },
    { uci: "g1f3", san: "Nf3", fen_after: "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2" },
  ],
};
const control = (name: string) => within(screen.getByRole("group", { name: "Replay controls" })).getByRole("button", { name });
const position = () => screen.getByRole("status");

const capture: Replay = {
  ...game, result: "*", termination: null, pgn: "1. e4 d5 2. exd5 *\n",
  moves: [
    { uci: "e2e4", san: "e4", fen_after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1" },
    { uci: "d7d5", san: "d5", fen_after: "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2" },
    { uci: "e4d5", san: "exd5", fen_after: "rnbqkbnr/ppp1pppp/8/3P4/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2" },
  ],
};

describe("ReplayBoard", () => {
  it("shows what each side has taken at the shown position, as in the game room", () => {
    render(<ReplayBoard game={capture} />);
    expect(screen.queryByText(/^Captured/)).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("region", { name: "Game replay" }), { key: "End" });
    expect(screen.getByText("Captured 1 pawn. Up 1")).toBeInTheDocument();
    expect(document.querySelectorAll(".material-tray")).toHaveLength(1);
    expect(document.querySelector(".material-tray")).toHaveClass("material-black");
  });

  it("counts captures from a set-up start, not the standard one", () => {
    // White began a rook down (odds); Black's d-pawn takes on e4.
    const setUp = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/1NBQKBNR w Kkq - 0 1";
    render(<ReplayBoard game={{ ...game, initial_fen: setUp, result: "*", termination: null, pgn: "*", moves: [
      { uci: "e2e4", san: "e4", fen_after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/1NBQKBNR b Kkq e3 0 1" },
      { uci: "d7d5", san: "d5", fen_after: "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/1NBQKBNR w Kkq d6 0 2" },
      { uci: "b1c3", san: "Nc3", fen_after: "rnbqkbnr/ppp1pppp/8/3p4/4P3/2N5/PPPP1PPP/2BQKBNR b Kkq - 1 2" },
      { uci: "d5e4", san: "dxe4", fen_after: "rnbqkbnr/ppp1pppp/8/8/4p3/2N5/PPPP1PPP/2BQKBNR w Kkq - 0 3" },
    ] }} />);
    fireEvent.keyDown(screen.getByRole("region", { name: "Game replay" }), { key: "End" });
    // Black took a pawn and is up 6: the pawn plus the rook White began without.
    expect(screen.getByText("Captured 1 pawn. Up 6")).toBeInTheDocument();
    expect(screen.getAllByText(/^Captured/)).toHaveLength(1);
  });

  it("keeps each side's captures on its own strip when the board is flipped", async () => {
    render(<ReplayBoard game={capture} />);
    fireEvent.keyDown(screen.getByRole("region", { name: "Game replay" }), { key: "End" });
    const strips = () => [...document.querySelectorAll(".player-strip")];
    expect(strips()[1]).toHaveTextContent("Ada");
    expect(strips()[1]).toHaveTextContent("Captured 1 pawn. Up 1");
    await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
    expect(strips()[0]).toHaveTextContent("Ada");
    expect(strips()[0]).toHaveTextContent("Captured 1 pawn. Up 1");
    expect(strips()[1]).toHaveTextContent("Grace");
    expect(strips()[1]).not.toHaveTextContent("Captured");
  });

  it("shows each side's result as a word, the winner's in the text ink", () => {
    render(<ReplayBoard game={game} />);
    const scores = () => [...document.querySelectorAll(".replay-score")].map(score => score.textContent);
    expect(scores()).toEqual(["Lost", "Won"]);
    expect(document.querySelectorAll(".replay-score")[1]).toHaveClass("won");
    for (const score of document.querySelectorAll(".replay-score")) expect(score).toHaveAttribute("aria-hidden", "true");
  });

  it("summarises the result with the termination and focuses the heading", () => {
    render(<ReplayBoard game={game} />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("Ada vs Grace");
    expect(heading).toHaveFocus();
    expect(screen.getByText("White wins by rules infraction")).toBeInTheDocument();
    expect(screen.getByText("1-0")).toHaveClass("replay-meta");
  });

  it("labels aborted, imported and nameless games", () => {
    render(<ReplayBoard game={{ ...game, headers: {}, source: "import", result: "*", termination: "aborted" }} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("? vs ?");
    expect(screen.getByText("Aborted")).toHaveClass("replay-outcome");
    expect(screen.getByText("* · Imported, unrated")).toBeInTheDocument();
    // No result, so no score boxes on the strips.
    expect(document.querySelector(".replay-score")).toBeNull();
    // Strips show a side disc, never a letter avatar.
    expect(document.querySelector(".avatar")).toBeNull();
  });

  it("disables every control and says so when no moves were recorded", () => {
    render(<ReplayBoard game={{ ...game, moves: [] }} />);
    for (const name of ["First position", "Back one move", "Next move", "Last position"]) expect(control(name)).toBeDisabled();
    expect(screen.getByText("No moves were recorded.")).toBeInTheDocument();
    expect(position()).toHaveTextContent("Starting position");
  });

  it("jumps with Home and End and clamps arrow keys at both ends", () => {
    render(<ReplayBoard game={game} />);
    const replay = screen.getByRole("region", { name: "Game replay" });
    fireEvent.keyDown(replay, { key: "ArrowLeft" });
    expect(position()).toHaveTextContent("Starting position");
    fireEvent.keyDown(replay, { key: "End" });
    expect(position()).toHaveTextContent("After 2. Nf3 · final position");
    fireEvent.keyDown(replay, { key: "ArrowRight" });
    expect(position()).toHaveTextContent("After 2. Nf3 · final position");
    fireEvent.keyDown(replay, { key: "Home" });
    expect(position()).toHaveTextContent("Starting position");
    fireEvent.keyDown(replay, { key: "PageDown" });
    expect(position()).toHaveTextContent("Starting position");
  });

  it("leaves keys inside the board and the FEN box alone", () => {
    render(<ReplayBoard game={game} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Current FEN" }), { key: "End" });
    expect(position()).toHaveTextContent("Starting position");
    fireEvent.keyDown(screen.getByRole("button", { name: "e2, White pawn" }), { key: "End" });
    expect(position()).toHaveTextContent("Starting position");
  });

  it("marks the current move, shows its FEN and highlights it on the board", async () => {
    render(<ReplayBoard game={game} />);
    await userEvent.click(screen.getByRole("button", { name: "Go to move 2. Nf3" }));
    expect(screen.getByRole("button", { name: "Go to move 2. Nf3" })).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("button", { name: "Go to move 1... e5" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("textbox", { name: "Current FEN" })).toHaveValue(game.moves[2]?.fen_after);
    expect(screen.getByRole("button", { name: "f3, White knight" })).toHaveClass("last");
  });

  it("moves focus to Next when Back becomes disabled, and to Back when Next does", async () => {
    render(<ReplayBoard game={game} />);
    await userEvent.click(control("Next move"));
    await userEvent.click(control("Back one move"));
    expect(control("Back one move")).toBeDisabled();
    expect(control("Next move")).toHaveFocus();
    await userEvent.click(control("Last position"));
    expect(control("Back one move")).toHaveFocus();
  });

  it("flips the board and the player strips", async () => {
    render(<ReplayBoard game={game} />);
    const strips = () => [...document.querySelectorAll(".player-strip")].map(strip => strip.textContent);
    // Name, Elo, then the side's result (1-0).
    expect(strips()).toEqual(["Grace1450Lost", "Ada1500Won"]);
    await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
    expect(strips()).toEqual(["Ada1500Won", "Grace1450Lost"]);
    expect(screen.getByRole("group", { name: "Chessboard" }).firstElementChild).toHaveAttribute("data-square", "h1");
  });

  it("lists every header in the details", () => {
    render(<ReplayBoard game={game} />);
    const details = screen.getByText("Game details").closest("details")!;
    expect([...details.querySelectorAll("dt")].map(term => term.textContent)).toEqual(["White", "Black", "WhiteElo", "BlackElo"]);
  });

  it("downloads the PGN as a named file and reports a failure", async () => {
    const create = vi.fn(() => "blob:pgn");
    const revoke = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe(`chess-room-${game.id}.pgn`);
      expect(this.href).toBe("blob:pgn");
    });
    render(<ReplayBoard game={game} />);
    await userEvent.click(screen.getByRole("button", { name: "Download PGN" }));
    expect(click).toHaveBeenCalledTimes(1);
    expect(document.querySelector("a[download]")).toBeNull();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    create.mockImplementation(() => { throw new Error("blocked"); });
    await userEvent.click(screen.getByRole("button", { name: "Download PGN" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not download the PGN. Try again.");
  });
});

describe("ReplayBoard results", () => {
  it.each([
    ["1-0", "abandoned", "White wins. Black left the game"],
    ["1/2-1/2", "abandoned", "Draw. A player left the game"],
    ["1/2-1/2", "fifty_move", "Draw by the fifty-move rule"],
    ["0-1", "timeout", "Black wins on time"],
    ["1-0", null, "White wins"],
    ["*", null, "Unfinished"],
  ] as const)("words %s by %s as the game room does", (result, termination, text) => {
    render(<ReplayBoard game={{ ...game, result, termination }} />);
    expect(screen.getByText(text)).toHaveClass("replay-outcome");
  });

  it("lists game details in PGN order: the Seven Tag Roster, then the other tags", () => {
    render(<ReplayBoard game={{ ...game, headers: { ECO: "C41", Date: "1858.??.??", Site: "Paris", Black: "Duke", Event: "Opera", Round: "?", White: "Morphy", Result: "1-0" } }} />);
    expect([...document.querySelectorAll(".replay-details dt")].map(term => term.textContent))
      .toEqual(["Event", "Site", "Date", "Round", "White", "Black", "Result", "ECO"]);
  });

  it("names a draw and marks both sides Draw", () => {
    render(<ReplayBoard game={{ ...game, result: "1/2-1/2", termination: "agreement" }} />);
    expect(screen.getByText("Draw by agreement")).toHaveClass("replay-outcome");
    expect([...document.querySelectorAll(".replay-score")].map(score => score.textContent)).toEqual(["Draw", "Draw"]);
    expect(document.querySelector(".replay-score.won")).toBeNull();
  });

  it("puts the back link in the title row", () => {
    render(<ReplayBoard game={game} backLink={<a href="/history">Back to your games</a>} />);
    expect(screen.getByRole("link", { name: "Back to your games" }).closest(".replay-heading")).not.toBeNull();
  });
});
