import { act, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth, session } from "./authMock";
import { authResult, FakeSocket, gameId, liveGame } from "./fixtures";

// Render counts for the parts of the game room that run all game long (docs/perf/FRONTEND_RENDERS.md).
const renders = { board: 0, pieces: 0 };
vi.mock("../auth/AuthProvider", () => import("./authMock"));
vi.mock("../components/Chessboard", async original => {
  const actual = await original<typeof import("../components/Chessboard")>();
  return { Chessboard: (props: Parameters<typeof actual.Chessboard>[0]) => { renders.board += 1; return actual.Chessboard(props); } };
});
vi.mock("../components/Piece", async original => {
  const actual = await original<typeof import("../components/Piece")>();
  return { ...actual, Piece: (props: Parameters<typeof actual.Piece>[0]) => { renders.pieces += 1; return actual.Piece(props); } };
});
const { GamePage } = await import("../pages/GamePage");

const timed = { ...liveGame, clock: { white_ms: 300000, black_ms: 300000, running: true, timed: true, initial_ms: 300000, increment_ms: 2000 } };

beforeEach(() => {
  FakeSocket.instances.length = 0;
  auth.user = authResult.user;
  session.authorized.mockReset();
  session.authorized.mockResolvedValue({ token: "ticket" });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] });
});
afterEach(() => { vi.useRealTimers(); });

it("re-renders only the running clock on a tick and nothing on a heartbeat, and leaves no timers behind", async () => {
  const view = render(<MemoryRouter initialEntries={[`/games/${gameId}`]}><Routes>
    <Route path="/games/:id" element={<GamePage />} /></Routes></MemoryRouter>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const ws = FakeSocket.latest();
  ws.open();
  ws.receive(timed);
  expect(renders.board).toBeGreaterThan(0);
  renders.board = 0; renders.pieces = 0;

  // One act per 100 ms tick, so React commits each tick on its own as in a browser.
  for (let tick = 0; tick < 50; tick++) act(() => vi.advanceTimersByTime(100));
  for (let beat = 0; beat < 5; beat++) ws.receive({ type: "heartbeat" });
  expect(view.getByRole("timer", { name: "White time remaining" })).toHaveTextContent("4:55");
  expect(renders).toEqual({ board: 0, pieces: 0 });

  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
  expect(ws.readyState).toBe(FakeSocket.CLOSED);
});
