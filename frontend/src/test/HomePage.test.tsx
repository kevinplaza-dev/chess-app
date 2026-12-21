import { act, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import * as players from "../api/players";
import { HomePage } from "../pages/HomePage";
import type { User } from "../types/api";
import { auth, session } from "./authMock";
import { authResult } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));
// The provisional flag comes from the public profile; left pending unless a test answers it.
vi.mock("../api/players", async original => ({ ...await original<typeof import("../api/players")>(), getProfile: vi.fn() }));
const getProfile = vi.mocked(players.getProfile);

const { authorized, reloadUser } = session;
/** Answers the page's two lists; `undefined` leaves one loading, an Error makes it fail. */
function serve(active?: unknown[] | Error, items?: unknown[] | Error) {
  const answer = (value: unknown[] | Error | undefined, body: (list: unknown[]) => unknown) =>
    value === undefined ? new Promise(() => { /* pending */ }) : value instanceof Error ? Promise.reject(value) : Promise.resolve(body(value));
  authorized.mockImplementation((path: string) => path === "/history/active"
    ? answer(active, games => ({ games })) : answer(items, list => ({ items: list, page: 1, has_more: false })));
}

beforeEach(() => {
  reloadUser.mockReset(); reloadUser.mockResolvedValue(undefined); auth.user = authResult.user;
  authorized.mockReset(); serve();
  getProfile.mockReset(); getProfile.mockReturnValue(new Promise(() => { /* pending */ }));
});

const page = () => render(<MemoryRouter><HomePage /></MemoryRouter>);

