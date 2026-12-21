import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { auth, session } from "./authMock";
import {
  authResult, deferred, FakeSocket, gameId, gamePosition as position, installPointerPolyfill, liveGame as live,
} from "./fixtures";
import { GamePage } from "../pages/GamePage";
import { renderGame, renderGamePage as renderAt } from "./render";

// The "In progress" list has its own request and its own tests (ActiveGames.test.tsx).
vi.mock("../components/ActiveGames", () => ({ ActiveGames: () => null, useActiveGames: () => [] }));
vi.mock("../auth/AuthProvider", () => import("./authMock"));

const { authorized } = session;
const newGameId = "5f0d7a52-0c39-4c5e-9d0e-2c8a1f6f4b11";
const sockets = FakeSocket.instances;
const ended = { ...live, version: 9, result: "0-1", status: "finished", termination: "resignation", position: { ...position, legal_moves: [] } };

beforeEach(() => {
  sockets.length = 0;
  auth.user = authResult.user;
  authorized.mockReset();
  authorized.mockResolvedValue({ token: "ticket" });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("crypto", { randomUUID: () => "38a98108-a632-4446-816b-cc6bd08c1f86" });
  vi.spyOn(Math, "random").mockReturnValue(0);
  installPointerPolyfill();
});
afterEach(() => { vi.useRealTimers(); });

// Room setup

it("creates a private room with a normalised opponent name and the chosen clock", async () => {
  authorized.mockResolvedValueOnce({ id: newGameId }).mockResolvedValue({ token: "ticket" });
  renderAt("/games");
  expect(screen.getByRole("heading", { name: "New game" })).toBeVisible();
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
  const creating = deferred<never>();
  authorized.mockReturnValueOnce(creating.promise);
  renderAt("/games");
  fireEvent.change(screen.getByLabelText("Opponent’s username"), { target: { value: "nobody" } });
  await userEvent.click(screen.getByRole("button", { name: "Create game" }));
  expect(screen.getByRole("button", { name: "Creating game…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Start game" })).toBeDisabled();
  expect(screen.getByLabelText("Opponent’s username")).toBeDisabled();
  await act(async () => { creating.reject(new ApiError(404, "No player with that username.")); });
  expect(screen.getByRole("alert")).toHaveTextContent("No player with that username.");
  expect(screen.getByRole("alert")).toHaveFocus();
  expect(screen.getByLabelText("Opponent’s username")).toHaveValue("nobody");
  expect(screen.getByRole("button", { name: "Create game" })).toBeEnabled();
});

