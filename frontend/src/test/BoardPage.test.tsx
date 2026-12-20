import { MemoryRouter } from "react-router-dom";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { BoardPage } from "../pages/BoardPage";
import { loadPosition, START_FEN, type BoardState } from "../api/board";
import { deferred, installPointerPolyfill, startBoard } from "./fixtures";

vi.mock("../api/board", async importOriginal => ({ ...await importOriginal<typeof import("../api/board")>(), loadPosition: vi.fn() }));
const state: BoardState = { fen: START_FEN, board: startBoard, turn: "w", check: false, ending: null, legal_moves: ["e2e3", "e2e4"] };
beforeEach(() => { vi.mocked(loadPosition).mockReset(); installPointerPolyfill(); });
it.each([
  [null, "w", "White to move"],
  ["checkmate", "w", "Black wins by checkmate"],
  ["checkmate", "b", "White wins by checkmate"],
  ["stalemate", "w", "Draw by stalemate"],
  ["insufficient_material", "w", "Draw by insufficient material"],
] as const)("announces %s with a semantic heading", async (ending, turn, title) => {
  vi.mocked(loadPosition).mockResolvedValue({ ...state, ending, turn });
  render(<BoardPage />, { wrapper: MemoryRouter });
  const heading = await screen.findByRole("heading", { name: title });
  expect(heading.closest('[role="status"]')).not.toBeNull();
});
it("recovers after initial failure", async () => {
  vi.mocked(loadPosition).mockRejectedValueOnce(new Error("Connection failed")).mockResolvedValue(state);
  render(<BoardPage />, { wrapper: MemoryRouter });
  await screen.findByRole("alert");
  await userEvent.click(screen.getByRole("button", { name: "Reload position" }));
  await screen.findByRole("button", { name: "e2, White pawn" });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("keeps the current board when the server rejects a move", async () => {
  vi.mocked(loadPosition).mockResolvedValueOnce(state).mockRejectedValueOnce(new Error("Server unavailable"));
  render(<BoardPage />, { wrapper: MemoryRouter });
  await userEvent.click(await screen.findByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "e2, White pawn" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Undo move" })).toBeDisabled();
});
it("ignores a response after unmount", async () => {
  const response = deferred<BoardState>();
  vi.mocked(loadPosition).mockReturnValue(response.promise);
  const view = render(<BoardPage />, { wrapper: MemoryRouter });
  view.unmount(); response.resolve(state);
  await waitFor(() => expect(screen.queryByRole("group", { name: "Chessboard" })).not.toBeInTheDocument());
});
it("lists played moves in a numbered table and moves the turn cue", async () => {
  const after: BoardState = { ...state, turn: "b", legal_moves: [],
    board: startBoard.map((piece, index) => index === 12 ? "." : index === 28 ? "P" : piece) };
  vi.mocked(loadPosition).mockResolvedValueOnce(state).mockResolvedValueOnce(after);
  render(<BoardPage />, { wrapper: MemoryRouter });
  expect(await screen.findByText("No moves yet. White starts.")).toBeInTheDocument();
  expect(document.querySelector(".turn-cue")?.closest(".player-strip")).toHaveTextContent("White");
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  const list = await screen.findByRole("list", { name: "Move history" });
  expect(list).toHaveTextContent("1.White: e4");
  expect(document.querySelector(".turn-cue")?.closest(".player-strip")).toHaveTextContent("Black");
  await userEvent.click(screen.getByRole("button", { name: "Undo move" }));
  expect(await screen.findByText("No moves yet. White starts.")).toBeInTheDocument();
});
