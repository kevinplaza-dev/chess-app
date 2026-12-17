import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Profile, RecentGame } from "../api/players";
import { ProfilePage } from "../pages/ProfilePage";
import { authResult, json } from "./fixtures";

const { authorized, reloadUser, auth } = vi.hoisted(() => ({
  authorized: vi.fn(), reloadUser: vi.fn(), auth: { user: null as typeof authResult.user | null },
}));
const session = { authorized, reloadUser };
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ user: auth.user, status: auth.user ? "authenticated" : "anonymous", session }),
}));

const gameId = "44444444-4444-4444-8444-444444444444";
const game: RecentGame = {
  id: gameId, speed: "blitz", time_control: "3+2", color: "white", opponent: "grace",
  opponent_avatar_key: null, result: "1-0", outcome: "win", termination: "checkmate",
  rating_before: 1248, rating_after: 1264, ended_at: "2026-12-10T12:00:00Z", viewer_can_replay: false,
};
const rating = (speed: "bullet" | "blitz" | "rapid", games: number) => ({
  speed, rating: games ? 1264 : 1200, games, wins: games ? 6 : 0, losses: games ? 2 : 0, draws: games ? 1 : 0,
  peak: games ? 1270 : 1200, rank: games ? 30 : null, provisional: games < 5,
});
const profile = (overrides: Partial<Profile> = {}): Profile => ({
  username: "ada", avatar_key: null, created_at: "2026-12-01T12:00:00Z", is_me: false,
  ratings: [rating("bullet", 0), rating("blitz", 9), rating("rapid", 0)],
  recent_games: [game, { ...game, id: "55555555-5555-4555-8555-555555555555", outcome: "loss", result: "0-1",
    rating_before: 1256, rating_after: 1248, viewer_can_replay: true, color: "black" }],
  ...overrides,
});
const blitzHistory = [1200, 1216, 1208, 1224, 1240, 1232, 1248, 1256, 1264].map((value, index) => ({
  at: `2026-12-0${index + 1}T12:00:00Z`, rating: value, game_id: `00000000-0000-4000-8000-00000000000${index}`,
}));

/** Routes the mocked session.authorized by path. */
function serve(data: Profile, histories: Partial<Record<string, typeof blitzHistory>> = { blitz: blitzHistory }) {
  authorized.mockImplementation((path: string) => {
    const match = /rating-history\?speed=(\w+)/.exec(path);
    if (match?.[1]) return Promise.resolve({ speed: match[1], points: histories[match[1]] ?? [] });
    if (path.startsWith("/users/")) return Promise.resolve(data);
    if (path === "/users/me/avatar") return Promise.resolve(authResult.user);
    return Promise.reject(new Error(`Unexpected ${path}`));
  });
}

beforeEach(() => {
  authorized.mockReset(); reloadUser.mockReset().mockResolvedValue(undefined);
  auth.user = authResult.user;
});
afterEach(() => { vi.unstubAllGlobals(); });

function page(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/players/:username" element={<ProfilePage />} />
    <Route path="/leaderboard" element={<h1>Leaderboard</h1>} />
  </Routes></MemoryRouter>);
}