it("asks a signed-out visitor to sign in before opening rooms", () => {
  auth.user = null;
  renderAt(`/games/${gameId}`);
  expect(screen.getByRole("heading", { name: "Game" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  expect(sockets).toHaveLength(0);
});

// Connection failures

it("rejects a malformed game link without connecting", async () => {
  renderAt("/games/not-a-game");
  expect(screen.getByRole("heading", { name: "Game not found" })).toHaveFocus();
  expect(screen.getByRole("link", { name: "New game" })).toHaveAttribute("href", "/games");
  expect(screen.queryByText(/Loading|Connecting/)).toBeNull();
  expect(authorized).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(0);
});

it.each([401, 403, 404])("stops for good when the ticket request fails with %i", async status => {
  authorized.mockRejectedValue(new ApiError(status, "You are not a player in this game."));
  renderAt(`/games/${gameId}`);
  expect(await screen.findByRole("heading", { name: "Game not found" })).toHaveFocus();
  expect(screen.getByText(/Only the two players can open this game\./)).toBeVisible();
  expect(screen.getByRole("link", { name: "New game" })).toHaveAttribute("href", "/games");
  expect(screen.queryByText(/Loading|Unavailable/)).toBeNull();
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
  ws.drop(1008);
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
  expect(ws.readyState).toBe(FakeSocket.CLOSED);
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
  await renderGame({ ...live, rated: false, moves: [], version: 0, clock: {
    initial_ms: 180_000, increment_ms: 2000, white_ms: 180_000, black_ms: 175_000,
    running: false, timed: true, first_move_ms: 30_000,
  } });
  expect(screen.getByText(/Unrated · 3\+2/)).toBeVisible();
  expect(screen.getByRole("timer", { name: "White time remaining" })).toHaveTextContent("3:00");
  expect(screen.getByRole("timer", { name: "Black time remaining" })).toHaveTextContent("2:55");
  expect(screen.getByRole("timer", { name: "First move deadline" })).toHaveTextContent("0:30");
  expect(screen.getByText("Your clock keeps running while you’re disconnected.")).toBeVisible();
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
  ws.readyState = FakeSocket.CLOSED;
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
  expect(screen.getByText("Couldn’t copy. Select the link and copy it.")).toBeVisible();
});

// Phase 13.1 review fixes

const uuid = (n: number) => `38a98108-a632-4446-816b-cc6bd08c1f${String(n).padStart(2, "0")}`;
function countUuids() {
  let n = 0;
  vi.stubGlobal("crypto", { randomUUID: () => uuid(n++) });
}
const chatMessage = (id: number, text: string, requestId: string, color = "w") =>
  ({ id, color, text, sent_at: "2026-01-01T00:00:00Z", request_id: requestId });
const chatFrames = (ws: FakeSocket) => ws.frames().filter(frame => (frame as { type?: string }).type === "chat") as { request_id: string; text: string }[];
const offered = { ...ended, rematch: { offer_from: "b", game_id: null } };

function LoginFrom() {
  const from = (useLocation().state as { from?: string } | null)?.from;
  return <p data-testid="login-from">{from}</p>;
}
function renderSignedOut(path: string) {
  auth.user = null;
  render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/games/:id" element={<GamePage />} />
    <Route path="/login" element={<LoginFrom />} />
  </Routes></MemoryRouter>);
}

it("passes the room as the return path on the sign-in link", async () => {
  renderSignedOut(`/games/${gameId}`);
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  await userEvent.click(screen.getByRole("link", { name: "Sign in" }));
  expect(screen.getByTestId("login-from")).toHaveTextContent(`/games/${gameId}`);
});

it("omits the return path on the sign-in link for an invalid room id", async () => {
  renderSignedOut("/games/not-a-game");
  await userEvent.click(screen.getByRole("link", { name: "Sign in" }));
  expect(screen.getByTestId("login-from")).toBeEmptyDOMElement();
});

it("explains too many open tabs when the server refuses the socket with 1013", async () => {
  const ws = await renderGame();
  vi.useFakeTimers();
  ws.drop(1013);
  expect(screen.getByRole("alert")).toHaveTextContent("Too many game tabs are open, or the server is busy. Close another game tab; retrying…");
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(sockets).toHaveLength(2);
});

it("explains that a rematch is unrated, swaps colours and keeps the clock", async () => {
  await renderGame({ ...offered, clock: {
    initial_ms: 600_000, increment_ms: 0, white_ms: 1000, black_ms: 0, running: false, timed: true, first_move_ms: null,
  } });
  const hint = "Rematches are unrated. You swap colours and keep the 10+0 clock.";
  expect(screen.getByText(hint)).toBeVisible();
  expect(screen.getByRole("button", { name: "Accept rematch" })).toHaveAccessibleDescription(hint);
});

it("describes the offer rematch button with the rematch rules", async () => {
  await renderGame({ ...ended, rematch: { offer_from: null, game_id: null } });
  expect(screen.getByRole("button", { name: "Offer rematch" }))
    .toHaveAccessibleDescription("Rematches are unrated. You swap colours and keep the same time control.");
});

it("keeps a rematch error after the follow-up state sync until retry", async () => {
  const ws = await renderGame(offered);
  await userEvent.click(screen.getByRole("button", { name: "Accept rematch" }));
  ws.receive({ type: "error", code: "rate_limited", message: "Too many requests", action: "rematch" });
  ws.receive(offered); // the server resends state after every error
  const controls = screen.getByRole("group", { name: "Game actions" }).parentElement!;
  expect(within(controls).getByRole("alert")).toHaveTextContent("Too many requests");
  await userEvent.click(screen.getByRole("button", { name: "Accept rematch" }));
  expect(screen.queryByText("Too many requests")).toBeNull();
  ws.receive({ type: "error", code: "rate_limited", message: "Too many requests", action: "rematch" });
  ws.receive(offered);
  // The retry cleared it; the repeated failure shows it again (remounting is pinned by "mounts a new alert …").
  expect(within(controls).getByRole("alert")).toHaveTextContent("Too many requests");
  ws.receive({ ...offered, activity_version: 1, rematch: { offer_from: null, game_id: null } });
  expect(screen.queryByText("Too many requests")).toBeNull();
});

it("keeps a draw offer error until dismissed and returns focus to the action row", async () => {
  const ws = await renderGame();
  await userEvent.click(screen.getByRole("button", { name: "Offer draw" }));
  ws.receive({ type: "error", code: "rate_limited", message: "Slow down.", action: "draw" });
  ws.receive(live);
  expect(screen.getByRole("alert")).toHaveTextContent("Slow down.");
  await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Offer draw" })).toHaveFocus();
});

it("keeps a move error after the follow-up state sync", async () => {
  const start = { ...live, moves: [], version: 0 };
  const ws = await renderGame(start);
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  ws.receive({ type: "error", code: "invalid", message: "Invalid or illegal move", action: "move", request_id: uuid(0) });
  ws.receive(start);
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid or illegal move");
});

it("keeps text typed after sending when the ack arrives late", async () => {
  countUuids();
  const ws = await renderGame();
  const input = screen.getByLabelText("Message");
  await userEvent.type(input, "first{Enter}");
  await userEvent.clear(input); // the draft stays until the ack; the player replaces it meanwhile
  await userEvent.type(input, "second");
  ws.receive({ type: "chat", messages: [chatMessage(1, "first", chatFrames(ws)[0]!.request_id)] });
  expect(input).toHaveValue("second");
  expect(input).toHaveFocus();
  expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
});

it("does not treat another tab's message as this tab's ack", async () => {
  countUuids();
  const ws = await renderGame();
  const input = screen.getByLabelText("Message");
  await userEvent.type(input, "mine");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(input).toHaveFocus();
  ws.receive({ type: "chat", messages: [chatMessage(1, "mine", "0b5c2f0e-8f43-4e43-9a7c-7b5a6d1e2f30")] });
  expect(input).toHaveValue("mine");
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  ws.receive({ type: "chat", messages: [chatMessage(2, "mine", chatFrames(ws)[0]!.request_id)] });
  expect(input).toHaveValue("");
});

it("routes a chat error by its action when a move followed the chat", async () => {
  countUuids();
  const ws = await renderGame({ ...live, moves: [], version: 0 });
  await userEvent.type(screen.getByLabelText("Message"), "hi{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  ws.receive({ type: "error", code: "rate_limited", message: "Slow down a little.", action: "chat", request_id: uuid(0) });
  expect(within(screen.getByRole("region", { name: "Chat" })).getByRole("alert")).toHaveTextContent("Slow down a little.");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByLabelText("Message")).toHaveValue("hi");
});

it("retries an unconfirmed message with the same request_id", async () => {
  countUuids();
  const ws = await renderGame();
  await userEvent.type(screen.getByLabelText("Message"), "good luck");
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  act(() => { vi.advanceTimersByTime(10_000); });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const [first, second] = chatFrames(ws);
  expect(second?.request_id).toBe(first?.request_id);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "good luck!" } });
  act(() => { vi.advanceTimersByTime(10_000); });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(chatFrames(ws)[2]?.request_id).not.toBe(first?.request_id);
});

