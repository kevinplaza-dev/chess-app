import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { START_FEN, type BoardState } from "../api/board";
import { Chessboard } from "../components/Chessboard";
import { installDialogPolyfill, installPointerPolyfill, startBoard } from "./fixtures";

const base: BoardState = {
  fen: START_FEN, board: startBoard, turn: "w",
  legal_moves: ["e2e3", "e2e4", "g1f3", "g1h3", "b1c3", "b1a3"], check: false, ending: null,
};
type Extra = { busy?: boolean; flipped?: boolean; lastMove?: string | null; readOnly?: boolean; busyMessage?: string };
function board(overrides: Partial<BoardState> = {}, extra: Extra = {}) {
  const onMove = vi.fn();
  const props = { busy: false, flipped: false, lastMove: null, ...extra };
  const view = render(<Chessboard state={{ ...base, ...overrides }} onMove={onMove} {...props} />);
  return { onMove, view, props };
}
const square = (name: RegExp | string) => screen.getByRole("button", { name: typeof name === "string" ? new RegExp(`^${name},`) : name });

beforeAll(() => { installDialogPolyfill(); installPointerPolyfill(); });

describe("Chessboard selection", () => {
  it("announces the selection and marks its legal destinations", async () => {
    board();
    await userEvent.click(square("e2"));
    expect(square("e2")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent("e2 selected. 2 legal destinations.");
    expect(square("e3")).toHaveAccessibleName("e3, empty, legal destination");
    expect(square("e4")).toHaveAccessibleName("e4, empty, legal destination");
    expect(square("e5")).toHaveAccessibleName("e5, empty");
  });

  it("toggles off when the same piece is clicked again", async () => {
    board();
    await userEvent.click(square("e2"));
    await userEvent.click(square("e2"));
    expect(square("e2")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("status")).toHaveTextContent("Select a piece to see its legal moves.");
  });

  it("switches to another movable piece and clears on a square with no move", async () => {
    board();
    await userEvent.click(square("e2"));
    await userEvent.click(square("g1"));
    expect(screen.getByRole("status")).toHaveTextContent("g1 selected. 2 legal destinations.");
    await userEvent.click(square("a7"));
    expect(screen.getByRole("status")).toHaveTextContent("Select a piece");
  });

  it("does not select a piece without legal moves", async () => {
    board();
    await userEvent.click(square("d1"));
    expect(square("d1")).toHaveAttribute("aria-pressed", "false");
  });

  it("marks a capture destination on an occupied square", async () => {
    const legal = { legal_moves: ["e4d5"], board: [...startBoard] };
    legal.board[12] = "."; legal.board[28] = "P"; legal.board[35] = "p";
    board(legal);
    await userEvent.click(square("e4"));
    expect(square("d5")).toHaveAccessibleName("d5, Black pawn, legal destination");
  });

  it("clears the selection when the position changes", async () => {
    const { view, onMove, props } = board();
    await userEvent.click(square("e2"));
    view.rerender(<Chessboard state={{ ...base, fen: "changed" }} onMove={onMove} {...props} />);
    expect(square("e2")).toHaveAttribute("aria-pressed", "false");
  });
});

describe("Chessboard locking", () => {
  it.each([
    ["busy", {}, { busy: true }],
    ["read-only", {}, { readOnly: true }],
    ["finished", { ending: "checkmate" }, {}],
  ] as const)("ignores clicks when %s", async (_name, overrides, extra) => {
    const { onMove } = board(overrides, extra);
    expect(square("e2")).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(square("e2"));
    await userEvent.click(square("e4"));
    expect(onMove).not.toHaveBeenCalled();
    expect(square("e2")).toHaveAttribute("aria-pressed", "false");
  });

  it("shows the busy message and marks the board busy", () => {
    board({}, { busy: true, busyMessage: "Sending your move…" });
    expect(screen.getByRole("group", { name: "Chessboard" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Sending your move…");
  });

  it("hides the selection status once the game has ended", () => {
    board({ ending: "stalemate" });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not start a drag when locked, for non-primary buttons, or from an immovable piece", () => {
    const { onMove, view } = board({}, { busy: true });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => square("e4") });
    const drag = (name: string, button = 0) => {
      fireEvent.pointerDown(square(name), { button, clientX: 0, clientY: 0 });
      fireEvent.pointerMove(square(name), { clientX: 0, clientY: 100 });
      fireEvent.pointerUp(square(name), { clientX: 0, clientY: 100 });
    };
    drag("e2");
    view.unmount();
    const { onMove: second } = board();
    drag("e2", 2);
    drag("d1");
    expect(onMove).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it("treats a tiny pointer wobble as a click, not a drag", () => {
    board();
    fireEvent.pointerDown(square("e2"), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(square("e2"), { clientX: 12, clientY: 12 });
    fireEvent.pointerUp(square("e2"), { clientX: 12, clientY: 12 });
    fireEvent.click(square("e2"));
    expect(square("e2")).toHaveAttribute("aria-pressed", "true");
  });

  it("selects the dragged piece while dragging and drops onto a legal square", () => {
    const { onMove } = board();
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => square("f3") });
    fireEvent.pointerDown(square("g1"), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(square("g1"), { clientX: 60, clientY: 10 });
    expect(screen.getByRole("status")).toHaveTextContent("g1 selected.");
    fireEvent.pointerUp(square("g1"), { clientX: 60, clientY: 10 });
    // The click that follows a drag is swallowed.
    fireEvent.click(square("g1"));
    expect(onMove).toHaveBeenCalledExactlyOnceWith("g1f3");
  });

  it("does not swallow the first tap after a drag that produced no click", () => {
    const { onMove } = board();
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => square("e5") });
    fireEvent.pointerDown(square("e2"), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(square("e2"), { clientX: 10, clientY: 60 });
    fireEvent.pointerUp(square("e2"), { clientX: 10, clientY: 60 });
    // A touch drag fires no click; the next tap lands on a square with no moves of its own.
    fireEvent.pointerDown(square("e4"), { button: 0, clientX: 10, clientY: 40 });
    fireEvent.pointerUp(square("e4"), { button: 0, clientX: 10, clientY: 40 });
    fireEvent.click(square("e4"));
    expect(onMove).toHaveBeenCalledExactlyOnceWith("e2e4");
  });

  it("forgets a drag when the pointer capture is lost", () => {
    const { onMove } = board();
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => square("f3") });
    fireEvent.pointerDown(square("g1"), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(square("g1"), { clientX: 60, clientY: 10 });
    fireEvent.lostPointerCapture(square("g1"));
    fireEvent.pointerUp(square("g1"), { clientX: 60, clientY: 10 });
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe("Chessboard promotion", () => {
  const promotion = {
    board: Array.from({ length: 64 }, (_, index) => ({ 4: "K", 48: "P", 60: "k" } as Record<number, string>)[index] ?? "."),
    legal_moves: ["a7a8q", "a7a8r", "a7a8b", "a7a8n"],
  };

  it("cancels the choice without moving", async () => {
    const { onMove } = board(promotion);
    await userEvent.click(square("a7"));
    await userEvent.click(square("a8"));
    const dialog = screen.getByRole("dialog", { name: "Promote your pawn" });
    expect(within(dialog).getAllByRole("button").map(button => button.textContent)).toEqual(["queen", "rook", "bishop", "knight", "Cancel"]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onMove).not.toHaveBeenCalled();
  });

  it("uses the singular for one legal destination", async () => {
    board(promotion);
    await userEvent.click(square("a7"));
    expect(screen.getByRole("status")).toHaveTextContent("a7 selected. 1 legal destination.");
  });

  it("opens with focus on the first piece, not on Cancel", async () => {
    // Like a browser: showModal focuses the first control that is there when it opens.
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
      this.setAttribute("open", ""); this.querySelector("button")?.focus();
    });
    board(promotion);
    await userEvent.click(square("a7"));
    await userEvent.click(square("a8"));
    expect(showModal).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "queen" })).toHaveFocus();
  });

  it("closes the choice when the board locks, as when the game ends or the connection drops", async () => {
    const { view, onMove, props } = board(promotion);
    await userEvent.click(square("a7"));
    await userEvent.click(square("a8"));
    const state = { ...base, ...promotion };
    view.rerender(<Chessboard state={state} onMove={onMove} {...props} busy />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view.rerender(<Chessboard state={state} onMove={onMove} {...props} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("clears the options when the dialog is dismissed with Escape", async () => {
    board(promotion);
    await userEvent.click(square("a7"));
    await userEvent.click(square("a8"));
    const dialog = screen.getByRole("dialog");
    fireEvent(dialog, new Event("cancel"));
    expect(within(dialog).queryByRole("button", { name: "queen" })).not.toBeInTheDocument();
  });
});

describe("Chessboard accessibility", () => {
  it("names black pieces and marks the black king in check on black's turn", () => {
    board({ turn: "b", check: true });
    expect(square("e8")).toHaveAccessibleName("e8, Black king, in check");
    expect(square("e1")).toHaveAccessibleName("e1, White king");
    expect(square("d8")).toHaveAccessibleName("d8, Black queen");
    expect(square("b8")).toHaveAccessibleName("b8, Black knight");
  });

  it("highlights both squares of the last move", () => {
    board({}, { lastMove: "e2e4" });
    expect(square("e2")).toHaveClass("last");
    expect(square("e4")).toHaveClass("last");
    expect(square("d4")).not.toHaveClass("last");
  });

  it("keeps a single tab stop that follows focus", async () => {
    board();
    const tabbable = () => screen.getAllByRole("button").filter(button => button.tabIndex === 0);
    expect(tabbable().map(button => button.dataset.square)).toEqual(["e2"]);
    act(() => square("e2").focus());
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(square("e3"));
    expect(tabbable().map(button => button.dataset.square)).toEqual(["e3"]);
  });

  it("moves the opposite way on a flipped board and stops at the top and bottom edges", async () => {
    board({}, { flipped: true });
    act(() => square("e2").focus());
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(square("e1"));
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(square("e1"));
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(square("d1"));
    act(() => square("d8").focus());
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(square("d8"));
  });

  it("ignores keys other than arrows and Escape", async () => {
    board();
    act(() => square("e2").focus());
    await userEvent.keyboard("a");
    expect(document.activeElement).toBe(square("e2"));
  });

  it("shows file and rank coordinates on the edges only", () => {
    board();
    const group = screen.getByRole("group", { name: "Chessboard" });
    expect(group.querySelectorAll(".rank")).toHaveLength(8);
    expect(group.querySelectorAll(".file")).toHaveLength(8);
  });
});

describe("Chessboard slide on undo", () => {
  const afterE4 = [...startBoard]; afterE4[12] = "."; afterE4[28] = "P";
  const afterE5 = [...afterE4]; afterE5[52] = "."; afterE5[36] = "p";
  const at = (cells: string[], fen: string, lastMove: string | null) =>
    <Chessboard state={{ ...base, board: cells, fen }} flipped={false} busy={false} lastMove={lastMove} onMove={vi.fn()} />;
  afterEach(() => { Reflect.deleteProperty(HTMLElement.prototype, "animate"); });

  it("does not replay the earlier move's slide when a move is undone", () => {
    const animate = vi.fn();
    HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
    const view = render(at(startBoard, "start", null));
    view.rerender(at(afterE4, "e4", "e2e4"));
    view.rerender(at(afterE5, "e5", "e7e5"));
    expect(animate).toHaveBeenCalledTimes(2);
    view.rerender(at(afterE4, "e4", "e2e4"));
    expect(animate).toHaveBeenCalledTimes(2);
  });

  it("slides a later click move to a square an abandoned drag was dropped on", async () => {
    const animate = vi.fn();
    HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
    const view = render(<Chessboard state={base} flipped={false} busy={false} lastMove={null} onMove={vi.fn()} />);
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => square("e4") });
    // A drag to e4 whose move then fails: the board stays as it was.
    fireEvent.pointerDown(square("e2"), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(square("e2"), { clientX: 10, clientY: 60 });
    fireEvent.pointerUp(square("e2"), { clientX: 10, clientY: 60 });
    fireEvent.click(square("e2"));
    await userEvent.click(square("e2"));
    await userEvent.click(square("e4"));
    view.rerender(at(afterE4, "e4", "e2e4"));
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("does not slide a promotion the player dragged and then picked", () => {
    const animate = vi.fn();
    HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
    const pawn = Array.from({ length: 64 }, (_, index) => ({ 4: "K", 48: "P", 60: "k" } as Record<number, string>)[index] ?? ".");
    const queen = [...pawn]; queen[48] = "."; queen[56] = "Q";
    const state = { ...base, board: pawn, fen: "pawn", legal_moves: ["a7a8q", "a7a8r", "a7a8b", "a7a8n"] };
    const view = render(<Chessboard state={state} flipped={false} busy={false} lastMove={null} onMove={vi.fn()} />);
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => square("a8") });
    fireEvent.pointerDown(square("a7"), { button: 0, clientX: 10, clientY: 60 });
    fireEvent.pointerMove(square("a7"), { clientX: 10, clientY: 10 });
    fireEvent.pointerUp(square("a7"), { clientX: 10, clientY: 10 });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "queen" }));
    view.rerender(<Chessboard state={{ ...state, board: queen, fen: "queen", legal_moves: [] }} flipped={false} busy={false} lastMove="a7a8q" onMove={vi.fn()} />);
    expect(animate).not.toHaveBeenCalled();
  });
});
