import { MemoryRouter } from "react-router-dom";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { BoardPage } from "../pages/BoardPage";
import { ApiError } from "../api/client";
import { loadPosition, START_FEN, type BoardState } from "../api/board";
import { deferred, installPointerPolyfill, startBoard } from "./fixtures";

vi.mock("../api/board", async importOriginal => ({ ...await importOriginal<typeof import("../api/board")>(), loadPosition: vi.fn() }));

const start: BoardState = { fen: START_FEN, board: startBoard, turn: "w", check: false, ending: null, legal_moves: ["e2e3", "e2e4"] };
const afterE4Board = [...startBoard];
afterE4Board[12] = "."; afterE4Board[28] = "P";
const afterE4: BoardState = {
  fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
  board: afterE4Board, turn: "b", check: false, ending: null, legal_moves: ["e7e5"],
};

beforeEach(() => { vi.mocked(loadPosition).mockReset(); installPointerPolyfill(); });

async function playE4() {
  await userEvent.click(await screen.findByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  await screen.findByRole("heading", { name: "Black to move" });
}

it("sends the move to the engine and undoes it locally without another request", async () => {
  vi.mocked(loadPosition).mockResolvedValueOnce(start).mockResolvedValueOnce(afterE4);
  render(<BoardPage />, { wrapper: MemoryRouter });
  expect(await screen.findByRole("button", { name: "Undo move" })).toBeDisabled();
  await playE4();
  expect(loadPosition).toHaveBeenLastCalledWith(START_FEN, "e2e4");
  expect(screen.getByRole("button", { name: "e4, White pawn" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Undo move" }));
  expect(screen.getByRole("heading", { name: "White to move" })).toBeVisible();
  expect(screen.getByRole("button", { name: "e2, White pawn" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Undo move" })).toBeDisabled();
  expect(screen.getByLabelText("FEN")).toHaveValue(START_FEN);
  expect(loadPosition).toHaveBeenCalledTimes(2);
});

it("announces check alongside the side to move", async () => {
  vi.mocked(loadPosition).mockResolvedValue({ ...start, check: true, turn: "b" });
  render(<BoardPage />, { wrapper: MemoryRouter });
  expect(await screen.findByRole("heading", { name: "Black to move, in check" })).toBeVisible();
});

it("flips the board and swaps the player strips", async () => {
  vi.mocked(loadPosition).mockResolvedValue(start);
  render(<BoardPage />, { wrapper: MemoryRouter });
  const board = await screen.findByRole("group", { name: "Chessboard" });
  expect(within(board).getAllByRole("button")[0]).toHaveAttribute("data-square", "a8");
  await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
  expect(within(screen.getByRole("group", { name: "Chessboard" })).getAllByRole("button")[0]).toHaveAttribute("data-square", "h1");
  await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
  expect(within(screen.getByRole("group", { name: "Chessboard" })).getAllByRole("button")[0]).toHaveAttribute("data-square", "a8");
});

it("resets to the starting position after moves", async () => {
  vi.mocked(loadPosition).mockResolvedValueOnce(start).mockResolvedValueOnce(afterE4).mockResolvedValueOnce(start);
  render(<BoardPage />, { wrapper: MemoryRouter });
  await playE4();
  await userEvent.click(screen.getByRole("button", { name: "Reset board" }));
  expect(await screen.findByRole("heading", { name: "White to move" })).toBeVisible();
  expect(loadPosition).toHaveBeenLastCalledWith(START_FEN, undefined);
  expect(screen.getByRole("button", { name: "Undo move" })).toBeDisabled();
});

it("disables the controls and announces the check while the engine is working", async () => {
  const checking = deferred<BoardState>();
  vi.mocked(loadPosition).mockResolvedValueOnce(start).mockReturnValueOnce(checking.promise);
  render(<BoardPage />, { wrapper: MemoryRouter });
  await screen.findByRole("heading", { name: "White to move" });
  await userEvent.click(screen.getByRole("button", { name: "Reset board" }));
  expect(screen.getByRole("heading", { name: "Checking position…" })).toBeVisible();
  for (const name of ["Undo move", "Flip board", "Reset board", "Load position"]) {
    expect(screen.getByRole("button", { name })).toBeDisabled();
  }
  expect(screen.getByLabelText("FEN")).toBeDisabled();
  await act(async () => { checking.resolve(start); });
  expect(screen.getByRole("button", { name: "Reset board" })).toBeEnabled();
});

it("shows a loading placeholder before the first position arrives", () => {
  vi.mocked(loadPosition).mockReturnValue(new Promise(() => { /* pending */ }));
  render(<BoardPage />, { wrapper: MemoryRouter });
  expect(screen.getByText("Preparing your board…")).toBeVisible();
  expect(screen.queryByRole("group", { name: "Chessboard" })).toBeNull();
});

it("loads a custom FEN position from the setup form", async () => {
  const custom = "4k3/8/8/8/8/8/8/4K3 w - - 0 1";
  const board = Array<string>(64).fill(".");
  board[4] = "K"; board[60] = "k";
  vi.mocked(loadPosition).mockResolvedValueOnce(start).mockResolvedValueOnce({ ...start, fen: custom, board, ending: "insufficient_material", legal_moves: [] });
  render(<BoardPage />, { wrapper: MemoryRouter });
  await screen.findByRole("heading", { name: "White to move" });
  await userEvent.click(screen.getByText("Set up a position"));
  fireEvent.change(screen.getByLabelText("FEN"), { target: { value: custom } });
  await userEvent.click(screen.getByRole("button", { name: "Load position" }));
  expect(await screen.findByRole("heading", { name: "Draw by insufficient material" })).toBeVisible();
  expect(loadPosition).toHaveBeenLastCalledWith(custom, undefined);
  expect(screen.getByRole("button", { name: "e1, White king" })).toBeVisible();
});

it("keeps the current position and reports an invalid FEN from the server", async () => {
  vi.mocked(loadPosition).mockResolvedValueOnce(start).mockRejectedValueOnce(new ApiError(422, "Invalid FEN position."));
  render(<BoardPage />, { wrapper: MemoryRouter });
  await screen.findByRole("heading", { name: "White to move" });
  fireEvent.change(screen.getByLabelText("FEN"), { target: { value: "not a fen" } });
  await userEvent.click(screen.getByRole("button", { name: "Load position" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Invalid FEN position.");
  expect(screen.getByRole("button", { name: "e2, White pawn" })).toBeVisible();
  expect(screen.getByLabelText("FEN")).toHaveValue("not a fen");
  vi.mocked(loadPosition).mockResolvedValueOnce(start);
  await userEvent.click(screen.getByRole("button", { name: "Reload position" }));
  expect(loadPosition).toHaveBeenLastCalledWith(START_FEN, undefined);
  await screen.findByRole("heading", { name: "White to move" });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows the board-unavailable placeholder when the first load fails", async () => {
  vi.mocked(loadPosition).mockRejectedValue(new ApiError(0, "Could not reach the server. Check your connection and try again."));
  render(<BoardPage />, { wrapper: MemoryRouter });
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server.");
  expect(screen.getByText(/The board didn’t load/)).toBeVisible();
  expect(screen.getByRole("heading", { name: "Board unavailable" })).toBeVisible();
});