it("acks a pending message found in the reconnect history", async () => {
  countUuids();
  const ws = await renderGame();
  const input = screen.getByLabelText("Message");
  await userEvent.type(input, "still there?{Enter}");
  const requestId = chatFrames(ws)[0]!.request_id;
  vi.useFakeTimers();
  ws.drop();
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  const next = sockets[1]!;
  next.open();
  next.receive(live);
  next.receive({ type: "chat", messages: [chatMessage(1, "still there?", requestId)] });
  expect(input).toHaveValue("");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(chatFrames(next)).toHaveLength(0);
});

// Phase 13.1 review round 2

// The backend accepts any 128-bit UUID (pydantic UUID, no version/variant check) and echoes it back.
const anyUuid = "11111111-1111-1111-1111-111111111111";

it("shows an opponent message whose request_id is a valid but non-RFC-variant UUID", async () => {
  const ws = await renderGame();
  ws.receive({ type: "chat", messages: [chatMessage(1, "hi", anyUuid, "b")] });
  expect(within(screen.getByRole("region", { name: "Chat" })).getByText("hi")).toBeVisible();
  expect(screen.queryByText("Invalid server message")).toBeNull();
  expect(ws.readyState).toBe(FakeSocket.OPEN);
});

it("accepts a state frame whose move request_id is a non-RFC-variant UUID", async () => {
  const ws = await renderGame();
  ws.receive({ ...live, version: live.version + 1, moves: live.moves.map((m, i) => i === 0 ? { ...m, request_id: anyUuid } : m) });
  expect(screen.queryByText("Invalid server message")).toBeNull();
  expect(ws.readyState).toBe(FakeSocket.OPEN);
});

it("does not take a message without a request_id as this tab's ack", async () => {
  const ws = await renderGame();
  await userEvent.type(screen.getByLabelText("Message"), "mine{Enter}");
  ws.receive({ type: "chat", messages: [{ id: 1, color: "w", text: "mine", sent_at: "2026-01-01T00:00:00Z" }] });
  expect(screen.getByLabelText("Message")).toHaveValue("mine");
});

