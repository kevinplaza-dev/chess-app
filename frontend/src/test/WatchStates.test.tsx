import { act, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { WatchPage } from "../pages/WatchPage";
import { auth, session } from "./authMock";
import { authResult, FakeSocket, gameId, startBoard } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));

const { accessTokenNow } = session;

const sockets = FakeSocket.instances;
const state = {
  type: "state", id: gameId, version: 0, activity_version: 0, status: "active", result: "*", termination: null,
  white: { username: "alice", rating: null }, black: { username: "bob", rating: 1480 }, clock: null,
  position: { fen: START_FEN, board: startBoard, turn: "w", check: false, ending: null }, moves: [],
};

beforeEach(() => {
  sockets.length = 0;
  sessionStorage.clear();
  auth.user = authResult.user;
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

it("treats a link without a key as invalid and never connects", async () => {
  renderWatch();
  expect(screen.getByRole("heading", { name: "Watch a game" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("This watch link was turned off or replaced.");
  expect(screen.getByText("Ask a player for a new link.")).toBeVisible();
  await act(async () => {});
  expect(accessTokenNow).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(0);
});

it("treats a malformed game id as invalid even with a key", () => {
  renderWatch("not-a-game", "#k=watch-secret");
  expect(screen.getByRole("alert")).toHaveTextContent("This watch link was turned off or replaced.");
  expect(sessionStorage.getItem("chess-watch-key:not-a-game")).toBeNull();
});

it("reuses a key kept from before sign-in when the address has none", async () => {
  sessionStorage.setItem(`chess-watch-key:${gameId}`, "stored-key");
  renderWatch();
  const ws = await FakeSocket.opened();
  expect(ws.frames()[0]).toEqual({ type: "auth", token: "access-token", watch_key: "stored-key" });
});

it("shows the empty move list, unrated seats and the read-only help", async () => {
  renderWatch(gameId, "#k=watch-secret");
  expect(screen.getByRole("heading", { name: "Watching a game" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Loading game…" })).toBeVisible();
  const ws = await FakeSocket.opened();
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
  const ws = await FakeSocket.opened();
  ws.receive({ ...state, id: "5f0d7a52-0c39-4c5e-9d0e-2c8a1f6f4b11" });
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid server message");
  expect(ws.readyState).toBe(FakeSocket.CLOSED);
  expect(screen.queryByRole("heading", { name: "Watching alice vs bob" })).toBeNull();
});

it("keeps the newer state when an older frame arrives late", async () => {
  renderWatch(gameId, "#k=watch-secret");
  const ws = await FakeSocket.opened();
  ws.receive({ ...state, version: 3, moves: [{ uci: "e2e4", san: "e4" }, { uci: "e7e5", san: "e5" }, { uci: "g1f3", san: "Nf3" }] });
  ws.receive({ ...state, version: 1, moves: [{ uci: "e2e4", san: "e4" }] });
  expect(within(screen.getByRole("list", { name: "Move history" })).getAllByRole("listitem")[2]).toHaveTextContent("White: Nf3");
});

it("labels an aborted game as game over", async () => {
  renderWatch(gameId, "#k=watch-secret");
  const ws = await FakeSocket.opened();
  ws.receive({ ...state, status: "aborted" });
  expect(screen.getByRole("heading", { name: "Game over" })).toBeVisible();
  expect(screen.getByText(/aborted/i, { selector: ".watch-result" })).toBeVisible();
});
