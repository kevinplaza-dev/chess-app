import { cleanup, act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { z } from "zod";
import { ApiError } from "../api/client";
import { profileSchema, ratingHistorySchema } from "../api/players";
import { Layout } from "../components/Layout";
import { endingPhrase, overallRecord, ProfilePage, signed } from "../pages/ProfilePage";
import { auth, session } from "./authMock";
import { authResult, json } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));

const { authorized, reloadUser } = session;

// Fixtures are raw JSON as the backend sends it (not typed with the frontend types), and every mocked
// request runs through the real zod schema the page passes, so contract drift fails these tests.
type Json = Record<string, unknown>;
const gameId = "44444444-4444-4444-8444-444444444444";
const game: Json = {
  id: gameId, speed: "blitz", time_control: "3+2", color: "white", opponent: "grace",
  opponent_avatar_key: null, result: "1-0", outcome: "win", termination: "checkmate",
  rating_before: 1248, rating_after: 1264, ended_at: "2026-12-10T12:00:00Z", viewer_can_replay: false,
};
const rating = (speed: "bullet" | "blitz" | "rapid", games: number): Json => ({
  speed, rating: games ? 1264 : 1200, games, wins: games ? 6 : 0, losses: games ? 2 : 0, draws: games ? 1 : 0,
  peak: games ? 1270 : 1200, rank: games ? 30 : null, provisional: games < 5,
});
const profile = (overrides: Json = {}): Json => ({
  username: "ada", avatar_key: null, created_at: "2026-12-01T12:00:00Z", is_me: false,
  ratings: [rating("bullet", 0), rating("blitz", 9), rating("rapid", 0)],
  recent_games: [game, { ...game, id: "55555555-5555-4555-8555-555555555555", outcome: "loss", result: "0-1",
    rating_before: 1256, rating_after: 1248, viewer_can_replay: true, color: "black" }],
  ...overrides,
});
const blitzHistory = [1200, 1216, 1208, 1224, 1240, 1232, 1248, 1256, 1264].map((value, index) => ({
  at: `2026-12-0${index + 1}T12:00:00Z`, rating: value, game_id: `00000000-0000-4000-8000-00000000000${index}`,
}));

// The loading and error-state tests at the end use a rapid-only profile with one drawn game.
const drawGame: Json = {
  id: "44444444-4444-4444-8444-444444444444", speed: "rapid", time_control: null, color: "black", opponent: "ghost",
  opponent_avatar_key: null, opponent_active: false, result: "1/2-1/2", outcome: "draw", termination: "agreement",
  rating_before: 1250, rating_after: 1250, ended_at: "2026-12-10T12:00:00Z", viewer_can_replay: false,
};
const rapidProfile = (overrides: Json = {}): Json => ({
  username: "ada", avatar_key: null, created_at: "2026-12-01T12:00:00Z", is_me: false,
  ratings: [{ speed: "rapid", rating: 1250, games: 1, wins: 0, losses: 0, draws: 1, peak: 1250, rank: null, provisional: true }],
  recent_games: [drawGame],
  ...overrides,
});

/** session.authorized stand-in: answers by path, then parses with the schema the caller passed. */
function respond(handler: (path: string) => unknown) {
  authorized.mockImplementation(async (path: string, schema: z.ZodType) => schema.parse(await handler(path)));
}
function serve(data: Json | Record<string, Json>, histories: Partial<Record<string, typeof blitzHistory>> = { blitz: blitzHistory }) {
  const profiles = "username" in data ? { [String(data.username)]: data as Json } : data as Record<string, Json>;
  respond((path) => {
    const match = /rating-history\?speed=(\w+)/.exec(path);
    if (match?.[1]) return { speed: match[1], points: histories[match[1]] ?? [] };
    if (path === "/users/me/avatar") return authResult.user;
    const name = /^\/users\/(\w+)$/.exec(path)?.[1];
    if (name && profiles[name]) return profiles[name];
    throw new Error(`Unexpected ${path}`);
  });
}

beforeEach(() => {
  authorized.mockReset(); reloadUser.mockReset().mockResolvedValue(undefined);
  auth.user = authResult.user;
});

