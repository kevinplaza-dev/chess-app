import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { WatchPage } from "../pages/WatchPage";
import { FakeSocket, gameId, startBoard } from "./fixtures";

const hashesSeen: string[] = [];
const accessTokenNow = vi.fn();
const session = { accessTokenNow };
const viewer = { id: "c1f9a0a3-6b2f-4a7e-9a35-6d3a3f0f8e21", username: "viewer" };
const auth = { status: "authenticated", user: viewer as unknown };
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ ...auth, session }),
}));

const sockets = FakeSocket.instances;
class WatchSocket extends FakeSocket {
  constructor(url: string) { hashesSeen.push(location.hash); super(url); }
}
const spectatorState = {
  type: "state", id: gameId, version: 2, activity_version: 0, status: "active", result: "*", termination: null,
  white: { username: "alice", rating: 1500 }, black: { username: "bob", rating: 1480 },
  clock: { white_ms: 180000, black_ms: 175000, running: true, timed: true, first_move_ms: null, initial_ms: 180000, increment_ms: 2000 },
  position: { fen: START_FEN, board: startBoard, turn: "w", check: false, ending: null },
  moves: [{ uci: "e2e4", san: "e4" }, { uci: "e7e5", san: "e5" }],
};

beforeEach(() => {
  sockets.length = 0; hashesSeen.length = 0;
  auth.status = "authenticated"; auth.user = viewer;
  sessionStorage.clear();
  accessTokenNow.mockReset();
  accessTokenNow.mockImplementation(async () => { hashesSeen.push(location.hash); return "access-token"; });
  vi.stubGlobal("WebSocket", WatchSocket);
  vi.stubGlobal("fetch", vi.fn(async () => { hashesSeen.push(location.hash); return new Response("{}"); }));
  vi.spyOn(Math, "random").mockReturnValue(0);
  history.replaceState(null, "", `/watch/${gameId}#k=watch-secret`);
});
afterEach(() => { vi.useRealTimers(); history.replaceState(null, "", "/"); });

function renderWatch() {
  render(<MemoryRouter initialEntries={[`/watch/${gameId}`]}><Routes>
    <Route path="watch/:id" element={<WatchPage />} />
    <Route path="login" element={<h1>Sign in</h1>} />
  </Routes></MemoryRouter>);
}

it("strips the key from the address before any request and sends it in the first frame", async () => {
  renderWatch();
  expect(location.hash).toBe("");
  expect(location.pathname).toBe(`/watch/${gameId}`);
  await waitFor(() => expect(sockets).toHaveLength(1));
  expect(hashesSeen.length).toBeGreaterThan(0);
  expect(hashesSeen.every(hash => hash === "")).toBe(true);
  const ws = FakeSocket.latest();
  expect(ws.url).toMatch(new RegExp(`/api/v1/games/${gameId}/watch$`));
  expect(ws.url).not.toContain("watch-secret");
  ws.open();
  expect(JSON.parse(ws.sent[0] ?? "null")).toEqual({ type: "auth", token: "access-token", watch_key: "watch-secret" });
  ws.receive(spectatorState);
  // The key stays in this tab only, so a reload keeps watching (see the reload test).
  expect(sessionStorage.getItem(`chess-watch-key:${gameId}`)).toBe("watch-secret");
  expect(screen.getByRole("heading", { name: "Watching alice vs bob" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "White to move" })).toBeVisible();
  const squares = screen.getAllByRole("button", { name: /^[a-h][1-8],/ });
  expect(squares).toHaveLength(64);
  for (const square of squares) expect(square).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("group", { name: "Chessboard" })).toHaveAttribute("aria-describedby", "replay-help");
  expect(document.getElementById("replay-help")).toBeVisible();
  expect(screen.queryAllByRole("button").filter(button => !button.hasAttribute("data-square")).map(b => b.textContent))
    .toEqual([]); // No move, draw, resign or chat controls.
  expect(screen.queryByText("Select a piece to see its legal moves.")).not.toBeInTheDocument();
  expect(screen.queryByRole("log")).not.toBeInTheDocument();
});

it("states the result in the heading when the game ends", async () => {
  renderWatch();
  await waitFor(() => expect(sockets).toHaveLength(1));
  sockets[0]?.receive({ ...spectatorState, version: 5, status: "finished", result: "0-1", termination: "resignation" });
  expect(screen.getByRole("heading", { name: "Black wins by resignation" })).toBeVisible();
  expect(screen.queryByText("Game over")).toBeNull();
});

it("shows captures and the material lead under each player", async () => {
  renderWatch();
  await waitFor(() => expect(sockets).toHaveLength(1));
  // Black is missing its queen.
  sockets[0]?.receive({ ...spectatorState, position: { ...spectatorState.position, board: startBoard.map(p => p === "q" ? "." : p) } });
  const [black, white] = document.querySelectorAll(".player-strip");
  expect(white).toHaveTextContent("Captured 1 queen. Up 9");
  expect(black?.querySelector(".material")).toBeEmptyDOMElement();
});