it("invites a visitor to create an account or sign in", () => {
  auth.user = null;
  page();
  expect(screen.getByRole("heading", { level: 1, name: "Find a game at your rating" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Create account" })).toHaveAttribute("href", "/register");
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  const clocks = screen.getByRole("region", { name: "Time controls" });
  expect(within(clocks).getByText("3+2")).toHaveAttribute("title", "Blitz · 3 minutes + 2 seconds per move");
  expect(within(clocks).getByText("15+10")).toBeVisible();
  expect(reloadUser).not.toHaveBeenCalled();
});

it("summarises each speed, including unrated and single-game speeds", () => {
  const user: User = { ...authResult.user, ratings: [
    { speed: "bullet", rating: 1180, wins: 0, losses: 1, draws: 0 },
    { speed: "blitz", rating: 1232, wins: 2, losses: 0, draws: 1 },
  ] };
  auth.user = user;
  page();
  const bullet = screen.getByRole("article", { name: "Bullet rating" });
  expect(within(bullet).getByText("1180")).toBeVisible();
  expect(within(bullet).getByText("1 rated game")).toBeVisible();
  const blitz = screen.getByRole("article", { name: "Blitz rating" });
  expect(within(blitz).getByText("3 rated games")).toBeVisible();
  // Chess score notation on screen, words for screen readers.
  expect(within(blitz).getByText("+2 −0 =1")).toHaveAttribute("aria-hidden", "true");
  expect(within(blitz).getByText("2 wins, 0 losses, 1 draw")).toBeInTheDocument();
  expect(within(bullet).getByText("0 wins, 1 loss, 0 draws")).toBeInTheDocument();
  const rapid = screen.getByRole("article", { name: "Rapid rating" });
  expect(within(rapid).getByText("No rated games yet")).toBeVisible();
  expect(within(rapid).queryByText(/\d{3,4}/)).toBeNull();
  expect(screen.getByRole("link", { name: "Find a rated game" })).toHaveAttribute("href", "/play");
  expect(screen.getByRole("link", { name: "Play the computer" })).toHaveAttribute("href", "/games");
  expect(screen.getByRole("link", { name: "Practice board" })).toHaveAttribute("href", "/practice");
});

it("marks a rating provisional when the server says so, as the profile does", async () => {
  auth.user = { ...authResult.user, ratings: [
    { speed: "bullet", rating: 1180, wins: 0, losses: 1, draws: 0 },
    { speed: "blitz", rating: 1232, wins: 4, losses: 2, draws: 1 },
  ] };
  getProfile.mockResolvedValue({
    username: "kevin", avatar_key: null, created_at: "2026-10-01T00:00:00Z", is_me: true, recent_games: [],
    ratings: [
      { speed: "bullet", rating: 1180, games: 1, wins: 0, losses: 1, draws: 0, peak: 1200, rank: 4, provisional: true },
      { speed: "blitz", rating: 1232, games: 7, wins: 4, losses: 2, draws: 1, peak: 1240, rank: 2, provisional: false },
    ],
  });
  page();
  await act(async () => {});
  expect(getProfile).toHaveBeenCalledWith("kevin");
  expect(screen.getByRole("article", { name: "Bullet rating" })).toHaveTextContent("1180? provisional");
  expect(screen.getByRole("article", { name: "Blitz rating" })).not.toHaveTextContent("provisional");
});

it("shows no number for a speed with a stored rating but no rated games, like the profile", () => {
  auth.user = { ...authResult.user, ratings: [{ speed: "blitz", rating: 1200, wins: 0, losses: 0, draws: 0 }] };
  page();
  const blitz = screen.getByRole("article", { name: "Blitz rating" });
  expect(within(blitz).getByText("No rated games yet")).toBeVisible();
  expect(within(blitz).queryByText("1200")).toBeNull();
});

it("refreshes the account on entry and keeps the shown details if that fails", async () => {
  reloadUser.mockRejectedValueOnce(new Error("offline"));
  page();
  expect(reloadUser).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(screen.getByRole("heading", { level: 1, name: "kevin" })).toBeVisible();
  expect(screen.getByText(authResult.user.email)).toBeVisible();
  expect(screen.getByText("Member since October 2026")).toBeVisible();
  expect(screen.getByRole("link", { name: "View public profile" })).toHaveAttribute("href", "/players/kevin");
  expect(screen.getByRole("link", { name: "Classic theme" })).toHaveAttribute("href", "/appearance");
});

// Recent games

const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const finalFen = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
const played = (n: number, overrides: object = {}) => ({
  id: uuid(n), source: "online", white: "kevin", black: "grace", result: "1-0", status: "finished", rated: true,
  time_control: "3+2", ply_count: 4, created_at: "2026-12-20T12:00:00Z", rating_before: 1200, rating_after: 1216,
  final_fen: finalFen, ...overrides,
});
const running = (overrides: object = {}) => ({
  id: uuid(9), white: "Computer", black: "kevin", color: "b", rated: false, time_control: null,
  fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1", ...overrides,
});
const recent = () => screen.findByRole("region", { name: "Recent games" });
const actions = () => [...document.querySelectorAll(".account-actions a")].map(link => [link.textContent, link.getAttribute("href")]);

it("shows the last three finished games from the player's side, skipping aborted ones", async () => {
  serve([], [played(1, { status: "aborted", result: "*" }), played(2),
    played(3, { white: "Computer", black: "kevin", time_control: null, rated: false }), played(4, { result: "1/2-1/2" }), played(5)]);
  page();
  const rows = within(await recent()).getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent("Winvs graceBlitz 3+2Dec 20, 2026Replay");
  expect(rows[1]).toHaveTextContent("Lossvs ComputerNo clock");
  expect(rows[2]).toHaveTextContent("Drawvs grace");
  expect(screen.getAllByRole("link", { name: "Replay your game against grace" })[0]).toHaveAttribute("href", `/history/online/${uuid(2)}`);
  expect(screen.getByRole("link", { name: "All games" })).toHaveAttribute("href", "/history");
  // The final position, the player's own side at the bottom: the last square is h1 for White and a8 for Black.
  const squares = (item: HTMLElement) => [...item.querySelectorAll(".mini-square")];
  expect(squares(rows[0]!)).toHaveLength(64);
  expect(squares(rows[0]!)[0]).toHaveClass("is-light");
  expect(squares(rows[0]!)[39]?.querySelector(".piece-black")).not.toBeNull(); // the queen on h4
  expect(squares(rows[1]!)[24]?.querySelector(".piece-black")).not.toBeNull();
  expect(rows[0]!.querySelector(".board-thumb")).toHaveAttribute("aria-hidden", "true");
  expect(actions()).toEqual([["Find a rated game", "/play"], ["Play the computer", "/games"], ["Practice board", "/practice"]]);
});

it("puts a game in progress first and makes resuming it the main action", async () => {
  serve([running(), running({ id: uuid(8) })], [played(1), played(2), played(3)]);
  page();
  const rows = within(await recent()).getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent("In progress · your movevs ComputerNo clockResume game");
  expect(screen.getByRole("link", { name: "Resume game against Computer" })).toHaveAttribute("href", `/games/${uuid(9)}`);
  expect(actions()).toEqual([["Resume game", `/games/${uuid(9)}`], ["Find a rated game", "/play"], ["Practice board", "/practice"]]);
});

it("offers the computer beside a rated game in progress, since Play would only lead back to it", async () => {
  serve([running({ rated: true, white: "grace", color: "b", time_control: "10+0", fen: finalFen })], new Error("offline"));
  page();
  expect(await recent()).toHaveTextContent("In progress · their movevs graceRapid 10+0Resume game");
  expect(actions()).toEqual([["Resume game", `/games/${uuid(9)}`], ["Play the computer", "/games"], ["Practice board", "/practice"]]);
});

it("tells a new player what the section is for, over the start position", async () => {
  serve([], []);
  page();
  const section = await recent();
  expect(within(section).getByText("No finished games yet")).toBeVisible();
  expect(section.querySelectorAll(".mini-square svg")).toHaveLength(32);
  expect(within(section).queryByRole("link")).toBeNull();
});

it("holds the section's place while the games load, and leaves it out without a banner when they can't", async () => {
  const { unmount } = page();
  expect(document.querySelectorAll(".recent-section .recent-game")).toHaveLength(3);
  expect(screen.queryByRole("region", { name: "Recent games" })).toBeNull();
  unmount();
  serve(new Error("offline"), new Error("offline"));
  page();
  await waitFor(() => expect(document.querySelector(".recent-section")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("heading", { name: "Your ratings" })).toBeVisible();
});

it("still shows finished games when only the games in progress fail, or an older server sends no position", async () => {
  serve(new Error("offline"), [played(1, { final_fen: undefined })]);
  page();
  const section = await recent();
  expect(within(section).getAllByRole("listitem")).toHaveLength(1);
  expect(section.querySelector(".mini-square svg")).toBeNull();
});
