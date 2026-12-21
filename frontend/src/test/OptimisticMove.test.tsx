import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { auth, session } from "./authMock";
import { authResult, FakeSocket, gamePosition, installDialogPolyfill, installPointerPolyfill, liveGame } from "./fixtures";
import { renderGame } from "./render";

vi.mock("../auth/AuthProvider", () => import("./authMock"));

const requestId = "38a98108-a632-4446-816b-cc6bd08c1f86";
const played = (cells: string[], from: number, to: number) => {
  const board = [...cells]; board[to] = board[from]!; board[from] = "."; return board;
};
const start = { ...liveGame, moves: [], version: 0 };
const e4Board = played(gamePosition.board, 12, 28);
const e5Board = played(e4Board, 52, 36);
const e4 = { uci: "e2e4", san: "e4", request_id: requestId };
const e5 = { uci: "e7e5", san: "e5", request_id: "0707b229-57fa-4085-8a9e-229a8d383901" };
/** The server's state after 1. e4. */
const accepted = { ...start, version: 1, moves: [e4], position: { ...gamePosition, fen: "after e4", board: e4Board, turn: "b" as const, legal_moves: [] } };
/** The server's state after 1. e4 e5. */
const replied = { ...start, version: 2, moves: [e4, e5], position: { ...gamePosition, fen: "after e5", board: e5Board, legal_moves: ["g1f3"] } };