function page(path: string, withLayout = false) {
  const profileRoute = <Route path="/players/:username" element={<ProfilePage />} />;
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    {withLayout ? <Route element={<Layout />}>{profileRoute}</Route> : profileRoute}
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
  // One record notation across the app: +W −L =D, spoken in words.
  expect(blitz).toHaveTextContent("6 wins, 2 losses, 1 draw");
  expect(blitz?.querySelector(".profile-record")).toHaveTextContent(/^9 games · \+6 \u22122 =16 wins, 2 losses, 1 draw · 67% won$/);
  // The record is text only: no proportion bar.
  expect(blitz?.querySelector(".profile-record-bar")).toBeNull();
  // The header sums every speed's record.
  expect(screen.getByText(/^9 rated games/)).toHaveTextContent("9 rated games · +6 \u22122 =16 wins, 2 losses, 1 draw");
  // Competition rank can't give a page number (ties), so the link opens the speed's board.
  expect(within(blitz as HTMLElement).getByRole("link", { name: "Rank 30. Open the Blitz leaderboard" }))
    .toHaveAttribute("href", "/leaderboard?speed=blitz");
  // No games: the stored 1200 is a starting point, not a provisional rating.
  const bullet = within(ratings).getByRole("heading", { name: "Bullet" }).closest("li");
  expect(bullet).not.toHaveTextContent("1200");
  expect(bullet).not.toHaveTextContent("provisional");
  expect(bullet).toHaveTextContent("No rated games yet");

  // Default chart speed is the one with the most games.
  expect(await screen.findByText("Blitz rating went from 1200 to 1264 over 9 games.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Blitz" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Show rating data")).toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Blitz rating after each rated game" })).toBeInTheDocument();

  expect(screen.getAllByRole("link", { name: "grace" })[0]).toHaveAttribute("href", "/players/grace");
  // The chart's numbers in words: now, change from the first charted rating, range, games shown.
  const history = screen.getByRole("region", { name: "Rating history" });
  expect(within(history).getByText("Change").nextSibling).toHaveTextContent("+64 from 1200");
  expect(within(history).getByText("Range").nextSibling).toHaveTextContent("1200 to 1264");
  expect(within(history).getByText("Games shown").nextSibling).toHaveTextContent("9");

  // Recent games: a table with one row per game, newest first.
  const games = screen.getByRole("table", { name: "Last 2 rated games, newest first" });
  expect(within(games).getAllByRole("columnheader").map(cell => cell.textContent))
    .toEqual(["Result", "Opponent", "Played as", "Rating", "Game", "Date", "Replay"]);
  const [, first, second] = within(games).getAllByRole("row");
  expect(first).toHaveTextContent(/^Win by checkmate.*vs grace.*as White\+16 to 1264Blitz 3\+2Dec 10, 2026$/);
  expect(second).toHaveTextContent(/^Loss by checkmate.*as Black\u22128 to 1248/);
  // Only the game the viewer played in links to the participant-only replay.
  const replays = screen.getAllByRole("link", { name: "Replay game against grace" });
  expect(replays).toHaveLength(1);
  expect(replays[0]).toHaveAttribute("href", "/history/online/55555555-5555-4555-8555-555555555555");
  expect(screen.queryByRole("heading", { name: "Avatar" })).toBeNull();
});

it("explains a provisional rating once, under the ratings, and only when one is shown", async () => {
  serve(rapidProfile(), { rapid: [] });
  page("/players/ada");
  const ratings = await screen.findByRole("region", { name: "Ratings" });
  expect(within(ratings).getByText("?")).toHaveAttribute("title", "Provisional: fewer than 5 rated games");
  expect(within(ratings).getByText("A ? marks a provisional rating: fewer than 5 rated games.")).toBeVisible();
  cleanup();
  serve(profile());
  page("/players/ada");
  await screen.findByRole("region", { name: "Ratings" });
  expect(screen.queryByText(/marks a provisional rating/)).toBeNull();
});

