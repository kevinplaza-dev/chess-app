import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Chessboard } from "../components/Chessboard";
import { WatchPage } from "../pages/WatchPage";
import { auth, session } from "./authMock";
import { authResult, FakeSocket, gameId, gamePosition, installPointerPolyfill, liveGame, move } from "./fixtures";
import { renderGame, renderGamePage } from "./render";

// Game screen rules a one-line change could break without any other test failing.
vi.mock("../auth/AuthProvider", () => import("./authMock"));

const clock = { white_ms: 300000, black_ms: 300000, running: true, timed: true, initial_ms: 300000, increment_ms: 2000 };

beforeEach(() => {
  FakeSocket.instances.length = 0;
  auth.user = authResult.user;
  session.authorized.mockReset();
  session.authorized.mockResolvedValue({ token: "ticket" });
  session.accessTokenNow.mockReset();
  session.accessTokenNow.mockResolvedValue("access-token");
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.spyOn(Math, "random").mockReturnValue(0);
  installPointerPolyfill();
});
afterEach(() => { vi.useRealTimers(); history.replaceState(null, "", "/"); });

// Clocks

/** Connects the page under fake time, delivers `state` with White to move and lets five seconds pass. */
async function fiveSecondsAfter(state: unknown) {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const ws = FakeSocket.latest();
  ws.open();
  ws.receive(state);
  act(() => { vi.advanceTimersByTime(5000); });
}
function expectOnlyWhiteTicked() {
  expect(screen.getByRole("timer", { name: "White time remaining" })).toHaveTextContent("4:55");
  expect(screen.getByRole("timer", { name: "Black time remaining" })).toHaveTextContent("5:00");
}

it("ticks only the clock of the side to move in the game room", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] });
  renderGamePage(`/games/${gameId}`);
  await fiveSecondsAfter({ ...liveGame, clock });
  expectOnlyWhiteTicked();
});

it("ticks only the clock of the side to move for a spectator", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance"] });
  history.replaceState(null, "", `/watch/${gameId}#k=watch-secret`);
  render(<MemoryRouter initialEntries={[`/watch/${gameId}`]}><Routes>
    <Route path="watch/:id" element={<WatchPage />} />
  </Routes></MemoryRouter>);
  await fiveSecondsAfter({
    type: "state", id: gameId, version: 2, activity_version: 0, status: "active", result: "*", termination: null,
    white: { username: "alice", rating: 1500 }, black: { username: "bob", rating: 1480 },
    clock, position: gamePosition, moves: [move(0), move(1)],
  });
  expectOnlyWhiteTicked();
});

// Board

it("shows Black the board from Black's side", async () => {
  await renderGame({ ...liveGame, color: "b" });
  expect(document.querySelector("[data-square]")).toHaveAttribute("data-square", "h1");
});

it("keeps the board locked when a chat or presence frame arrives before the move is confirmed", async () => {
  const ws = await renderGame();
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  expect(ws.frames().at(-1)).toMatchObject({ type: "move", uci: "e2e4" });
  ws.receive({ ...liveGame, activity_version: 1 });
  expect(screen.getByRole("group", { name: "Chessboard" })).toHaveAttribute("aria-busy", "true");
});

it.each([["h4", "ArrowRight"], ["a4", "ArrowLeft"]])("does not wrap from %s to another row on %s", (name, key) => {
  render(<Chessboard state={gamePosition} busy={false} flipped={false} lastMove={null} onMove={vi.fn()} />);
  const edge = screen.getByRole("button", { name: `${name}, empty` });
  act(() => edge.focus());
  fireEvent.keyDown(edge, { key });
  expect(edge).toHaveFocus();
});

// Result, draw offer and forfeit messages

it("shows an unchanged rating without a sign", async () => {
  await renderGame({ ...liveGame, version: 9, status: "finished", result: "1/2-1/2", termination: "agreement",
    rating_change: { before: 2400, after: 2400 } });
  expect(screen.getByText(/2400 → 2400/)).toHaveTextContent(/\(±?0\)$/);
});

it("names the player who left in an abandoned draw", async () => {
  await renderGame({ ...liveGame, version: 9, status: "finished", result: "1/2-1/2", termination: "abandoned",
    presence: { white: true, black: false } });
  expect(screen.getByRole("heading", { name: "Draw. Black left the game" })).toBeVisible();
});

it("does not say a draw offer was declined when a move cleared it", async () => {
  const ws = await renderGame({ ...liveGame, draw_offer: "w" });
  expect(screen.getByText("Draw offer sent")).toBeVisible();
  ws.receive({ ...liveGame, version: 3, activity_version: 1, moves: [move(0), move(1), move(2)] });
  expect(screen.queryByText("Draw offer sent")).not.toBeInTheDocument();
  expect(screen.queryByText("Draw declined")).not.toBeInTheDocument();
});

it("shows no forfeit countdown for your own seat", async () => {
  const ws = await renderGame({ ...liveGame, forfeit: { color: "w", ms: 42000 } });
  expect(screen.queryByRole("timer", { name: "Forfeit countdown" })).not.toBeInTheDocument();
  ws.receive({ ...liveGame, activity_version: 1, forfeit: { color: "b", ms: 42000 } });
  expect(screen.getByRole("timer", { name: "Forfeit countdown" })).toBeVisible();
});
