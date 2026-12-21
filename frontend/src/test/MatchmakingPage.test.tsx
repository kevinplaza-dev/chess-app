import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import * as players from "../api/players";
import { clockDetail, elapsedLabel, MatchmakingPage } from "../pages/MatchmakingPage";
import { auth, session } from "./authMock";
import { authResult, deferred } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));
// The provisional flag comes from the public profile; by default no rating is provisional.
vi.mock("../api/players", async original => ({ ...await original<typeof import("../api/players")>(), getProfile: vi.fn() }));
const getProfile = vi.mocked(players.getProfile);
const profileWith = (provisional: players.Speed[]) => ({
  username: "kevin", avatar_key: null, created_at: "2026-12-01T00:00:00Z", is_me: true, recent_games: [],
  ratings: players.SPEEDS.map(speed => ({ speed, rating: 1200, games: 1, wins: 1, losses: 0, draws: 0, peak: 1200, rank: null,
    provisional: provisional.includes(speed) })),
});

const { authorized, deleteOnExit, reloadUser } = session;
const user = {
  ...authResult.user,
  ratings: authResult.user.ratings.map(row => ({
    ...row,
    rating: row.speed === "blitz" ? 1325 : 1200,
    ...(row.speed === "blitz" ? { wins: 7, losses: 4, draws: 1 } : {}),
  })),
};
const ticket = "11111111-1111-4111-8111-111111111111";
const queued = { state: "queued", ticket_id: ticket, time_control: "3+2" };
const match = { state: "matched", game_id: "22222222-2222-4222-8222-222222222222" };
const idle = { state: "idle" };

beforeEach(() => {
  authorized.mockReset(); deleteOnExit.mockClear();
  reloadUser.mockReset(); reloadUser.mockResolvedValue(undefined);
  auth.user = user;
  getProfile.mockReset(); getProfile.mockResolvedValue(profileWith([]));
});
afterEach(() => { vi.useRealTimers(); });

function renderLobby() {
  return render(<MemoryRouter initialEntries={["/play"]}><Routes>
    <Route path="/play" element={<MatchmakingPage />} />
    <Route path="/games" element={<h1>Private rooms</h1>} />
    <Route path="/games/:id" element={<h1>Matched game</h1>} />
  </Routes></MemoryRouter>);
}

