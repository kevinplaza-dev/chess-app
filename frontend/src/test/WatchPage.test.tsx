import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { WatchPage } from "../pages/WatchPage";

const gameId = "d34b8367-7ab5-4e6f-b55a-613562b9c9f1";
const hashesSeen: string[] = [];
const accessTokenNow = vi.fn();
const session = { accessTokenNow };
const auth = { status: "authenticated", user: { id: "c1f9a0a3-6b2f-4a7e-9a35-6d3a3f0f8e21", username: "viewer" } as unknown };
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ ...auth, session }),
}));

const sockets: FakeSocket[] = [];
class FakeSocket {
  static readonly OPEN = 1;
  readonly sent: string[] = [];
  readyState = FakeSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public readonly url: string) { hashesSeen.push(location.hash); sockets.push(this); }
  send(value: string): void { this.sent.push(value); }
  close(): void { this.readyState = 3; }
  receive(data: unknown): void { act(() => this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent)); }
}
const spectatorState = {
  type: "state", id: gameId, version: 2, activity_version: 0, status: "active", result: "*", termination: null,
  white: { username: "alice", rating: 1500 }, black: { username: "bob", rating: 1480 },
  clock: { white_ms: 180000, black_ms: 175000, running: true, timed: true, first_move_ms: null, initial_ms: 180000, increment_ms: 2000 },
  position: { fen: START_FEN, board: [..."RNBQKBNRPPPPPPPP................................pppppppprnbqkbnr"], turn: "w", check: false, ending: null },
  moves: [{ uci: "e2e4", san: "e4" }, { uci: "e7e5", san: "e5" }],
};

beforeEach(() => {
  sockets.length = 0; hashesSeen.length = 0;
  auth.status = "authenticated";
  sessionStorage.clear();
  accessTokenNow.mockReset();
  accessTokenNow.mockImplementation(async () => { hashesSeen.push(location.hash); return "access-token"; });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", vi.fn(async () => { hashesSeen.push(location.hash); return new Response("{}"); }));
  vi.spyOn(Math, "random").mockReturnValue(0);
  history.replaceState(null, "", `/watch/${gameId}#k=watch-secret`);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); history.replaceState(null, "", "/"); });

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
  const ws = sockets[0];
  if (!ws) throw new Error("Socket missing");
  expect(ws.url).toMatch(new RegExp(`/api/v1/games/${gameId}/watch$`));
  expect(ws.url).not.toContain("watch-secret");
  act(() => ws.onopen?.());
  expect(JSON.parse(ws.sent[0] ?? "null")).toEqual({ type: "auth", token: "access-token", watch_key: "watch-secret" });
  ws.receive(spectatorState);
  expect(sessionStorage.length).toBe(0);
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

it("shows Game over with the result label when the game ends", async () => {
  renderWatch();
  await waitFor(() => expect(sockets).toHaveLength(1));
  sockets[0]?.receive({ ...spectatorState, version: 5, status: "finished", result: "0-1", termination: "resignation" });
  expect(screen.getByRole("heading", { name: "Game over" })).toBeVisible();
  expect(screen.getByText("Black wins by resignation")).toBeVisible();
});

it.each([1008, 4403])("shows an invalid-link message on close %i and does not retry", async code => {
  vi.useFakeTimers();
  renderWatch();
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(sockets).toHaveLength(1);
  act(() => sockets[0]?.onclose?.({ code } as CloseEvent));
  expect(screen.getByText("This watch link is no longer valid")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(sockets).toHaveLength(1);
  expect(sessionStorage.length).toBe(0);
});

it("reconnects after an ordinary drop with the same key", async () => {
  vi.useFakeTimers();
  renderWatch();
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  act(() => sockets[0]?.onclose?.({ code: 1006 } as CloseEvent));
  expect(screen.getByText("Reconnecting…")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(sockets).toHaveLength(2);
  act(() => sockets[1]?.onopen?.());
  expect(JSON.parse(sockets[1]?.sent[0] ?? "null")).toMatchObject({ watch_key: "watch-secret" });
});

it("keeps the key and retries with backoff when the server is busy (1013)", async () => {
  vi.useFakeTimers();
  renderWatch();
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  act(() => sockets[0]?.onclose?.({ code: 1013 } as CloseEvent));
  expect(screen.queryByText("This watch link is no longer valid")).not.toBeInTheDocument();
  expect(screen.getByText("Reconnecting…")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(sockets).toHaveLength(2);
  act(() => sockets[1]?.onclose?.({ code: 1013 } as CloseEvent));
  await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
  expect(sockets).toHaveLength(2); // Backs off: the second retry waits twice as long.
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(sockets).toHaveLength(3);
  act(() => sockets[2]?.onopen?.());
  expect(JSON.parse(sockets[2]?.sent[0] ?? "null")).toMatchObject({ watch_key: "watch-secret" });
});

it("treats a malformed key escape as an invalid link instead of crashing", async () => {
  sessionStorage.setItem(`chess-watch-key:${gameId}`, "older-key");
  history.replaceState(null, "", `/watch/${gameId}#k=bad%E0%A4%A`);
  renderWatch();
  expect(location.hash).toBe("");
  expect(screen.getByText("This watch link is no longer valid")).toBeVisible();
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