it("renders the header, ratings, chart and recent games", async () => {
  serve(profile());
  page("/players/ada");
  expect(await screen.findByRole("heading", { level: 1, name: "ada" })).toHaveAttribute("tabindex", "-1");
  expect(screen.getByText("Member since December 2026")).toBeVisible();
  expect(authorized).toHaveBeenCalledWith("/users/ada", expect.anything());

  const ratings = screen.getByRole("region", { name: "Ratings" });
  const blitz = within(ratings).getByRole("heading", { name: "Blitz" }).closest("li");
  expect(blitz).toHaveTextContent("1264");
  expect(blitz).toHaveTextContent("1270");
  expect(blitz).toHaveTextContent("6 W · 2 L · 1 D");
  expect(blitz).toHaveTextContent("67%");
  expect(within(blitz as HTMLElement).getByRole("link", { name: "Rank 30 on the Blitz leaderboard" }))
    .toHaveAttribute("href", "/leaderboard?speed=blitz&page=2");
  const bullet = within(ratings).getByRole("heading", { name: "Bullet" }).closest("li");
  expect(bullet).toHaveTextContent("1200? provisional");
  expect(bullet).toHaveTextContent("No rated games yet");

  // Default chart speed is the one with the most games.
  expect(await screen.findByRole("img", { name: "Blitz rating went from 1200 to 1264 over 9 games" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Blitz" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Show rating data")).toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Blitz rating after each rated game" })).toBeInTheDocument();

  expect(screen.getAllByRole("link", { name: "grace" })[0]).toHaveAttribute("href", "/players/grace");
  expect(screen.getByText("Win")).toBeVisible();
  expect(screen.getByText("+16", { exact: false })).toBeVisible();
  expect(screen.getByText("\u22128", { exact: false })).toBeVisible();
  // Only the game the viewer played in links to the participant-only replay.
  const replays = screen.getAllByRole("link", { name: "Replay game against grace" });
  expect(replays).toHaveLength(1);
  expect(replays[0]).toHaveAttribute("href", "/history/online/55555555-5555-4555-8555-555555555555");
  expect(screen.queryByRole("heading", { name: "Profile picture" })).toBeNull();
});

it("switches the chart speed and refetches its history", async () => {
  serve(profile());
  page("/players/ada");
  await screen.findByRole("img", { name: /Blitz rating/ });
  await userEvent.click(screen.getByRole("button", { name: "Rapid" }));
  expect(await screen.findByText("No rated rapid games yet")).toBeVisible();
  expect(authorized).toHaveBeenLastCalledWith("/users/ada/rating-history?speed=rapid", expect.anything());
  expect(screen.getByRole("button", { name: "Rapid" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Blitz" })).toHaveAttribute("aria-pressed", "false");
});

it("shows empty states for a player without games", async () => {
  serve(profile({ ratings: [rating("bullet", 0), rating("blitz", 0), rating("rapid", 0)], recent_games: [] }), {});
  page("/players/ada");
  expect(await screen.findByText("No rated blitz games yet")).toBeVisible();
  expect(screen.getByText("@ada hasn't finished a rated game yet.")).toBeVisible();
  expect(screen.getAllByText("No rated games yet")).toHaveLength(3);
});

it("redirects mixed-case usernames to the lowercase URL", async () => {
  serve(profile());
  page("/players/AdA");
  expect(await screen.findByRole("heading", { level: 1, name: "ada" })).toBeVisible();
  expect(authorized).not.toHaveBeenCalledWith("/users/AdA", expect.anything());
});

it("shows Player not found for an unknown username (anonymous public read)", async () => {
  auth.user = null;
  const fetchMock = vi.fn<typeof fetch>(async () => json({ detail: "Player not found" }, 404));
  vi.stubGlobal("fetch", fetchMock);
  page("/players/nobody");
  expect(await screen.findByRole("heading", { level: 1, name: "Player not found" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Browse the leaderboard" })).toHaveAttribute("href", "/leaderboard");
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/v1/users/nobody");
  expect(authorized).not.toHaveBeenCalled();
});

it("shows a retryable load error", async () => {
  authorized.mockRejectedValueOnce(new Error("Database unavailable"));
  page("/players/ada");
  expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't load this profile. Database unavailable");
  serve(profile());
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("heading", { level: 1, name: "ada" })).toBeVisible();
});

it("offers the avatar editor on your own profile, then reloads the user and profile after upload", async () => {
  serve(profile({ username: "kevin", is_me: true, recent_games: [] }));
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() }));
  page("/players/kevin");
  expect(await screen.findByRole("heading", { name: "Profile picture" })).toBeVisible();
  expect(screen.getByText("You haven't finished a rated game yet.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  const profileLoads = () => authorized.mock.calls.filter(([path]) => path === "/users/kevin").length;
  expect(profileLoads()).toBe(1);

  await userEvent.upload(screen.getByLabelText("Choose an image"), new File(["x"], "me.png", { type: "image/png" }));
  await userEvent.click(screen.getByRole("button", { name: "Upload" }));
  expect(await screen.findByText("Avatar updated.")).toBeVisible();
  const upload = authorized.mock.calls.find(([path]) => path === "/users/me/avatar") as [string, unknown, RequestInit];
  expect(upload[2].method).toBe("POST");
  expect(upload[2].body).toBeInstanceOf(FormData);
  expect(reloadUser).toHaveBeenCalledOnce();
  await vi.waitFor(() => { expect(profileLoads()).toBe(2); });
});