const square = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name},`) });
const moveFrames = (ws: FakeSocket) => ws.frames().filter(frame => (frame as { type?: string }).type === "move");
async function playE4() {
  await userEvent.click(square("e2"));
  await userEvent.click(square("e4"));
}
function expectShown(moved: boolean) {
  expect(square("e4")).toHaveAccessibleName(moved ? "e4, White pawn" : "e4, empty");
  expect(square("e2")).toHaveAccessibleName(moved ? "e2, empty" : "e2, White pawn");
}

beforeEach(() => {
  FakeSocket.instances.length = 0;
  auth.user = authResult.user;
  session.authorized.mockReset();
  session.authorized.mockResolvedValue({ token: "ticket" });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("crypto", { randomUUID: () => requestId });
  vi.spyOn(Math, "random").mockReturnValue(0);
  installDialogPolyfill();
  installPointerPolyfill();
});
afterEach(() => { vi.useRealTimers(); Reflect.deleteProperty(HTMLElement.prototype, "animate"); });

it("shows the player's move at once, locked, and leaves the move list and turn to the server", async () => {
  const ws = await renderGame(start);
  await playE4();
  expectShown(true);
  expect(square("e4")).toHaveClass("last");
  expect(square("d2")).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByText("No moves yet. White starts.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "White to move" })).toBeVisible();
  await userEvent.click(square("d2"));
  expect(moveFrames(ws)).toHaveLength(1);
});

it("applies the move once when the server confirms it, and slides it once", async () => {
  const animate = vi.fn();
  HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
  const ws = await renderGame(start);
  await playE4();
  expect(animate).toHaveBeenCalledTimes(1);
  ws.receive(accepted);
  expectShown(true);
  expect(animate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "Black to move" })).toBeVisible();
  // The same frame again, and a repeat of it with newer activity, change nothing.
  ws.receive(accepted);
  ws.receive({ ...accepted, activity_version: 1 });
  expectShown(true);
  expect(within(screen.getByRole("list", { name: "Move history" })).getAllByRole("listitem")).toHaveLength(1);
});

it.each([
  ["naming the move", { action: "move", request_id: requestId }],
  ["without an action", {}],
])("puts the piece back when the server refuses the move (error %s)", async (_name, extra) => {
  const ws = await renderGame(start);
  await playE4();
  ws.receive({ type: "error", code: "invalid", message: "Invalid or illegal move", ...extra });
  expectShown(false);
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid or illegal move");
  ws.receive(start);
  expectShown(false);
  // The board is usable again.
  await playE4();
  expect(moveFrames(ws)).toHaveLength(2);
  expectShown(true);
});

it("does not replay the opponent's last slide when a move is refused", async () => {
  const ws = await renderGame({ ...replied, position: { ...replied.position, legal_moves: ["g1f3"] } });
  const animate = vi.fn();
  HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
  await userEvent.click(square("g1"));
  await userEvent.click(square("f3"));
  expect(animate).toHaveBeenCalledTimes(1);
  ws.receive({ type: "error", code: "conflict", message: "Stale position", action: "move", request_id: requestId });
  expect(square("g1")).toHaveAccessibleName("g1, White knight");
  expect(square("e5")).toHaveClass("last");
  expect(animate).toHaveBeenCalledTimes(1);
});

it("keeps the move through same-version frames and an error about something else", async () => {
  const ws = await renderGame({ ...start, version: 2, moves: [e4, e5] });
  await userEvent.click(screen.getByRole("button", { name: "Offer draw" }));
  await playE4();
  ws.receive({ ...start, version: 2, moves: [e4, e5], activity_version: 1, presence: { white: true, black: false } });
  expectShown(true);
  ws.receive({ type: "error", code: "rate_limited", message: "Slow down.", action: "draw" });
  expectShown(true);
  expect(square("d2")).toHaveAttribute("aria-disabled", "true");
});

it("shows the server's board when the opponent's reply arrives with the confirmation", async () => {
  const ws = await renderGame(start);
  await playE4();
  ws.receive(replied);
  expectShown(true);
  expect(square("e5")).toHaveAccessibleName("e5, Black pawn");
  await userEvent.click(square("g1"));
  expect(square("f3")).toHaveAccessibleName("f3, empty, legal destination");
});

it("shows the other move when another tab moved first", async () => {
  const ws = await renderGame({ ...start, position: { ...gamePosition, legal_moves: ["e2e4", "d2d4"] } });
  await playE4();
  const d4Board = played(gamePosition.board, 11, 27);
  ws.receive({ ...accepted, moves: [{ ...e4, uci: "d2d4", san: "d4" }], position: { ...accepted.position, board: d4Board } });
  expectShown(false);
  expect(square("d4")).toHaveAccessibleName("d4, White pawn");
});

it.each([
  ["saved the move", accepted, true],
  ["never got the move", start, false],
])("holds the move while reconnecting, then follows a server that %s", async (_name, snapshot, moved) => {
  const ws = await renderGame(start);
  await userEvent.click(square("e2"));
  vi.useFakeTimers();
  fireEvent.click(square("e4"));
  ws.drop(1006);
  expect(screen.getByText("Reconnecting…", { exact: true })).toBeVisible();
  expectShown(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  const next = FakeSocket.latest();
  expect(next).not.toBe(ws);
  next.open();
  next.receive(snapshot);
  expectShown(moved);
  // Never sent again by the page itself.
  expect(moveFrames(next)).toHaveLength(0);
});

it("puts the piece back when the connection is refused for good", async () => {
  const ws = await renderGame(start);
  await playE4();
  ws.drop(1008);
  expect(screen.getByText("Disconnected")).toBeVisible();
  expectShown(false);
});

it("puts the piece back when the game can no longer be opened after a drop", async () => {
  const ws = await renderGame(start);
  await userEvent.click(square("e2"));
  vi.useFakeTimers();
  fireEvent.click(square("e4"));
  session.authorized.mockRejectedValue(new ApiError(404, "Game not found"));
  ws.drop(1006);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText("Unavailable")).toBeVisible();
  expectShown(false);
});

it.each([
  ["with a new version", 1],
  ["at the same version", 0],
])("shows the final position when the game ends %s while a move is pending", async (_name, version) => {
  const ws = await renderGame(start);
  await playE4();
  ws.receive({ ...start, version, activity_version: 1, status: "finished", result: "0-1", termination: "timeout",
    position: { ...gamePosition, ending: "timeout", legal_moves: [] } });
  expect(screen.getByRole("heading", { name: "Black wins on time" })).toBeVisible();
  expectShown(false);
  // The late refusal says nothing the result does not.
  ws.receive({ type: "error", code: "ended", message: "Game has ended", action: "move", request_id: requestId });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("heading", { name: "Black wins on time" })).toBeVisible();
});

const promotion = {
  ...start, position: { ...gamePosition, fen: "promotion",
    board: Array.from({ length: 64 }, (_, index) => ({ 4: "K", 48: "P", 57: "r", 60: "k" } as Record<number, string>)[index] ?? "."),
    legal_moves: ["a7a8q", "a7a8r", "a7a8b", "a7a8n", "a7b8q", "a7b8r", "a7b8b", "a7b8n"] },
};

it("shows the promoted piece, not the pawn, while the move is pending, and the pawn after a refusal", async () => {
  const ws = await renderGame(promotion);
  await userEvent.click(square("a7"));
  await userEvent.click(square("b8"));
  // Nothing moves until a piece is chosen.
  expect(square("a7")).toHaveAccessibleName("a7, White pawn");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "knight" }));
  expect(moveFrames(ws).at(-1)).toMatchObject({ uci: "a7b8n" });
  expect(square("b8")).toHaveAccessibleName("b8, White knight");
  expect(square("a7")).toHaveAccessibleName("a7, empty");
  ws.receive({ type: "error", code: "invalid", message: "Invalid or illegal move", action: "move", request_id: requestId });
  expect(square("a7")).toHaveAccessibleName("a7, White pawn");
  expect(square("b8")).toHaveAccessibleName(/^b8, Black rook/);
});

it("closes the promotion choice when the game ends", async () => {
  const ws = await renderGame(promotion);
  await userEvent.click(square("a7"));
  await userEvent.click(square("a8"));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  ws.receive({ ...promotion, version: 1, status: "finished", result: "1-0", termination: "resignation" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("heading", { name: "White wins by resignation" })).toBeVisible();
  expect(moveFrames(ws)).toHaveLength(0);
});
