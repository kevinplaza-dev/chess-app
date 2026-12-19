import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { z } from "zod";
import { ApiError } from "../api/client";
import { ProfilePage } from "../pages/ProfilePage";
import { authResult } from "./fixtures";

const { authorized, reloadUser, auth } = vi.hoisted(() => ({
  authorized: vi.fn(), reloadUser: vi.fn(), auth: { user: null as typeof authResult.user | null },
}));
const session = { authorized, reloadUser };
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ user: auth.user, status: auth.user ? "authenticated" : "anonymous", session }),
}));

type Json = Record<string, unknown>;
const game: Json = {
  id: "44444444-4444-4444-8444-444444444444", speed: "rapid", time_control: null, color: "black", opponent: "ghost",
  opponent_avatar_key: null, opponent_active: false, result: "1/2-1/2", outcome: "draw", termination: "agreement",
  rating_before: 1250, rating_after: 1250, ended_at: "2026-12-10T12:00:00Z", viewer_can_replay: false,
};
const profile = (overrides: Json = {}): Json => ({
  username: "ada", avatar_key: null, created_at: "2026-12-01T12:00:00Z", is_me: false,
  ratings: [{ speed: "rapid", rating: 1250, games: 1, wins: 0, losses: 0, draws: 1, peak: 1250, rank: null, provisional: true }],
  recent_games: [game],
  ...overrides,
});

/** Answers by path and parses with the schema the page passes, like the real session. */
function serve(handler: (path: string) => unknown) {
  authorized.mockImplementation(async (path: string, schema: z.ZodType) => schema.parse(await handler(path)));
}

beforeEach(() => { authorized.mockReset(); reloadUser.mockReset(); auth.user = authResult.user; });

function page(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/players/:username" element={<ProfilePage />} />
  </Routes></MemoryRouter>);
}

it("shows a loading status before the profile arrives", () => {
  authorized.mockReturnValue(new Promise(() => { /* pending */ }));
  page("/players/ada");
  expect(screen.getByRole("heading", { level: 1, name: "ada" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Loading profile…");
});

it("shows unranked players, missing speeds, an even rating change and a deactivated opponent", async () => {
  serve(path => path.includes("rating-history") ? { speed: "rapid", points: [] } : profile());
  page("/players/ada");
  const ratings = await screen.findByRole("region", { name: "Ratings" });
  expect(within(ratings).getAllByRole("listitem")).toHaveLength(1);
  const rapid = within(ratings).getByRole("heading", { name: "Rapid" }).closest("li");
  expect(rapid).toHaveTextContent("Unranked");
  expect(within(rapid as HTMLElement).queryByRole("link")).toBeNull();
  const games = screen.getByRole("region", { name: "Recent games" });
  expect(within(games).getByText("Draw")).toBeVisible();
  expect(within(games).getByText("±0", { exact: false })).toBeVisible();
  expect(within(games).getByText("· as Black", { exact: false })).toBeVisible();
  expect(within(games).getByText("vs ghost")).toBeVisible();
  expect(within(games).queryByRole("link", { name: "ghost" })).toBeNull();
  expect(within(games).getByText(/^Rapid ·/)).toBeVisible();
});

it("shows a chart error without hiding the rest of the profile, and retries just the chart", async () => {
  let historyCalls = 0;
  serve(path => {
    if (!path.includes("rating-history")) return profile();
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
  serve(path => path === "/users/me/avatar" ? authResult.user
    : path.includes("rating-history") ? { speed: "blitz", points: [] }
    : profile({ username: "kevin", is_me: true, recent_games: [], ratings: [] }));
  page("/players/kevin");
  expect(await screen.findByText("You haven't finished a rated game yet.")).toBeVisible();
});

it("treats a server error as retryable instead of not found", async () => {
  serve(() => { throw new ApiError(500, "Internal error"); });
  page("/players/ada");
  expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't load this profile. Internal error");
  expect(screen.getByRole("heading", { level: 1, name: "ada" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
});