it("joins the selected queue and enters the game returned by the heartbeat", async () => {
  vi.useFakeTimers();
  authorized.mockResolvedValueOnce(idle).mockResolvedValueOnce(queued).mockResolvedValueOnce(match);
  renderLobby();
  await act(async () => {});
  const picker = screen.getByRole("radiogroup", { name: "Time control" });
  // Rapid has no rated games: the stored 1200 is only a starting point, so no number.
  expect(picker).toHaveAccessibleDescription("Rated rapid · 10+0. Your first game sets your rating.");
  fireEvent.click(screen.getByRole("radio", { name: /^3\+2 / }));
  expect(screen.getByRole("radio", { name: /^3\+2 / })).toBeChecked();
  expect(picker).toHaveAccessibleDescription(/^Rated blitz · 3\+2\. Your blitz rating: 1325\./);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find opponent" })); });
  expect(authorized).toHaveBeenNthCalledWith(2, "/matchmaking", expect.anything(), {
    method: "POST", body: JSON.stringify({ time_control: "3+2" }),
  });
  expect(screen.getByRole("heading", { name: "Searching for an opponent" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Rated blitz · 3+2 (3 min + 2 s a move)");
  expect(screen.getByText("Your blitz rating").nextElementSibling).toHaveTextContent("1325");
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  expect(authorized).toHaveBeenNthCalledWith(3, `/matchmaking/${ticket}`, expect.anything(), { method: "PUT" });
  expect(screen.getByRole("heading", { name: "Matched game" })).toBeVisible();
  expect(deleteOnExit).not.toHaveBeenCalled();
});

it("resumes a live search and ignores a heartbeat response after cancellation", async () => {
  vi.useFakeTimers();
  const heartbeat = deferred<typeof queued>();
  authorized.mockResolvedValueOnce(queued).mockReturnValueOnce(heartbeat.promise).mockResolvedValueOnce(idle);
  renderLobby();
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel search" })); });
  expect(authorized).toHaveBeenLastCalledWith(`/matchmaking/${ticket}`, expect.anything(), { method: "DELETE" });
  await act(async () => { heartbeat.resolve(queued); });
  expect(screen.getByRole("status")).toHaveTextContent("Search canceled.");
  expect(screen.getByRole("button", { name: "Find opponent" })).toBeEnabled();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(authorized).toHaveBeenCalledTimes(3);
});

it("opens an existing match on reload", async () => {
  authorized.mockResolvedValueOnce(match);
  renderLobby();
  expect(await screen.findByRole("heading", { name: "Matched game" })).toBeVisible();
  expect(authorized).toHaveBeenCalledTimes(1);
});

it("offers a retry when initial queue status is unavailable", async () => {
  authorized.mockRejectedValueOnce(new Error("Could not reach the server.")).mockResolvedValueOnce(idle);
  renderLobby();
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server.");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("button", { name: "Find opponent" })).toBeEnabled();
});

it("cancels the active ticket when navigating away from the lobby", async () => {
  authorized.mockResolvedValueOnce(queued);
  renderLobby();
  await screen.findByRole("heading", { name: "Searching for an opponent" });
  await userEvent.click(screen.getByRole("link", { name: "start a private game" }));
  expect(screen.getByRole("heading", { name: "Private rooms" })).toBeVisible();
  expect(deleteOnExit).toHaveBeenCalledExactlyOnceWith(`/matchmaking/${ticket}`, user.id);
});

it("cancels a ticket returned by a join that finishes after navigation", async () => {
  const join = deferred<typeof queued>();
  authorized.mockResolvedValueOnce(idle).mockReturnValueOnce(join.promise);
  renderLobby();
  await userEvent.click(await screen.findByRole("button", { name: "Find opponent" }));
  expect(screen.getByRole("button", { name: "Joining…" })).toBeDisabled();
  await userEvent.click(screen.getByRole("link", { name: "start a private game" }));
  expect(deleteOnExit).not.toHaveBeenCalled();
  await act(async () => { join.resolve(queued); });
  expect(deleteOnExit).toHaveBeenCalledExactlyOnceWith(`/matchmaking/${ticket}`, user.id);
});

it("cancels on pagehide, stops polling and checks the queue on a cached return", async () => {
  vi.useFakeTimers();
  authorized.mockResolvedValueOnce(queued).mockResolvedValueOnce(idle);
  const view = renderLobby();
  await act(async () => {});
  expect(screen.getByRole("heading", { name: "Searching for an opponent" })).toBeVisible();
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(deleteOnExit).toHaveBeenCalledExactlyOnceWith(`/matchmaking/${ticket}`, user.id);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(authorized).toHaveBeenCalledTimes(1);
  await act(async () => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  expect(authorized).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Find opponent" })).toBeEnabled();
  view.unmount();
  expect(deleteOnExit).toHaveBeenCalledTimes(1);
});

describe("lobby states", () => {
  const queued = { state: "queued", ticket_id: ticket, time_control: "10+0" };
  beforeEach(() => { vi.useFakeTimers(); });
  const settle = () => act(async () => {});
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("asks a signed-out visitor to sign in and still offers unrated play", () => {
    auth.user = null;
    renderLobby();
    expect(screen.getByRole("heading", { name: "Rated play" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Sign in to play" })).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: "Play the computer" })).toHaveAttribute("href", "/games");
    expect(screen.getByRole("complementary", { name: "Unrated games" })).toHaveTextContent("Both are unrated.");
    expect(authorized).not.toHaveBeenCalled();
  });

  it("shows a status while checking for an existing search", () => {
    authorized.mockReturnValueOnce(new Promise(() => { /* pending */ }));
    getProfile.mockReturnValue(new Promise(() => { /* pending */ }));
    renderLobby();
    expect(screen.getByRole("status")).toHaveTextContent("Checking your search…");
  });

  it("offers each time control as a radio in its speed's group, with that speed's rating", async () => {
    getProfile.mockResolvedValue(profileWith(["bullet"]));
    auth.user = { ...user, ratings: user.ratings.map(row => row.speed === "bullet" ? { ...row, rating: 1216, wins: 1 } : row) };
    authorized.mockResolvedValueOnce(idle);
    renderLobby();
    await settle();
    const picker = screen.getByRole("radiogroup", { name: "Time control" });
    expect(screen.getAllByRole("radio").map(radio => (radio as HTMLInputElement).value)).toEqual(["1+0", "3+2", "5+0", "10+0", "15+10"]);
    expect(screen.getByRole("radio", { name: /^10\+0 / })).toBeChecked();
    const blitz = screen.getByRole("group", { name: "Blitz, your rating 1325, 12 rated games" });
    expect(blitz).toHaveTextContent("132512 rated games");
    expect(within(blitz).getAllByRole("radio").map(radio => radio.getAttribute("value"))).toEqual(["3+2", "5+0"]);
    // Provisional only when the server says so (bullet here), never from a local game count.
    const bullet = screen.getByRole("group", { name: "Bullet, your rating 1216 provisional, 1 rated game" });
    expect(bullet).toHaveTextContent("1216? provisional1 rated game");
    expect(blitz).not.toHaveTextContent("provisional");
    const rapid = screen.getByRole("group", { name: "Rapid, no rated games yet" });
    expect(rapid).toHaveTextContent("No rated games yet");
    expect(rapid).not.toHaveTextContent("1200");
    expect(screen.getByRole("radio", { name: "15+10 15 min + 10 s a move" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "1+0 1 min" }));
    expect(screen.getByRole("radio", { name: "1+0 1 min" })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^10\+0 / })).not.toBeChecked();
    expect(picker).toHaveAccessibleDescription(/^Rated bullet · 1\+0\. Your bullet rating: 1216\./);
  });

  it("locks the time control while the join request runs", async () => {
    authorized.mockResolvedValueOnce(idle).mockReturnValueOnce(new Promise(() => { /* pending */ }));
    renderLobby();
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find opponent" })); });
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
  });

  it("shows no starting 1200 or provisional on the search card for a speed with no rated games", async () => {
    getProfile.mockResolvedValue(profileWith(["rapid"]));
    authorized.mockResolvedValue(queued);
    renderLobby();
    await settle();
    const rating = screen.getByText("Your rapid rating").nextElementSibling;
    expect(rating).toHaveTextContent("No rated games yet");
    expect(rating).not.toHaveTextContent("1200");
    expect(rating).not.toHaveTextContent("provisional");
  });

  it("marks the search card's rating provisional only when the server says so", async () => {
    getProfile.mockResolvedValue(profileWith(["blitz"]));
    authorized.mockResolvedValue({ ...queued, time_control: "3+2" });
    renderLobby();
    await settle();
    expect(screen.getByText("Your blitz rating").nextElementSibling).toHaveTextContent("1325? provisional");
  });

  it("counts the search time and notes a long wait after a minute", async () => {
    authorized.mockResolvedValue(queued);
    renderLobby();
    await settle();
    const elapsed = () => screen.getByText("Searching for").nextElementSibling;
    expect(elapsed()).toHaveTextContent("0:00");
    await advance(5000);
    expect(elapsed()).toHaveTextContent("0:05");
    expect(screen.queryByText(/Few players may be online/)).toBeNull();
    await advance(55_000);
    expect(elapsed()).toHaveTextContent("1:00");
    expect(screen.getByRole("status")).toHaveTextContent("Few players may be online for 10+0 right now.");
  });

  it("keeps the lobby when joining fails and lets the player try again", async () => {
    authorized.mockResolvedValueOnce(idle)
      .mockRejectedValueOnce(new ApiError(429, "Too many searches. Try again in 10 seconds."))
      .mockResolvedValueOnce(queued);
    renderLobby();
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find opponent" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("Too many searches. Try again in 10 seconds.");
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.getByRole("button", { name: "Find opponent" })).toBeEnabled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find opponent" })); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("heading", { name: "Searching for an opponent" })).toBeVisible();
  });

  it("cancels a search and confirms it", async () => {
    const cancel = deferred<unknown>();
    authorized.mockResolvedValueOnce(queued).mockReturnValueOnce(cancel.promise);
    renderLobby();
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel search" })); });
    expect(screen.getByRole("button", { name: "Canceling…" })).toBeDisabled();
    await act(async () => { cancel.resolve(idle); });
    expect(screen.getByRole("status")).toHaveTextContent("Search canceled.");
    expect(screen.getByRole("button", { name: "Find opponent" })).toBeEnabled();
  });

  it("keeps polling while still queued and tells the player when the search ends", async () => {
    authorized.mockResolvedValueOnce(queued).mockResolvedValueOnce(queued).mockResolvedValueOnce(idle);
    renderLobby();
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent("Rated rapid · 10+0 (10 min)Stay on this page to keep searching.");
    await advance(2500);
    expect(authorized).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("heading", { name: "Searching for an opponent" })).toBeVisible();
    await advance(2500);
    expect(authorized).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("status")).toHaveTextContent("Your search ended. Find an opponent to search again.");
    await advance(10_000);
    expect(authorized).toHaveBeenCalledTimes(3);
  });

  it("shows a heartbeat failure, backs off and clears the error once it recovers", async () => {
    authorized.mockResolvedValueOnce(queued)
      .mockRejectedValueOnce(new ApiError(0, "Could not reach the server. Check your connection and try again."))
      .mockResolvedValueOnce(queued);
    renderLobby();
    await settle();
    await advance(2500);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the server.");
    expect(screen.getByRole("alert")).not.toHaveFocus();
    expect(screen.getByRole("button", { name: "Cancel search" })).toBeEnabled();
    await advance(2500);
    expect(authorized).toHaveBeenCalledTimes(2);
    await advance(2500);
    expect(authorized).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cancels a ticket that the initial status check returns after the page was hidden", async () => {
    const status = deferred<unknown>();
    authorized.mockReturnValueOnce(status.promise);
    renderLobby();
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    await act(async () => { status.resolve(queued); });
    expect(deleteOnExit).toHaveBeenCalledExactlyOnceWith(`/matchmaking/${ticket}`, authResult.user.id);
    expect(screen.queryByRole("heading", { name: "Searching for an opponent" })).toBeNull();
  });

  it("keeps the stored ratings when reloading the account fails", async () => {
    reloadUser.mockRejectedValueOnce(new Error("offline"));
    authorized.mockResolvedValueOnce(idle);
    renderLobby();
    await settle();
    expect(screen.getByRole("group", { name: "Blitz, your rating 1325, 12 rated games" })).toBeVisible();
    expect(reloadUser).toHaveBeenCalledOnce();
  });
});

it("spells out a clock and formats elapsed time", () => {
  expect(clockDetail("1+0")).toBe("1 min");
  expect(clockDetail("15+10")).toBe("15 min + 10 s a move");
  expect(elapsedLabel(0)).toBe("0:00");
  expect(elapsedLabel(65.9)).toBe("1:05");
  expect(elapsedLabel(3725)).toBe("1:02:05");
});
