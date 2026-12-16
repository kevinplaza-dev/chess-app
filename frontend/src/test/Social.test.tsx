import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { GamePage } from "../pages/GamePage";
import { gameStateSchema, resultHeading, spectatorStateSchema } from "../types/api";

const gameId = "d34b8367-7ab5-4e6f-b55a-613562b9c9f1";
const rematchId = "5f0d7a52-0c39-4c5e-9d0e-2c8a1f6f4b11";
const authorized = vi.fn();
const session = { authorized };
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "a470bb38-cf2d-428f-a238-8aa8fc16aaca", username: "white" },
    status: "authenticated",
    session,
  }),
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
  constructor(public readonly url: string) { sockets.push(this); }
  send(value: string): void { this.sent.push(value); }
  close(): void { this.readyState = 3; }
  receive(data: unknown): void { act(() => this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent)); }
  frames(): unknown[] { return this.sent.map(value => JSON.parse(value) as unknown); }
}
const position = {
  fen: START_FEN,
  board: [..."RNBQKBNRPPPPPPPP................................pppppppprnbqkbnr"],
  turn: "w" as const, legal_moves: ["e2e3", "e2e4"], check: false, ending: null,
};
const move = (n: number) => ({ uci: "e2e4", san: `m${n}`, request_id: `0707b229-57fa-4085-8a9e-229a8d3839${String(n).padStart(2, "0")}` });
const moves = (count: number) => Array.from({ length: count }, (_, index) => move(index));
const live = {
  type: "state", id: gameId, version: 2, color: "w", result: "*", status: "active",
  opponent: "blackplayer", rated: true, ai_level: null, position, moves: moves(2),
  activity_version: 0, termination: null, draw_offer: null, presence: { white: true, black: true },
  forfeit: null, rematch: null, watchable: false,
};

