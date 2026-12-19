import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { ApiError } from "../api/client";
import { GamePage } from "../pages/GamePage";
import { authResult, FakeSocket, startBoard } from "./fixtures";

const gameId = "d34b8367-7ab5-4e6f-b55a-613562b9c9f1";
const newGameId = "5f0d7a52-0c39-4c5e-9d0e-2c8a1f6f4b11";
const { authorized, session, auth } = vi.hoisted(() => {
  const authorized = vi.fn();
  return { authorized, session: { authorized }, auth: { user: null as unknown } };
});
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ user: auth.user, status: auth.user ? "authenticated" : "anonymous", session }),
}));

const sockets = FakeSocket.instances;
const position = { fen: START_FEN, board: startBoard, turn: "w" as const, legal_moves: ["e2e3", "e2e4"], check: false, ending: null };
const move = (n: number) => ({ uci: "e2e4", san: `m${n}`, request_id: `0707b229-57fa-4085-8a9e-229a8d3839${String(n).padStart(2, "0")}` });
const live = {
  type: "state", id: gameId, version: 2, color: "w", result: "*", status: "active",
  opponent: "blackplayer", rated: false, ai_level: null, position, moves: [move(0), move(1)],
  activity_version: 0, termination: null, draw_offer: null, presence: { white: true, black: true },
  forfeit: null, rematch: null, watchable: false,
};
const ended = { ...live, version: 9, result: "0-1", status: "finished", termination: "resignation", position: { ...position, legal_moves: [] } };

beforeEach(() => {
  sockets.length = 0;
  auth.user = authResult.user;
  authorized.mockReset();
  authorized.mockResolvedValue({ token: "ticket" });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("crypto", { randomUUID: () => "38a98108-a632-4446-816b-cc6bd08c1f86" });
  vi.spyOn(Math, "random").mockReturnValue(0);
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => { vi.useRealTimers(); });

function renderAt(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/games" element={<GamePage />} />
    <Route path="/games/:id" element={<GamePage />} />
    <Route path="/login" element={<h1>Sign in page</h1>} />
  </Routes></MemoryRouter>);
}

async function renderGame(state: unknown = live): Promise<FakeSocket> {
  renderAt(`/games/${gameId}`);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const ws = sockets[0];
  if (!ws) throw new Error("Socket missing");
  act(() => ws.onopen?.());
  ws.receive(state);
  return ws;
}

// Room setup

it("creates a private room with a normalised opponent name and the chosen clock", async () => {
  authorized.mockResolvedValueOnce({ id: newGameId }).mockResolvedValue({ token: "ticket" });
  renderAt("/games");
  expect(screen.getByRole("heading", { name: "Create a room" })).toBeVisible();
  await userEvent.type(screen.getByLabelText("Opponent’s username"), "Grace_H");
  await userEvent.selectOptions(screen.getByLabelText("Time control"), "3+2");
  await userEvent.click(screen.getByRole("button", { name: "Create game" }));
  await waitFor(() => expect(sockets).toHaveLength(1));
  expect(authorized.mock.calls[0]?.[0]).toBe("/games");
  expect(JSON.parse(String(authorized.mock.calls[0]?.[2]?.body))).toEqual({ opponent: "grace_h", time_control: "3+2" });
  expect(sockets[0]?.url).toContain(`/games/${newGameId}/ws`);
});

it("does not send a private room request for an invalid username", async () => {
  renderAt("/games");
  await userEvent.type(screen.getByLabelText("Opponent’s username"), "no spaces!");
  expect(screen.getByLabelText("Opponent’s username")).toBeInvalid();
  await userEvent.click(screen.getByRole("button", { name: "Create game" }));
  expect(authorized).not.toHaveBeenCalled();
});

it("explains who moves first for the chosen colour", async () => {
  renderAt("/games");
  expect(screen.getByText("No clock. You move first.")).toBeVisible();
  await userEvent.selectOptions(screen.getByLabelText("Play as"), "b");
  expect(screen.getByText("No clock. The computer moves first.")).toBeVisible();
});