it("switches the chart speed and refetches its history", async () => {
  serve(profile());
  page("/players/ada");
  await screen.findByText(/Blitz rating went from/);
  await userEvent.click(screen.getByRole("button", { name: "Rapid" }));
  expect(await screen.findByText("No rated rapid games yet")).toBeVisible();
  expect(authorized).toHaveBeenLastCalledWith("/users/ada/rating-history?speed=rapid", expect.anything());
  expect(screen.getByRole("button", { name: "Rapid" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Blitz" })).toHaveAttribute("aria-pressed", "false");
});

it("shows empty states for a player without games", async () => {
  serve(profile({ ratings: [rating("bullet", 0), rating("blitz", 0), rating("rapid", 0)], recent_games: [] }), {});
  page("/players/ada");
  expect(await screen.findByText("@ada hasn't finished a rated game yet.")).toBeVisible();
  // Said once: no per-speed "No rated games yet" columns as well.
  expect(screen.queryByText("No rated games yet")).toBeNull();
  expect(screen.getByRole("region", { name: "Ratings" })).toHaveTextContent("@ada hasn't finished a rated game yet.");
  // One empty state under the ratings: no chart section, history request or empty games list of its own.
  expect(screen.queryByRole("region", { name: "Rating history" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Recent games" })).toBeNull();
  expect(authorized.mock.calls.some(([path]) => String(path).includes("rating-history"))).toBe(false);
  expect(screen.queryByRole("group", { name: "Speed" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Find a rated game" })).toBeNull();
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
  expect(await screen.findByRole("heading", { name: "Avatar" })).toBeVisible();
  expect(screen.getByText("You haven't finished a rated game yet.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Find a rated game" })).toHaveAttribute("href", "/play");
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
  // An avatar change doesn't touch ratings, so the chart isn't refetched.
  expect(authorized.mock.calls.filter(([path]) => String(path).includes("rating-history"))).toHaveLength(1);
});

it("accepts the backend contract, including a game without a time control", async () => {
  const untimed = { ...game, id: "66666666-6666-4666-8666-666666666666", time_control: null };
  expect(profileSchema.safeParse(profile({ recent_games: [untimed] })).success).toBe(true);
  expect(profileSchema.safeParse(profile({ recent_games: [{ ...game, rating_after: null }] })).success).toBe(false);
  expect(ratingHistorySchema.safeParse({ speed: "blitz", points: blitzHistory }).success).toBe(true);
  serve(profile({ recent_games: [untimed] }));
  page("/players/ada");
  const row = (await screen.findByRole("link", { name: "grace" })).closest("tr");
  expect(within(row as HTMLElement).getByRole("cell", { name: "Blitz" })).toBeVisible();
  expect(row).toHaveTextContent("Dec 10, 2026");
  expect(row).not.toHaveTextContent("null");
});

/** Deferred profile responses, resolved by the test in any order. */
function deferProfiles(ready: Record<string, Json>) {
  const waiting: Record<string, (value: Json) => void> = {};
  respond((path) => {
    if (path.includes("rating-history")) return { speed: /speed=(\w+)/.exec(path)?.[1], points: [] };
    const name = /^\/users\/(\w+)$/.exec(path)?.[1] ?? "";
    return ready[name] ?? new Promise<Json>((resolve) => { waiting[name] = resolve; });
  });
  return (name: string, data: Json) => act(async () => { waiting[name]?.(data); });
}

it("focuses the new heading straight away when moving to another profile, and keeps it after load", async () => {
  const finish = deferProfiles({ ada: profile() });
  page("/players/ada", true);
  await screen.findByRole("heading", { level: 2, name: "Recent games" });
  await userEvent.click(screen.getAllByRole("link", { name: "grace" })[0]!);
  // While loading, the h1 already exists, so the layout can focus it.
  const heading = screen.getByRole("heading", { level: 1, name: "grace" });
  expect(heading).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent("Loading profile…");
  await finish("grace", profile({ username: "grace", recent_games: [] }));
  expect(await screen.findByText("@grace hasn't finished a rated game yet.")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "grace" })).toBe(heading);
  expect(heading).toHaveFocus();
});

it("never shows a late response for a profile the viewer has already left", async () => {
  const finish = deferProfiles({ ada: profile() });
  page("/players/ada", true);
  await screen.findByRole("heading", { level: 2, name: "Recent games" });
  await userEvent.click(screen.getAllByRole("link", { name: "grace" })[0]!); // request A (grace) pending
  await userEvent.click(screen.getByRole("link", { name: "@kevin" })); // request B (kevin) pending
  await finish("kevin", profile({ username: "kevin", is_me: true, recent_games: [] }));
  await finish("grace", profile({ username: "grace", recent_games: [] }));
  expect(await screen.findByText("You haven't finished a rated game yet.")).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "kevin" })).toBeVisible();
  expect(screen.queryByText("@grace hasn't finished a rated game yet.")).toBeNull();
});

it("shows a loading status before the profile arrives", () => {
  authorized.mockReturnValue(new Promise(() => { /* pending */ }));
  page("/players/ada");
  expect(screen.getByRole("heading", { level: 1, name: "ada" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Loading profile…");
});

it("shows unranked players, missing speeds, an even rating change and a deactivated opponent", async () => {
  respond(path => path.includes("rating-history") ? { speed: "rapid", points: [] } : rapidProfile());
  page("/players/ada");
  const ratings = await screen.findByRole("region", { name: "Ratings" });
  expect(within(ratings).getAllByRole("listitem")).toHaveLength(1);
  const rapid = within(ratings).getByRole("heading", { name: "Rapid" }).closest("li");
  expect(rapid).toHaveTextContent("Unranked");
  expect(within(rapid as HTMLElement).queryByRole("link")).toBeNull();
  const games = screen.getByRole("region", { name: "Recent games" });
  expect(within(games).getByText("Draw")).toBeVisible();
  expect(within(games).getByText("±0", { exact: false })).toBeVisible();
  expect(within(games).getByText("by agreement")).toBeVisible();
  expect(within(games).getByRole("cell", { name: "as Black" })).toBeVisible();
  expect(within(games).getByText("vs ghost")).toBeVisible();
  expect(within(games).queryByRole("link", { name: "ghost" })).toBeNull();
  // No clock: the game column is the speed alone.
  expect(within(games).getByRole("cell", { name: "Rapid" })).toBeVisible();
});

it("shows a chart error without hiding the rest of the profile, and retries just the chart", async () => {
  let historyCalls = 0;
  respond(path => {
    if (!path.includes("rating-history")) return rapidProfile();
    historyCalls++;
    if (historyCalls === 1) throw new ApiError(503, "Rating history is unavailable.");
    return { speed: "rapid", points: [] };
  });
  page("/players/ada");
  const history = await screen.findByRole("region", { name: "Rating history" });
  expect(await within(history).findByRole("alert")).toHaveTextContent("Rating history is unavailable.");
  expect(screen.getByRole("region", { name: "Recent games" })).toBeVisible();
  const profileCalls = authorized.mock.calls.filter(([path]) => !String(path).includes("rating-history")).length;
  await userEvent.click(within(history).getByRole("button", { name: "Retry" }));
  expect(await within(history).findByText("No rated rapid games yet")).toBeVisible();
  expect(authorized.mock.calls.filter(([path]) => !String(path).includes("rating-history"))).toHaveLength(profileCalls);
});

it("speaks to you on your own profile when you have no games yet", async () => {
  respond(path => path === "/users/me/avatar" ? authResult.user
    : path.includes("rating-history") ? { speed: "blitz", points: [] }
    : rapidProfile({ username: "kevin", is_me: true, recent_games: [], ratings: [] }));
  page("/players/kevin");
  expect(await screen.findByText("You haven't finished a rated game yet.")).toBeVisible();
});

it("treats a server error as retryable instead of not found", async () => {
  respond(() => { throw new ApiError(500, "Internal error"); });
  page("/players/ada");
  expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't load this profile. Internal error");
  expect(screen.getByRole("heading", { level: 1, name: "ada" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
});

it("words endings, signs changes and sums records", () => {
  expect(endingPhrase("resignation")).toBe("by resignation");
  expect(endingPhrase("timeout")).toBe("on time");
  expect(endingPhrase("abandoned")).toBe("a player left");
  expect(endingPhrase("fifty_move")).toBe("by the fifty-move rule");
  expect(endingPhrase("some_new_reason")).toBe("by some new reason");
  expect(endingPhrase(null)).toBeNull();
  expect([signed(16), signed(-8), signed(0)]).toEqual(["+16", "\u22128", "±0"]);
  const entry = { speed: "blitz", rating: 1200, peak: 1200, rank: null, provisional: true } as const;
  expect(overallRecord([{ ...entry, games: 3, wins: 2, losses: 1, draws: 0 }, { ...entry, speed: "rapid", games: 2, wins: 0, losses: 1, draws: 1 }]))
    .toEqual({ games: 5, wins: 2, losses: 2, draws: 1 });
  expect(overallRecord([])).toEqual({ games: 0, wins: 0, losses: 0, draws: 0 });
});
