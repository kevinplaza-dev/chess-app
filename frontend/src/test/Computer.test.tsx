import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { GamePage, gameStateSchema } from "../pages/GamePage";
import { MatchmakingPage } from "../pages/MatchmakingPage";
import { authResult } from "./fixtures";

const id = "b239d1e8-d7d6-4af1-89e2-1b3454353392";
const session = { authorized: vi.fn(), deleteOnExit: vi.fn(), reloadUser: vi.fn().mockResolvedValue(undefined) };
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ user: authResult.user, status: "authenticated", session }),
}));

beforeEach(() => { session.authorized.mockReset(); });
afterEach(() => { vi.unstubAllGlobals(); });

function setup(path = "/games") {
  render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/play" element={<MatchmakingPage />} />
    <Route path="/games" element={<GamePage />} />
    <Route path={`/games/${id}`} element={<h1>Game created</h1>} />
  </Routes></MemoryRouter>);
}

it("reaches computer setup from Play and keeps rated and private play available", async () => {
  session.authorized.mockResolvedValueOnce({ state: "idle" });
  setup("/play");
  expect(await screen.findByRole("button", { name: "Find opponent" })).toBeEnabled();
  await userEvent.click(screen.getByRole("link", { name: /play computer/i }));
  const difficulty = screen.getByRole("combobox", { name: "Difficulty" });
  const side = screen.getByRole("combobox", { name: "Play as" });
  expect(within(difficulty).getAllByRole("option").map(o => o.textContent)).toEqual(["Easy", "Medium", "Hard"]);
  expect(within(side).getAllByRole("option").map(o => o.textContent)).toEqual(["White", "Black"]);
  expect(screen.getByLabelText("Opponent’s username")).toBeVisible();
  expect(screen.getByLabelText("Time control")).toBeVisible();
  expect(screen.getByRole("button", { name: "Create game" })).toBeEnabled();
});

it.each([
  { level: 1, color: "w" }, { level: 2, color: "b" }, { level: 3, color: "w" },
])("submits only numeric level $level and human side $color", async ({ level, color }) => {
  session.authorized.mockResolvedValueOnce({ id });
  setup();
  await userEvent.selectOptions(screen.getByLabelText("Difficulty"), String(level));
  await userEvent.selectOptions(screen.getByLabelText("Play as"), color);
  await userEvent.click(screen.getByRole("button", { name: "Play computer" }));
  expect(await screen.findByRole("heading", { name: "Game created" })).toBeVisible();
  expect(session.authorized).toHaveBeenCalledExactlyOnceWith("/games/computer", expect.anything(),
    { method: "POST", body: expect.any(String) });
  expect(JSON.parse(session.authorized.mock.calls[0]?.[2].body)).toEqual({ level, color });
});

it("prevents duplicate creation and preserves the selection for retry after failure", async () => {
  let fail!: (reason: Error) => void;
  session.authorized.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce({ id });
  setup();
  await userEvent.selectOptions(screen.getByLabelText("Difficulty"), "3");
  await userEvent.selectOptions(screen.getByLabelText("Play as"), "b");
  const submit = screen.getByRole("button", { name: "Play computer" });
  await userEvent.click(submit);
  expect(submit).toBeDisabled();
  await userEvent.click(submit);
  expect(session.authorized).toHaveBeenCalledTimes(1);
  await act(async () => { fail(new Error("Too many games.")); });
  expect(screen.getByRole("alert")).toHaveTextContent("Too many games.");
  expect(screen.getByLabelText("Difficulty")).toHaveValue("3");
  expect(screen.getByLabelText("Play as")).toHaveValue("b");
  await userEvent.click(screen.getByRole("button", { name: "Play computer" }));
  expect(await screen.findByRole("heading", { name: "Game created" })).toBeVisible();
});

const opening = {
  type: "state", id, version: 0, color: "b", result: "*", status: "active",
  ai_level: 3, opponent: "Computer", rated: false, rating_change: null,
  player_rating: null, opponent_rating: null, moves: [],
  clock: {
    initial_ms: 600000, increment_ms: 0, white_ms: 600000, black_ms: 600000,
    timed: false, running: false, first_move_ms: null,
  },
  position: {
    fen: START_FEN, turn: "w", check: false, ending: null, legal_moves: ["e2e4"],
    board: [..."RNBQKBNRPPPPPPPP................................pppppppprnbqkbnr"],
  },
};

it("validates the difficulty on incoming game states and accepts multiplayer null", () => {
  for (const ai_level of [1, 2, 3, null]) {
    expect(gameStateSchema.parse({ ...opening, ai_level }).ai_level).toBe(ai_level);
  }
  for (const ai_level of [0, 4, 1.5, "2", true]) {
    expect(gameStateSchema.safeParse({ ...opening, ai_level }).success).toBe(false);
  }
});

it("locks the board during the computer opening and enables Black on its confirmed reply", async () => {
  const send = vi.fn<(data: string) => void>();
  let socket!: FakeSocket;
  class FakeSocket {
    static readonly OPEN = 1;
    readonly readyState = FakeSocket.OPEN;
    readonly send = send;
    readonly close = vi.fn();
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor() { socket = this; }
    receive(state: unknown) {
      act(() => this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(state) })));
    }
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  session.authorized.mockResolvedValueOnce({ token: "test-ticket" });
  render(<MemoryRouter initialEntries={[`/games/${id}`]}><Routes>
    <Route path="/games/:id" element={<GamePage />} />
  </Routes></MemoryRouter>);
  await waitFor(() => expect(socket).toBeDefined());
  act(() => socket.onopen?.());
  socket.receive(opening);
  expect(screen.getByText(/computer is thinking/i)).toBeVisible();
  expect(screen.getByText(/\bHard\b/i)).toBeVisible();
  expect(screen.getByText(/You · Black/)).toBeVisible();
  expect(screen.queryByRole("timer")).not.toBeInTheDocument();
  expect(screen.queryByText(/share this page/i)).not.toBeInTheDocument();
  const pawn = screen.getByRole("button", { name: "e2, White pawn" });
  expect(pawn).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(pawn);
  fireEvent.click(screen.getByRole("button", { name: /^e4,/ }));
  expect(send).toHaveBeenCalledTimes(1); // Authentication only.

  socket.receive({
    ...opening, version: 1,
    moves: [{ uci: "e2e4", san: "e4", request_id: "0707b229-57fa-4085-8a9e-229a8d3839b6" }],
    position: {
      ...opening.position, turn: "b", legal_moves: ["e7e5"],
      fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
      board: [..."RNBQKBNRPPPP.PPP............P...................pppppppprnbqkbnr"],
    },
  });
  expect(screen.queryByText(/computer is thinking/i)).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Black to move" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "e7, Black pawn" }));
  fireEvent.click(screen.getByRole("button", { name: "e5, empty, legal destination" }));
  expect(JSON.parse(send.mock.calls[1]?.[0] ?? "null")).toMatchObject({ type: "move", version: 1, uci: "e7e5" });
});