it("focuses a room creation error and disables both forms while creating", async () => {
  let fail: (reason: unknown) => void = () => { throw new Error("Not initialized"); };
  authorized.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  renderAt("/games");
  fireEvent.change(screen.getByLabelText("Opponent’s username"), { target: { value: "nobody" } });
  await userEvent.click(screen.getByRole("button", { name: "Create game" }));
  expect(screen.getByRole("button", { name: "Creating game…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Play computer" })).toBeDisabled();
  expect(screen.getByLabelText("Opponent’s username")).toBeDisabled();
  await act(async () => { fail(new ApiError(404, "No player with that username.")); });
  expect(screen.getByRole("alert")).toHaveTextContent("No player with that username.");
  expect(screen.getByRole("alert")).toHaveFocus();
  expect(screen.getByLabelText("Opponent’s username")).toHaveValue("nobody");
  expect(screen.getByRole("button", { name: "Create game" })).toBeEnabled();
});

it("asks a signed-out visitor to sign in before opening rooms", () => {
  auth.user = null;
  renderAt(`/games/${gameId}`);
  expect(screen.getByRole("heading", { name: "Online rooms" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Sign in to play" })).toHaveAttribute("href", "/login");
  expect(sockets).toHaveLength(0);
});

// Connection failures

it("rejects a malformed game link without connecting", async () => {
  renderAt("/games/not-a-game");
  expect(await screen.findByRole("alert")).toHaveTextContent("Invalid game link");
  expect(authorized).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(0);
});

it.each([401, 403, 404])("stops for good when the ticket request fails with %i", async status => {
  authorized.mockRejectedValue(new ApiError(status, "You are not a player in this game."));
  renderAt(`/games/${gameId}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("You are not a player in this game.");
  expect(screen.getByText("Unavailable")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Loading game…" })).toBeVisible();
  expect(sockets).toHaveLength(0);
  expect(authorized).toHaveBeenCalledOnce();
});

it("keeps retrying after a server error on the ticket request", async () => {
  authorized.mockRejectedValueOnce(new ApiError(503, "Service unavailable"));
  renderAt(`/games/${gameId}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("Service unavailable");
  expect(screen.getByText("Reconnecting…", { exact: true })).toBeVisible();
});

it("stops reconnecting and explains when the server rejects the connection (1008)", async () => {
  const ws = await renderGame();
  vi.useFakeTimers();
  act(() => ws.onclose?.({ code: 1008 } as CloseEvent));
  expect(screen.getByRole("alert")).toHaveTextContent("Connection rejected. Reload to retry.");
  expect(screen.getByText("Disconnected")).toBeVisible();
  expect(within(screen.getByRole("group", { name: "Game actions" })).getByText("Disconnected. Actions are unavailable.")).toBeVisible();
  act(() => { vi.advanceTimersByTime(30_000); });
  expect(sockets).toHaveLength(1);
});

it("shows a server error frame for a rejected move and unlocks the board", async () => {
  const ws = await renderGame({ ...live, moves: [] , version: 0 });
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  expect(ws.frames().at(-1)).toMatchObject({ type: "move", uci: "e2e4", version: 0 });
  ws.receive({ type: "error", code: "illegal_move", message: "That move is not legal." });
  expect(screen.getByRole("alert")).toHaveTextContent("That move is not legal.");
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  expect(screen.getByRole("button", { name: "e4, empty, legal destination" })).toBeVisible();
});

it("drops the connection to fetch a fresh snapshot when a move is never acknowledged", async () => {
  const ws = await renderGame({ ...live, moves: [], version: 0 });
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  expect(ws.readyState).toBe(FakeSocket.OPEN);
  act(() => { vi.advanceTimersByTime(9_999); });
  expect(ws.readyState).toBe(FakeSocket.OPEN);
  act(() => { vi.advanceTimersByTime(1); });
  expect(ws.readyState).toBe(3);
});

it("ignores state frames for a different game", async () => {
  const ws = await renderGame();
  ws.receive({ ...live, id: newGameId, version: 7, opponent: "intruder" });
  expect(screen.queryByText("intruder")).toBeNull();
  expect(screen.getByText("blackplayer")).toBeVisible();
});

// Draws and rematches

it("accepts an opponent's draw offer", async () => {
  const ws = await renderGame({ ...live, draw_offer: "b" });
  expect(screen.getByText("blackplayer offers a draw")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Accept draw" }));
  expect(ws.frames().at(-1)).toEqual({ type: "draw", action: "accept" });
  expect(screen.getByRole("button", { name: "Accept draw" })).toBeDisabled();
});

it("declines an opponent's rematch offer", async () => {
  const ws = await renderGame({ ...ended, rematch: { offer_from: "b", game_id: null } });
  expect(screen.getByText("blackplayer offers a rematch")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Decline rematch" }));
  expect(ws.frames().at(-1)).toEqual({ type: "rematch", action: "decline" });
});

it("cancels your own rematch offer without reporting it as declined", async () => {
  const ws = await renderGame({ ...ended, rematch: { offer_from: "w", game_id: null } });
  await userEvent.click(screen.getByRole("button", { name: "Cancel rematch" }));
  expect(ws.frames().at(-1)).toEqual({ type: "rematch", action: "cancel" });
  ws.receive({ ...ended, activity_version: 1, rematch: { offer_from: null, game_id: null } });
  expect(screen.getByRole("button", { name: "Offer rematch" })).toBeVisible();
  expect(screen.queryByText("Rematch declined")).toBeNull();
});

it("links the opponent's profile and the replay once the game is over", async () => {
  await renderGame(ended);
  expect(screen.getByRole("link", { name: "blackplayer" })).toHaveAttribute("href", "/players/blackplayer");
  expect(screen.getByRole("link", { name: "Replay this game and download PGN" })).toHaveAttribute("href", `/history/online/${gameId}`);
});

// Clocks

it("labels timed games and shows both clocks and the first-move deadline", async () => {
  await renderGame({ ...live, moves: [], version: 0, clock: {
    initial_ms: 180_000, increment_ms: 2000, white_ms: 180_000, black_ms: 175_000,
    running: false, timed: true, first_move_ms: 30_000,
  } });
  expect(screen.getByText(/Unrated · 3\+2/)).toBeVisible();
  expect(screen.getByRole("timer", { name: "White time remaining" })).toHaveTextContent("3:00");
  expect(screen.getByRole("timer", { name: "Black time remaining" })).toHaveTextContent("2:55");
  expect(screen.getByRole("timer", { name: "First move deadline" })).toHaveTextContent("0:30");
  expect(screen.getByText("Clocks keep running while disconnected. Only the server confirms a timeout.")).toBeVisible();
});

// Chat

it("reports a chat message the server never confirms", async () => {
  const ws = await renderGame();
  await userEvent.type(screen.getByLabelText("Message"), "good luck");
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(ws.frames().at(-1)).toMatchObject({ type: "chat", text: "good luck" });
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  act(() => { vi.advanceTimersByTime(10_000); });
  expect(screen.getByRole("alert")).toHaveTextContent("The server did not confirm your message. Try again.");
  expect(screen.getByLabelText("Message")).toHaveValue("good luck");
});

it("shows a chat error frame next to the chat instead of the board", async () => {
  const ws = await renderGame();
  await userEvent.type(screen.getByLabelText("Message"), "hello");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  ws.receive({ type: "error", code: "rate_limited", message: "Slow down a little." });
  const chat = screen.getByRole("region", { name: "Chat" });
  expect(within(chat).getByRole("alert")).toHaveTextContent("Slow down a little.");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
});

it("tells the player when a chat message could not be sent on a closed socket", async () => {
  const ws = await renderGame();
  ws.readyState = 3;
  await userEvent.type(screen.getByLabelText("Message"), "anyone there?");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Not connected. Your message was not sent.");
  expect(ws.frames().some(frame => (frame as { type?: string }).type === "chat")).toBe(false);
});

// Spectators

it("shows a watch link error and replaces the link on request", async () => {
  await renderGame({ ...live, watchable: true });
  expect(screen.getByText(/Watching is on/)).toBeVisible();
  authorized.mockRejectedValueOnce(new ApiError(429, "Too many requests. Try again in 5 seconds."));
  await userEvent.click(screen.getByRole("button", { name: "New link" }));
  expect(within(screen.getByRole("region", { name: "Spectators" })).getByRole("alert")).toHaveTextContent("Try again in 5 seconds.");
  authorized.mockResolvedValueOnce({ key: "fresh-key" });
  await userEvent.click(screen.getByRole("button", { name: "New link" }));
  expect(screen.getByLabelText("Watch link")).toHaveValue(`${location.origin}/watch/${gameId}#k=fresh-key`);
  expect(within(screen.getByRole("region", { name: "Spectators" })).queryByRole("alert")).toBeNull();
});

it("asks the player to copy by hand when the clipboard API is unavailable", async () => {
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  await renderGame();
  authorized.mockResolvedValueOnce({ key: "secret-key" });
  await userEvent.click(screen.getByRole("button", { name: "Create watch link" }));
  await userEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(screen.getByText("Copy blocked — select the link")).toBeVisible();
});
