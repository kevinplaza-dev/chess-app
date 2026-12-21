import { act, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { ActiveGames, useActiveGames } from "../components/ActiveGames";
import { GamePage } from "../pages/GamePage";
import { HistoryPage } from "../pages/HistoryPage";
import { auth, session } from "./authMock";
import { authResult, deferred } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));

const { authorized } = session;
const id = "33333333-3333-4333-8333-333333333333";
const other = "44444444-4444-4444-8444-444444444444";
const games = [
  { id, white: "grace", black: "kevin", color: "b", rated: true, time_control: "3+2", fen: START_FEN },
  { id: other, white: "kevin", black: "Computer", color: "w", rated: false, time_control: null, fen: START_FEN },
];

beforeEach(() => {
  auth.user = authResult.user;
  authorized.mockReset();
  authorized.mockImplementation(async (path: string) =>
    path === "/history/active" ? { games } : { items: [], page: 1, has_more: false });
});

const page = (path: string) => render(<MemoryRouter initialEntries={[path]}><Routes>
  <Route path="/games" element={<GamePage />} />
  <Route path="/history" element={<HistoryPage />} />
</Routes></MemoryRouter>);

const Loaded = () => <ActiveGames games={useActiveGames()} />;

it.each(["/games", "/history"])("lists every game in progress on %s with a way back to each", async path => {
  page(path);
  const rows = within(await screen.findByRole("region", { name: "In progress" })).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("vs graceRated · Blitz 3+2 · their moveResume game");
  expect(rows[1]).toHaveTextContent("vs ComputerUnrated · No clock · your moveResume game");
  expect(screen.getByRole("link", { name: "Resume game against grace" })).toHaveAttribute("href", `/games/${id}`);
  expect(screen.getByRole("link", { name: "Resume game against Computer" })).toHaveAttribute("href", `/games/${other}`);
});

it.each([
  ["there are none", async () => ({ games: [] })],
  ["the request fails", async () => { throw new Error("offline"); }],
])("shows nothing when %s", async (_, answer) => {
  authorized.mockImplementation(answer);
  const { container } = render(<Loaded />);
  await act(async () => {});
  expect(container).toBeEmptyDOMElement();
});

it("never shows one player's games to the next one signed in on this page", async () => {
  const late = deferred<unknown>();
  authorized.mockReturnValueOnce(late.promise).mockResolvedValueOnce({ games: [] });
  const view = <MemoryRouter><Loaded /></MemoryRouter>;
  const { rerender } = render(view);
  auth.user = { ...authResult.user, id: "55555555-5555-4555-8555-555555555555", username: "grace" };
  rerender(<MemoryRouter><Loaded /></MemoryRouter>);
  await act(async () => { late.resolve({ games }); });
  expect(screen.queryByRole("region", { name: "In progress" })).toBeNull();
});

it("holds the history list until the games in progress are known, so nothing moves down", async () => {
  const late = deferred<unknown>();
  authorized.mockImplementation((path: string) =>
    path === "/history/active" ? late.promise : Promise.resolve({ items: [], page: 1, has_more: false }));
  page("/history");
  await act(async () => {});
  expect(screen.getByRole("status")).toHaveTextContent("Loading your games");
  expect(screen.queryByRole("combobox", { name: "Show" })).toBeNull();
  await act(async () => { late.resolve({ games }); });
  expect(screen.getByRole("combobox", { name: "Show" })).toBeVisible();
});