it("drops a stale move error once the game ends", async () => {
  const start = { ...live, moves: [], version: 0 };
  const ws = await renderGame(start);
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  ws.receive({ type: "error", code: "conflict", message: "Not your turn", action: "move", request_id: "38a98108-a632-4446-816b-cc6bd08c1f86" });
  ws.receive(start);
  expect(screen.getByRole("alert")).toHaveTextContent("Not your turn");
  ws.receive({ ...start, version: 1, result: "0-1", status: "finished", termination: "resignation", position: { ...position, legal_moves: [] } });
  expect(screen.queryByText("Not your turn")).toBeNull();
});

it("drops a resign error once the game ends", async () => {
  const ws = await renderGame();
  await userEvent.click(screen.getByRole("button", { name: "Resign" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirm resignation" }));
  ws.receive({ type: "error", code: "rate_limited", message: "Slow down.", action: "resign" });
  ws.receive(live);
  expect(screen.getByRole("alert")).toHaveTextContent("Slow down.");
  ws.receive(ended);
  expect(screen.queryByText("Slow down.")).toBeNull();
});

it("drops a draw error once the draw offer changes", async () => {
  const ws = await renderGame();
  await userEvent.click(screen.getByRole("button", { name: "Offer draw" }));
  ws.receive({ type: "error", code: "rate_limited", message: "Slow down.", action: "draw" });
  ws.receive(live);
  expect(screen.getByRole("alert")).toHaveTextContent("Slow down.");
  ws.receive({ ...live, activity_version: 1, draw_offer: "b" });
  expect(screen.queryByText("Slow down.")).toBeNull();
});

it("mounts a new alert when the same action error repeats", async () => {
  const ws = await renderGame(offered);
  await userEvent.click(screen.getByRole("button", { name: "Accept rematch" }));
  const failure = { type: "error", code: "rate_limited", message: "Too many requests", action: "rematch" };
  ws.receive(failure);
  ws.receive(offered);
  const first = screen.getByText("Too many requests");
  ws.receive(failure); // no retry click in between: the message stays, only the attempt changes
  expect(screen.getByText("Too many requests")).not.toBe(first);
});

it("clears an action error when the player moves", async () => {
  const ws = await renderGame();
  await userEvent.click(screen.getByRole("button", { name: "Offer draw" }));
  ws.receive({ type: "error", code: "rate_limited", message: "Slow down.", action: "draw" });
  ws.receive(live);
  expect(screen.getByRole("alert")).toHaveTextContent("Slow down.");
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  expect(screen.queryByText("Slow down.")).toBeNull();
});

it("shows an error for an unknown action in the page banner, not the action row", async () => {
  const ws = await renderGame();
  ws.receive({ type: "error", code: "invalid", message: "Unknown frame", action: "spectate" });
  expect(screen.getByRole("alert")).toHaveClass("error-banner");
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

it("ignores a chat error for an older request than the one pending", async () => {
  countUuids();
  const ws = await renderGame();
  await userEvent.type(screen.getByLabelText("Message"), "hi{Enter}");
  ws.receive({ type: "error", code: "rate_limited", message: "Slow down a little.", action: "chat", request_id: uuid(9) });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
});

it("clears the chat error when the message is confirmed after all", async () => {
  countUuids();
  const ws = await renderGame();
  await userEvent.type(screen.getByLabelText("Message"), "hi{Enter}");
  ws.receive({ type: "error", code: "unavailable", message: "Try again.", action: "chat", request_id: uuid(0) });
  expect(screen.getByRole("alert")).toHaveTextContent("Try again.");
  ws.receive({ type: "chat", messages: [chatMessage(1, "hi", uuid(0))] });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps a retyped identical draft when the first send is confirmed", async () => {
  countUuids();
  const ws = await renderGame();
  const input = screen.getByLabelText("Message");
  await userEvent.type(input, "gg{Enter}");
  await userEvent.clear(input);
  await userEvent.type(input, "gg");
  ws.receive({ type: "chat", messages: [chatMessage(1, "gg", uuid(0))] });
  expect(input).toHaveValue("gg");
});

it("clears the draft again when a second message is confirmed", async () => {
  countUuids();
  const ws = await renderGame();
  const input = screen.getByLabelText("Message");
  await userEvent.type(input, "one{Enter}");
  ws.receive({ type: "chat", messages: [chatMessage(1, "one", uuid(0))] });
  expect(input).toHaveValue("");
  await userEvent.type(input, "two{Enter}");
  ws.receive({ type: "chat", messages: [chatMessage(2, "two", uuid(1))] });
  expect(input).toHaveValue("");
});

it("keeps an unsent draft and its error when an older message is confirmed late", async () => {
  countUuids();
  const ws = await renderGame();
  const input = screen.getByLabelText("Message");
  await userEvent.type(input, "first");
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  act(() => { vi.advanceTimersByTime(10_000); });
  fireEvent.change(input, { target: { value: "second" } });
  ws.readyState = 2; // CLOSING: the watchdog closed the socket; the page still shows Connected
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Not connected. Your message was not sent.");
  ws.readyState = FakeSocket.OPEN;
  ws.receive({ type: "chat", messages: [chatMessage(1, "first", uuid(0))] });
  expect(input).toHaveValue("second");
  expect(screen.getByRole("alert")).toHaveTextContent("Not connected. Your message was not sent.");
});

it("redirects an uppercase room link to the lowercase room and loads it", async () => {
  renderAt(`/games/${gameId.toUpperCase()}`);
  const ws = await FakeSocket.opened();
  ws.receive(live);
  expect(screen.getByRole("heading", { name: "White to move" })).toBeVisible();
});

it("passes the lowercase room as the return path for an uppercase room link", async () => {
  renderSignedOut(`/games/${gameId.toUpperCase()}`);
  await userEvent.click(screen.getByRole("link", { name: "Sign in" }));
  expect(screen.getByTestId("login-from")).toHaveTextContent(`/games/${gameId}`);
});

it("shows each player's captures and the material lead on their own strip", async () => {
  // White (you) took a black knight; Black took a white pawn: you are 2 ahead.
  const board = [..."RNBQKBNRPPPP.PPP................................pppppppprnbqkb.r"];
  await renderGame({ ...live, position: { ...position, board } });
  const [opponent, mine] = document.querySelectorAll(".player-strip");
  expect(mine).toHaveTextContent("Captured 1 knight. Up 2");
  expect(mine?.querySelector(".material-lead")).toHaveTextContent("+2");
  expect(opponent).toHaveTextContent("Captured 1 pawn");
  expect(opponent?.querySelector(".material-lead")).toBeNull();
});

it("states the result once, then the rating change and next steps in one block", async () => {
  await renderGame({ ...ended, rated: true, rating_change: { before: 1200, after: 1184 } });
  const block = document.querySelector(".game-over")!;
  // The heading carries the result and its reason; the block doesn't repeat it.
  expect(screen.getByRole("heading", { level: 2, name: /wins|Draw/ })).toBeVisible();
  expect(within(block as HTMLElement).queryByText(/^You (won|lost)$|^Draw$/)).toBeNull();
  expect(within(block as HTMLElement).getByText("Your rating: 1200 → 1184 (−16)")).toBeVisible();
  expect(within(block as HTMLElement).getByRole("link", { name: "Find another game" })).toHaveClass("button-primary");
  expect(within(block as HTMLElement).getByRole("link", { name: "Replay this game and download PGN" })).toBeVisible();
});

it("says whose move it is in the tab title, then the result", async () => {
  const start = { ...live, moves: [], version: 0 };
  const ws = await renderGame(start);
  expect(document.title).toBe("Your move · Chess Room");
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  expect(document.title).toBe("Waiting for blackplayer · Chess Room");
  ws.receive(ended);
  expect(document.title).toBe("Black wins by resignation · Chess Room");
});

it("flips the board and both player strips, and back", async () => {
  await renderGame();
  const seen = () => [...document.querySelectorAll(".player-strip .game-player > span:first-child, [data-square='a1'], [data-square='h8']")]
    .map(node => node.getAttribute("data-square") ?? node.textContent);
  expect(seen()).toEqual(["blackplayer", "h8", "a1", "You · White"]);
  await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
  expect(seen()).toEqual(["You · White", "a1", "h8", "blackplayer"]);
  // Moves still go where they are put.
  await userEvent.click(screen.getByRole("button", { name: "e2, White pawn" }));
  await userEvent.click(screen.getByRole("button", { name: "e4, empty, legal destination" }));
  expect(FakeSocket.latest().frames().at(-1)).toMatchObject({ type: "move", uci: "e2e4" });
  await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
  expect(seen()).toEqual(["blackplayer", "h8", "a1", "You · White"]);
});

it("warns that the opponent can replace the watch link", async () => {
  await renderGame();
  authorized.mockResolvedValueOnce({ key: "watch-key" });
  await userEvent.click(screen.getByRole("button", { name: "Create watch link" }));
  expect(await screen.findByText(/Your opponent can replace or turn off this link\./)).toBeVisible();
});
