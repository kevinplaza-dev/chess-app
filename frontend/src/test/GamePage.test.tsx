import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GamePage } from "../pages/GamePage";
import { auth, session } from "./authMock";
import { authResult, FakeSocket, gameId, gamePosition as position, installPointerPolyfill } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));

const { authorized } = session;

const sockets = FakeSocket.instances;

beforeEach(() => {
  sockets.length = 0;
  auth.user = authResult.user;
  authorized.mockReset(); authorized.mockResolvedValue({ token: "access-token" });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("crypto", {
    randomUUID: () => "38a98108-a632-4446-816b-cc6bd08c1f86",
  });
  vi.spyOn(Math, "random").mockReturnValue(0);
  installPointerPolyfill();
});
afterEach(() => { vi.useRealTimers(); });

function renderGame(): void {
  render(<MemoryRouter initialEntries={[`/games/${gameId}`]}><Routes>
    <Route path="games/:id" element={<GamePage />} />
    <Route path="play" element={<h1>Rated play</h1>} />
  </Routes></MemoryRouter>);
}

it("authenticates, renders state and sends a versioned move", async () => {
  renderGame();
  const ws = await FakeSocket.opened();
  expect(JSON.parse(ws.sent[0] ?? "null")).toEqual({ type: "auth", token: "access-token" });
  ws.receive({
    type: "state", id: gameId, version: 0, color: "w", result: "*", position, moves: [],
  });
  expect(await screen.findByRole("heading", { name: "White to move" })).toBeVisible();
  expect(screen.getByText("Select a piece to see its legal moves.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Find another game" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  expect(JSON.parse(ws.sent[1] ?? "null")).toEqual({
    type: "move",
    version: 0,
    request_id: "38a98108-a632-4446-816b-cc6bd08c1f86",
    uci: "e2e4",
  });
});

it("describes the board with help text that exists in a game between two people", async () => {
  renderGame();
  const ws = await FakeSocket.opened();
  ws.receive({
    type: "state", id: gameId, version: 0, color: "w", result: "*", position, moves: [], opponent: "black",
  });
  const board = await screen.findByRole("group", { name: "Chessboard" });
  const id = board.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  expect(document.getElementById(id ?? "")).toHaveTextContent("Use the arrow keys");
});

it("requests a fresh ticket after a dropped connection", async () => {
  vi.useFakeTimers();
  renderGame();
  await act(async () => { await Promise.resolve(); });
  expect(sockets).toHaveLength(1);
  sockets[0]?.drop();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(sockets).toHaveLength(2);
  expect(authorized).toHaveBeenCalledTimes(2);
});

it("names the opponent and renders an abort without calling it a draw", async () => {
  renderGame();
  await waitFor(() => expect(sockets).toHaveLength(1));
  sockets[0]?.receive({
    type: "state", id: gameId, version: 1, color: "w", result: "*",
    status: "aborted", opponent: "blackplayer", position: { ...position, ending: "aborted", legal_moves: [] }, moves: [],
  });
  expect(await screen.findByRole("heading", { name: "Game aborted. No result, no rating change" })).toBeVisible();
  expect(screen.getByText("blackplayer")).toBeVisible();
  expect(screen.queryByText("Select a piece to see its legal moves.")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Find another game" })).not.toBeInTheDocument();
});

it("shows reconnecting immediately when the browser goes offline", async () => {
  renderGame();
  await waitFor(() => expect(sockets).toHaveLength(1));
  act(() => { window.dispatchEvent(new Event("offline")); });
  expect(await screen.findByText("Reconnecting…", { exact: true })).toBeVisible();
});

it("shows both settled ratings and a way back to matchmaking after a rated game", async () => {
  renderGame();
  await waitFor(() => expect(sockets).toHaveLength(1));
  sockets[0]?.receive({
    type: "state", id: gameId, version: 4, color: "w", result: "0-1",
    status: "finished", rated: true, rating_change: { before: 1200, after: 1184 },
    player_rating: 1184, opponent_rating: 1216,
    position: { ...position, ending: "checkmate", legal_moves: [] }, moves: [],
  });
  expect(screen.getByText(/Rated ·/)).toBeVisible();
  expect(screen.getByText("Your rating: 1200 → 1184 (−16)")).toBeVisible();
  expect(screen.getByText("1184")).toBeVisible();
  expect(screen.getByText("1216")).toBeVisible();
  expect(screen.queryByText("Select a piece to see its legal moves.")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("link", { name: "Find another game" }));
  expect(screen.getByRole("heading", { name: "Rated play" })).toBeVisible();
});