beforeEach(() => {
  sockets.length = 0;
  authorized.mockReset();
  authorized.mockResolvedValue({ token: "ticket" });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("crypto", { randomUUID: () => "38a98108-a632-4446-816b-cc6bd08c1f86" });
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function renderGame(state: unknown = live): Promise<FakeSocket> {
  render(<MemoryRouter initialEntries={[`/games/${gameId}`]}><Routes>
    <Route path="games/:id" element={<GamePage />} />
  </Routes></MemoryRouter>);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const ws = sockets[0];
  if (!ws) throw new Error("Socket missing");
  act(() => ws.onopen?.());
  ws.receive(state);
  return ws;
}

describe("state schema", () => {
  it("still parses the pre-phase-11 state shape and the new fields", () => {
    const old = {
      type: "state", id: gameId, version: 0, color: "w", result: "*", position, moves: [],
      status: "active", opponent: "b", rated: false, rating_change: null,
    };
    expect(gameStateSchema.parse(old).termination).toBeUndefined();
    const full = gameStateSchema.parse({ ...live, forfeit: { color: "b", ms: 42000 },
      rematch: { offer_from: "w", game_id: null }, draw_offer: "b" });
    expect(full.forfeit).toEqual({ color: "b", ms: 42000 });
    expect(full.presence).toEqual({ white: true, black: true });
  });

  it("parses a spectator state without legal moves, chat or request ids", () => {
    const spectator = spectatorStateSchema.parse({
      type: "state", id: gameId, version: 3, activity_version: 1, status: "active", result: "*", termination: null,
      white: { username: "alice", rating: 1500 }, black: { username: "bob", rating: null },
      clock: null, position: { fen: START_FEN, board: position.board, turn: "w", check: false, ending: null },
      moves: [{ uci: "e2e4", san: "e4" }],
    });
    expect(spectator.white.username).toBe("alice");
  });
});

describe("result headings", () => {
  it.each([
    ["0-1", "resignation", "Black wins by resignation"],
    ["1-0", "resignation", "White wins by resignation"],
    ["1-0", "checkmate", "White wins by checkmate"],
    ["0-1", "checkmate", "Black wins by checkmate"],
    ["1-0", "timeout", "White wins on time"],
    ["1/2-1/2", "timeout", "Draw on time"],
    ["1/2-1/2", "agreement", "Draw by agreement"],
    ["1/2-1/2", "stalemate", "Draw by stalemate"],
    ["1/2-1/2", "repetition", "Draw by repetition"],
    ["1/2-1/2", "fifty_move", "Draw by the fifty-move rule"],
    ["1/2-1/2", "seventy_five_move", "Draw by the seventy-five-move rule"],
    ["1/2-1/2", "insufficient_material", "Draw by insufficient material"],
    ["1-0", "abandoned", "White wins — Black left the game"],
    ["0-1", "abandoned", "Black wins — White left the game"],
    ["*", "aborted", "Game aborted — first move missed"],
  ])("%s %s → %s", (result, termination, label) => {
    expect(resultHeading(result, termination)).toBe(label);
  });

  it("names who left in an abandoned draw when presence shows it", () => {
    expect(resultHeading("1/2-1/2", "abandoned", "b")).toBe("Draw — Black left the game");
    expect(resultHeading("1/2-1/2", "abandoned", null)).toBe("Draw — a player left the game");
  });

  it("renders the termination heading on the game page", async () => {
    await renderGame({ ...live, version: 9, result: "0-1", status: "finished", termination: "resignation",
      position: { ...position, legal_moves: [] }, rematch: { offer_from: null, game_id: null } });
    expect(screen.getByRole("heading", { name: "Black wins by resignation" })).toBeVisible();
  });
});

it("resigns only after a two-step confirm and Escape cancels", async () => {
  const ws = await renderGame();
  const resign = screen.getByRole("button", { name: "Resign" });
  await userEvent.click(resign);
  expect(screen.getByRole("button", { name: "Confirm resignation" })).toHaveClass("button-primary");
  expect(screen.getByRole("button", { name: "Keep playing" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: "Confirm resignation" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Resign" })).toHaveFocus();
  expect(ws.frames()).toEqual([{ type: "auth", token: "ticket" }]);
  await userEvent.click(screen.getByRole("button", { name: "Resign" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirm resignation" }));
  expect(ws.frames().at(-1)).toEqual({ type: "resign" });
});

it("shows draw banners without moving focus and enforces the decline cool-down", async () => {
  const ws = await renderGame();
  const offer = screen.getByRole("button", { name: "Offer draw" });
  expect(offer).toHaveClass("button-quiet");
  await userEvent.click(offer);
  expect(ws.frames().at(-1)).toEqual({ type: "draw", action: "offer" });
  ws.receive({ ...live, activity_version: 1, draw_offer: "w" });
  expect(screen.getByText("Draw offer sent")).toHaveAttribute("role", "status");
  expect(screen.getByRole("button", { name: "Offer draw" })).toBeDisabled();
  ws.receive({ ...live, activity_version: 2, draw_offer: null });
  expect(screen.getByText("Draw declined")).toBeVisible();
  expect(screen.getByRole("button", { name: "Offer draw" })).toBeDisabled();
  ws.receive({ ...live, version: 3, activity_version: 2, moves: moves(3) });
  expect(screen.getByRole("button", { name: "Offer draw" })).toBeDisabled();
  ws.receive({ ...live, version: 4, activity_version: 2, moves: moves(4) });
  expect(screen.getByRole("button", { name: "Offer draw" })).toBeEnabled();

  const chatInput = screen.getByLabelText("Message");
  chatInput.focus();
  ws.receive({ ...live, version: 4, activity_version: 3, moves: moves(4), draw_offer: "b" });
  expect(screen.getByText("blackplayer offers a draw")).toBeVisible();
  expect(chatInput).toHaveFocus();
  expect(screen.getByRole("button", { name: "Accept draw" })).toHaveClass("button-primary");
  await userEvent.click(screen.getByRole("button", { name: "Decline draw" }));
  expect(ws.frames().at(-1)).toEqual({ type: "draw", action: "decline" });
});

it("offers a rematch, shows the banners and follows an accepted rematch", async () => {
  const ended = { ...live, version: 9, result: "1/2-1/2", status: "finished", termination: "agreement",
    position: { ...position, legal_moves: [] }, rematch: { offer_from: null, game_id: null } };
  const ws = await renderGame(ended);
  expect(screen.getByRole("heading", { name: "Draw by agreement" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Resign" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Offer rematch" }));
  expect(ws.frames().at(-1)).toEqual({ type: "rematch", action: "offer" });
  ws.receive({ ...ended, activity_version: 1, rematch: { offer_from: "w", game_id: null } });
  expect(screen.getByText("Rematch offer sent")).toBeVisible();
  expect(screen.getByRole("button", { name: "Cancel rematch" })).toBeVisible();
  ws.receive({ ...ended, activity_version: 2, rematch: { offer_from: null, game_id: null } });
  expect(screen.getByText("Rematch declined")).toBeVisible();
  ws.receive({ ...ended, activity_version: 3, rematch: { offer_from: "b", game_id: null } });
  expect(screen.getByText("blackplayer offers a rematch")).toBeVisible();
  expect(screen.getByRole("button", { name: "Decline rematch" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Accept rematch" }));
  expect(ws.frames().at(-1)).toEqual({ type: "rematch", action: "accept" });
  ws.receive({ ...ended, activity_version: 4, rematch: { offer_from: null, game_id: rematchId } });
  await waitFor(() => expect(sockets).toHaveLength(2));
  expect(sockets[1]?.url).toContain(`/games/${rematchId}/ws`);
});

it("links to an existing rematch without navigating away from an old game", async () => {
  await renderGame({ ...live, version: 9, result: "1-0", status: "finished", termination: "timeout",
    position: { ...position, legal_moves: [] }, rematch: { offer_from: null, game_id: rematchId } });
  expect(screen.getByRole("heading", { name: "White wins on time" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to rematch" })).toHaveAttribute("href", `/games/${rematchId}`);
  expect(sockets).toHaveLength(1);
});

it("disables every action with a visible reason while reconnecting", async () => {
  const ws = await renderGame({ ...live, draw_offer: "b" });
  act(() => ws.onclose?.({ code: 1006 } as CloseEvent));
  const actions = screen.getByRole("group", { name: "Game actions" });
  for (const button of within(actions).getAllByRole("button")) expect(button).toBeDisabled();
  expect(within(actions).getByText(/^Reconnecting…/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Create watch link" })).toBeDisabled();
});

it("shows presence, the forfeit countdown and the rated-game note", async () => {
  await renderGame({ ...live, presence: { white: true, black: false }, forfeit: { color: "b", ms: 59000 } });
  expect(screen.getByText("blackplayer is offline")).toHaveAttribute("role", "status");
  const timer = screen.getByRole("timer", { name: "Forfeit countdown" });
  expect(timer).toHaveAttribute("aria-live", "off");
  expect(timer).toHaveTextContent(/^blackplayer forfeits in 0:5\d unless they return$/);
  expect(screen.getByText("Rated game: if you leave for 60 seconds while your opponent stays, you lose.")).toBeVisible();
});

describe("focus after the player's own actions", () => {
  it("moves focus to Offer draw after declining and to Resign after offering", async () => {
    const ws = await renderGame({ ...live, draw_offer: "b" });
    await userEvent.click(screen.getByRole("button", { name: "Decline draw" }));
    ws.receive({ ...live, activity_version: 1, draw_offer: null });
    expect(screen.getByRole("button", { name: "Offer draw" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Offer draw" }));
    ws.receive({ ...live, activity_version: 2, draw_offer: "w" });
    expect(screen.getByRole("button", { name: "Offer draw" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Resign" })).toHaveFocus();
  });

  it("moves focus to Offer rematch after resigning, then to Cancel rematch", async () => {
    const ws = await renderGame();
    await userEvent.click(screen.getByRole("button", { name: "Resign" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm resignation" }));
    expect(document.body).toHaveFocus(); // Still waiting for the server.
    const ended = { ...live, version: 3, result: "0-1", status: "finished", termination: "resignation",
      position: { ...position, legal_moves: [] }, rematch: { offer_from: null, game_id: null } };
    ws.receive(ended);
    expect(screen.getByRole("button", { name: "Offer rematch" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Offer rematch" }));
    ws.receive({ ...ended, activity_version: 1, rematch: { offer_from: "w", game_id: null } });
    expect(screen.getByRole("button", { name: "Cancel rematch" })).toHaveFocus();
  });

  it("focuses the result heading when a computer game ends by resignation", async () => {
    const computer = { ...live, ai_level: 2, opponent: "Computer", rated: false, presence: { white: true, black: false } };
    const ws = await renderGame(computer);
    await userEvent.click(screen.getByRole("button", { name: "Resign" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm resignation" }));
    ws.receive({ ...computer, version: 3, result: "0-1", status: "finished", termination: "resignation",
      position: { ...position, legal_moves: [] } });
    expect(screen.getByRole("heading", { name: "Black wins by resignation" })).toHaveFocus();
  });

  it("never moves focus for the opponent's events", async () => {
    const ended = { ...live, version: 9, result: "1-0", status: "finished", termination: "resignation",
      position: { ...position, legal_moves: [] }, rematch: { offer_from: null, game_id: null } };
    const ws = await renderGame({ ...live, draw_offer: "b" });
    ws.receive({ ...live, activity_version: 1, draw_offer: null });
    expect(document.body).toHaveFocus();
    ws.receive(ended);
    expect(document.body).toHaveFocus();
    ws.receive({ ...ended, activity_version: 1, rematch: { offer_from: "b", game_id: null } });
    expect(document.body).toHaveFocus();
  });

  it("cancels the resign confirmation on Escape from outside the action row without moving focus", async () => {
    const ws = await renderGame();
    await userEvent.click(screen.getByRole("button", { name: "Resign" }));
    const input = screen.getByLabelText("Message");
    input.focus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Confirm resignation" })).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    expect(ws.frames()).toEqual([{ type: "auth", token: "ticket" }]);
  });
});

describe("disabled reasons", () => {
  it("explains why Offer draw is disabled before both sides move and after a decline", async () => {
    const ws = await renderGame({ ...live, version: 0, moves: [] });
    const offer = screen.getByRole("button", { name: "Offer draw" });
    expect(offer).toBeDisabled();
    expect(offer).toHaveAccessibleDescription("You can offer a draw after both sides move.");
    ws.receive(live);
    expect(screen.getByRole("button", { name: "Offer draw" })).not.toHaveAttribute("aria-describedby");
    await userEvent.click(screen.getByRole("button", { name: "Offer draw" }));
    ws.receive({ ...live, activity_version: 1, draw_offer: "w" });
    expect(screen.getByRole("button", { name: "Offer draw" })).toHaveAccessibleDescription("Draw offer sent");
    ws.receive({ ...live, activity_version: 2, draw_offer: null });
    expect(screen.getByRole("button", { name: "Offer draw" }))
      .toHaveAccessibleDescription("You can offer a draw again after both sides move.");
  });

  it("shows and announces why the spectator buttons are disabled while reconnecting", async () => {
    const ws = await renderGame();
    act(() => ws.onclose?.({ code: 1006 } as CloseEvent));
    const create = screen.getByRole("button", { name: "Create watch link" });
    expect(create).toBeDisabled();
    expect(create).toHaveAccessibleDescription(/^Reconnecting…/);
    expect(within(screen.getByRole("region", { name: "Spectators" })).getByText(/^Reconnecting…/)).toBeVisible();
  });
});

it("keeps one primary action after a rated game while a rematch is possible", async () => {
  const ended = { ...live, version: 9, result: "1-0", status: "finished", termination: "resignation",
    position: { ...position, legal_moves: [] }, rematch: { offer_from: null, game_id: null } };
  await renderGame(ended);
  expect(screen.getByRole("link", { name: "Find another game" })).toHaveClass("button-quiet");
  expect(screen.getByRole("button", { name: "Offer rematch" })).toBeVisible();
});

it("renders the presence status before presence is known so its first message is announced", async () => {
  const { presence: _presence, ...withoutPresence } = live;
  const ws = await renderGame(withoutPresence);
  const statuses = screen.getAllByRole("status").filter(node => node.classList.contains("presence-line"));
  expect(statuses).toHaveLength(1);
  expect(statuses[0]).toHaveTextContent(/^$/);
  ws.receive({ ...live, activity_version: 1 });
  expect(statuses[0]).toHaveTextContent("blackplayer is online");
});

describe("chat", () => {
  it("shows the empty state inside the log", async () => {
    await renderGame();
    expect(within(screen.getByRole("log", { name: "Chat messages" })).getByText("No messages yet.")).toBeVisible();
  });

  it("counts code points, keeps the draft on an inline error and clears it once confirmed", async () => {
    const ws = await renderGame();
    expect(screen.getByRole("heading", { name: "Chat" })).toBeVisible();
    expect(screen.getByRole("log", { name: "Chat messages" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByText("200 characters left")).toBeVisible();
    const input = screen.getByLabelText("Message");
    await userEvent.type(input, "gg 👍");
    expect(screen.getByText("196 characters left")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(ws.frames().at(-1)).toEqual({ type: "chat", request_id: "38a98108-a632-4446-816b-cc6bd08c1f86", text: "gg 👍" });
    ws.receive({ type: "error", code: "rate_limited", message: "Slow down." });
    expect(screen.getByRole("alert")).toHaveTextContent("Slow down.");
    expect(input).toHaveValue("gg 👍");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    ws.receive({ type: "chat", messages: [{ id: 7, color: "w", text: "gg 👍", sent_at: "2026-12-16T12:00:00Z" }] });
    expect(input).toHaveValue("");
    expect(within(screen.getByRole("log")).getByText("gg 👍")).toBeVisible();
  });

  it("renders markup as text, ignores repeated ids and mutes the opponent locally", async () => {
    const ws = await renderGame();
    const hostile = { id: 1, color: "b", text: "<img src=x onerror=alert(1)>", sent_at: "2026-12-16T12:00:00Z" };
    ws.receive({ type: "chat", messages: [hostile] });
    ws.receive({ type: "chat", messages: [hostile, { ...hostile, id: 2, text: "hello" }] });
    const log = screen.getByRole("log");
    expect(within(log).getAllByRole("listitem")).toHaveLength(2);
    expect(log.querySelector("img")).toBeNull();
    expect(log).toHaveTextContent("<img src=x onerror=alert(1)>");
    await userEvent.click(screen.getByRole("checkbox", { name: "Mute opponent" }));
    expect(within(log).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("is not rendered for computer games", async () => {
    await renderGame({ ...live, ai_level: 2, opponent: "Computer", rated: false, presence: { white: true, black: false } });
    expect(screen.queryByRole("heading", { name: "Chat" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Spectators" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Offer draw" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Resign" })).toBeEnabled();
  });
});

describe("spectator panel", () => {
  it("creates a watch link in a read-only input and copies it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await renderGame();
    authorized.mockResolvedValueOnce({ key: "secret-key" });
    await userEvent.click(screen.getByRole("button", { name: "Create watch link" }));
    expect(authorized).toHaveBeenLastCalledWith(`/games/${gameId}/watch-link`, expect.anything(), { method: "POST" });
    const field = screen.getByLabelText("Watch link");
    expect(field).toHaveAttribute("readonly");
    expect(field).toHaveValue(`${location.origin}/watch/${gameId}#k=secret-key`);
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/watch/${gameId}#k=secret-key`);
    expect(screen.getByText("Link copied")).toHaveAttribute("role", "status");
    writeText.mockRejectedValueOnce(new Error("denied"));
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(screen.getByText("Copy blocked — select the link")).toBeVisible();
    authorized.mockResolvedValueOnce(undefined);
    await userEvent.click(screen.getByRole("button", { name: "Turn off watching" }));
    expect(authorized).toHaveBeenLastCalledWith(`/games/${gameId}/watch-link`, expect.anything(), { method: "DELETE" });
    expect(screen.queryByLabelText("Watch link")).not.toBeInTheDocument();
  });
});