it("stops after the server closes normally once the game has ended", async () => {
  vi.useFakeTimers();
  renderWatch();
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  sockets[0]?.receive({ ...spectatorState, version: 5, status: "finished", result: "1-0", termination: "checkmate" });
  sockets[0]?.drop(1000);
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(sockets).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "White wins by checkmate" })).toBeVisible();
  expect(screen.queryByText("Reconnecting…")).not.toBeInTheDocument();
});

it.each([1008, 4403])("shows an invalid-link message on close %i and does not retry", async code => {
  vi.useFakeTimers();
  renderWatch();
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(sockets).toHaveLength(1);
  sockets[0]?.drop(code);
  expect(screen.getByText("This watch link was turned off or replaced.")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(sockets).toHaveLength(1);
  expect(sessionStorage.length).toBe(0);
});

it("keeps watching after a reload, when the address no longer has the key", async () => {
  const first = render(<MemoryRouter initialEntries={[`/watch/${gameId}`]}><Routes>
    <Route path="watch/:id" element={<WatchPage />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(sockets).toHaveLength(1));
  sockets[0]?.open();
  sockets[0]?.receive(spectatorState);
  first.unmount();
  expect(location.hash).toBe("");
  renderWatch();
  await waitFor(() => expect(sockets).toHaveLength(2));
  sockets[1]?.open();
  expect(JSON.parse(sockets[1]?.sent[0] ?? "null")).toMatchObject({ watch_key: "watch-secret" });
  expect(screen.queryByText("This watch link was turned off or replaced.")).not.toBeInTheDocument();
});

it("follows a new link pasted into the same tab, and ignores other hashes", async () => {
  renderWatch();
  await waitFor(() => expect(sockets).toHaveLength(1));
  sockets[0]?.drop(4403);
  expect(screen.getByText("This watch link was turned off or replaced.")).toBeVisible();
  history.replaceState(null, "", "#main-content");
  act(() => { window.dispatchEvent(new Event("hashchange")); });
  expect(location.hash).toBe("#main-content");
  history.replaceState(null, "", "#k=new-secret");
  act(() => { window.dispatchEvent(new Event("hashchange")); });
  expect(location.hash).toBe("");
  await waitFor(() => expect(sockets).toHaveLength(2));
  sockets[1]?.open();
  expect(JSON.parse(sockets[1]?.sent[0] ?? "null")).toMatchObject({ watch_key: "new-secret" });
  sockets[1]?.receive(spectatorState);
  expect(screen.getByRole("heading", { name: "Watching alice vs bob" })).toBeVisible();
});

it("accepts an uppercase game id", async () => {
  render(<MemoryRouter initialEntries={[`/watch/${gameId.toUpperCase()}`]}><Routes>
    <Route path="watch/:id" element={<WatchPage />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(sockets).toHaveLength(1));
  expect(sockets[0]?.url).toContain(`/games/${gameId}/watch`);
  sockets[0]?.receive(spectatorState);
  expect(screen.getByRole("heading", { name: "Watching alice vs bob" })).toBeVisible();
});

it("reconnects after an ordinary drop with the same key", async () => {
  vi.useFakeTimers();
  renderWatch();
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  sockets[0]?.drop(1006);
  expect(screen.getByText("Reconnecting…")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(sockets).toHaveLength(2);
  sockets[1]?.open();
  expect(JSON.parse(sockets[1]?.sent[0] ?? "null")).toMatchObject({ watch_key: "watch-secret" });
});

it("keeps the key and retries with backoff when the server is busy (1013)", async () => {
  vi.useFakeTimers();
  renderWatch();
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  sockets[0]?.drop(1013);
  expect(screen.queryByText("This watch link was turned off or replaced.")).not.toBeInTheDocument();
  expect(screen.getByText("Reconnecting…")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(sockets).toHaveLength(2);
  sockets[1]?.drop(1013);
  await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
  expect(sockets).toHaveLength(2); // Backs off: the second retry waits twice as long.
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(sockets).toHaveLength(3);
  sockets[2]?.open();
  expect(JSON.parse(sockets[2]?.sent[0] ?? "null")).toMatchObject({ watch_key: "watch-secret" });
});

it("treats a malformed key escape as an invalid link instead of crashing", async () => {
  sessionStorage.setItem(`chess-watch-key:${gameId}`, "older-key");
  history.replaceState(null, "", `/watch/${gameId}#k=bad%E0%A4%A`);
  renderWatch();
  expect(location.hash).toBe("");
  expect(screen.getByText("This watch link was turned off or replaced.")).toBeVisible();
  expect(sessionStorage.length).toBe(0);
  await act(async () => { await Promise.resolve(); });
  expect(sockets).toHaveLength(0);
});

it("keeps the key across the sign-in redirect without leaving it in the address", async () => {
  auth.status = "anonymous"; auth.user = null;
  renderWatch();
  expect(screen.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(location.hash).toBe("");
  expect(sessionStorage.getItem(`chess-watch-key:${gameId}`)).toBe("watch-secret");
  expect(sockets).toHaveLength(0);
});
