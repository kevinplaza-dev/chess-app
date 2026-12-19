import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { WatchPage } from "../pages/WatchPage";
import { FakeSocket, startBoard } from "./fixtures";

const gameId = "d34b8367-7ab5-4e6f-b55a-613562b9c9f1";
const { accessTokenNow } = vi.hoisted(() => ({ accessTokenNow: vi.fn() }));
const session = { accessTokenNow };
const viewer = { id: "c1f9a0a3-6b2f-4a7e-9a35-6d3a3f0f8e21", username: "viewer" };
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ status: "authenticated", user: viewer, session }) }));

const sockets = FakeSocket.instances;
const state = {
  type: "state", id: gameId, version: 0, activity_version: 0, status: "active", result: "*", termination: null,
  white: { username: "alice", rating: null }, black: { username: "bob", rating: 1480 }, clock: null,
  position: { fen: START_FEN, board: startBoard, turn: "w", check: false, ending: null }, moves: [],
};

beforeEach(() => {
  sockets.length = 0;
  sessionStorage.clear();
  accessTokenNow.mockReset(); accessTokenNow.mockResolvedValue("access-token");
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => { history.replaceState(null, "", "/"); });

function renderWatch(id = gameId, hash = "") {
  history.replaceState(null, "", `/watch/${id}${hash}`);
  render(<MemoryRouter initialEntries={[`/watch/${id}`]}><Routes>
    <Route path="watch/:id" element={<WatchPage />} />
  </Routes></MemoryRouter>);
}

async function connected(): Promise<FakeSocket> {
  await waitFor(() => expect(sockets).toHaveLength(1));
  const ws = sockets[0];
  if (!ws) throw new Error("Socket missing");
  act(() => ws.onopen?.());
  return ws;
}

it("treats a link without a key as invalid and never connects", async () => {
  renderWatch();
  expect(screen.getByRole("heading", { name: "Watch a game" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("This watch link is no longer valid");
  expect(screen.getByText("Ask a player for a new link.")).toBeVisible();
  await act(async () => {});
  expect(accessTokenNow).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(0);
});

it("treats a malformed game id as invalid even with a key", () => {
  renderWatch("not-a-game", "#k=watch-secret");
  expect(screen.getByRole("alert")).toHaveTextContent("This watch link is no longer valid");
  expect(sessionStorage.getItem("chess-watch-key:not-a-game")).toBeNull();
});

it("reuses a key kept from before sign-in when the address has none", async () => {
  sessionStorage.setItem(`chess-watch-key:${gameId}`, "stored-key");
  renderWatch();
  const ws = await connected();
  expect(ws.frames()[0]).toEqual({ type: "auth", token: "access-token", watch_key: "stored-key" });
});

it("shows the empty move list, unrated seats and the read-only help", async () => {
  renderWatch(gameId, "#k=watch-secret");
  expect(screen.getByRole("heading", { name: "Watching game" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Loading game…" })).toBeVisible();
  const ws = await connected();
  ws.receive(state);
  expect(screen.getByRole("heading", { name: "Watching alice vs bob" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "White to move" })).toBeVisible();
  expect(screen.getByText("No moves yet. White starts.")).toBeVisible();
  expect(screen.getByText("1480")).toBeVisible();
  expect(screen.queryByRole("timer")).toBeNull();
  expect(screen.getByRole("group", { name: "Chessboard" })).toHaveAccessibleDescription(expect.stringContaining("Read-only live view"));
  expect(screen.getByText("Connected")).toBeVisible();
});

it("rejects a frame for a different game and reconnects", async () => {
  renderWatch(gameId, "#k=watch-secret");
  const ws = await connected();
  ws.receive({ ...state, id: "5f0d7a52-0c39-4c5e-9d0e-2c8a1f6f4b11" });
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid server message");
  expect(ws.readyState).toBe(3);
  expect(screen.queryByRole("heading", { name: "Watching alice vs bob" })).toBeNull();
});

it("keeps the newer state when an older frame arrives late", async () => {
  renderWatch(gameId, "#k=watch-secret");
  const ws = await connected();
  ws.receive({ ...state, version: 3, moves: [{ uci: "e2e4", san: "e4" }, { uci: "e7e5", san: "e5" }, { uci: "g1f3", san: "Nf3" }] });
  ws.receive({ ...state, version: 1, moves: [{ uci: "e2e4", san: "e4" }] });
  expect(screen.getByText("White: Nf3")).toBeVisible();
});

it("labels an aborted game as game over", async () => {
  renderWatch(gameId, "#k=watch-secret");
  const ws = await connected();
  ws.receive({ ...state, status: "aborted" });
  expect(screen.getByRole("heading", { name: "Game over" })).toBeVisible();
  expect(screen.getByText(/aborted/i, { selector: ".watch-result" })).toBeVisible();
});
