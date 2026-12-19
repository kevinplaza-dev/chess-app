import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { MatchmakingPage } from "../pages/MatchmakingPage";
import { authResult } from "./fixtures";

const { authorized, deleteOnExit, reloadUser, auth } = vi.hoisted(() => ({
  authorized: vi.fn(), deleteOnExit: vi.fn(), reloadUser: vi.fn(),
  auth: { user: null as unknown },
}));
const session = { authorized, deleteOnExit, reloadUser };
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ user: auth.user, status: auth.user ? "authenticated" : "anonymous", session }),
}));

const ticket = "11111111-1111-4111-8111-111111111111";
const queued = { state: "queued", ticket_id: ticket, time_control: "10+0" };
const idle = { state: "idle" };

beforeEach(() => {
  authorized.mockReset(); deleteOnExit.mockClear();
  reloadUser.mockReset(); reloadUser.mockResolvedValue(undefined);
  auth.user = authResult.user;
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); });

function renderLobby() {
  return render(<MemoryRouter initialEntries={["/play"]}><Routes>
    <Route path="/play" element={<MatchmakingPage />} />
    <Route path="/games/:id" element={<h1>Matched game</h1>} />
  </Routes></MemoryRouter>);
}
const settle = () => act(async () => {});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("asks a signed-out visitor to sign in and still offers unrated play", () => {
  auth.user = null;
  renderLobby();
  expect(screen.getByRole("heading", { name: "Rated play" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Sign in to play" })).toHaveAttribute("href", "/login");
  expect(screen.getByRole("link", { name: "Play computer" })).toHaveAttribute("href", "/games");
  expect(authorized).not.toHaveBeenCalled();
});

it("shows a status while checking for an existing search", () => {
  authorized.mockReturnValueOnce(new Promise(() => { /* pending */ }));
  renderLobby();
  expect(screen.getByRole("status")).toHaveTextContent("Checking your search…");
});

it("describes the time control select with the matching rating", async () => {
  authorized.mockResolvedValueOnce(idle);
  renderLobby();
  await settle();
  const select = screen.getByLabelText("Time control");
  expect(select).toHaveAccessibleDescription("Your rapid rating: 1200");
  fireEvent.change(select, { target: { value: "1+0" } });
  expect(select).toHaveAccessibleDescription("Your bullet rating: 1200");
});

it("keeps the lobby when joining fails and lets the player try again", async () => {
  authorized.mockResolvedValueOnce(idle)
    .mockRejectedValueOnce(new ApiError(429, "Too many searches. Try again in 10 seconds."))
    .mockResolvedValueOnce(queued);
  renderLobby();
  await settle();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find opponent" })); });
  expect(screen.getByRole("alert")).toHaveTextContent("Too many searches. Try again in 10 seconds.");
  expect(screen.getByRole("button", { name: "Find opponent" })).toBeEnabled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find opponent" })); });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("heading", { name: "Searching for an opponent" })).toBeVisible();
});

it("cancels a search and confirms it", async () => {
  let finish: (value: unknown) => void = () => { throw new Error("Not initialized"); };
  authorized.mockResolvedValueOnce(queued).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  renderLobby();
  await settle();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel search" })); });
  expect(screen.getByRole("button", { name: "Canceling…" })).toBeDisabled();
  await act(async () => { finish(idle); });
  expect(screen.getByRole("status")).toHaveTextContent("Search canceled.");
  expect(screen.getByRole("button", { name: "Find opponent" })).toBeEnabled();
});

it("keeps polling while still queued and tells the player when the search ends", async () => {
  authorized.mockResolvedValueOnce(queued).mockResolvedValueOnce(queued).mockResolvedValueOnce(idle);
  renderLobby();
  await settle();
  expect(screen.getByText("Rapid · 10 minutes. Stay on this page to keep searching.")).toBeVisible();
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
  expect(screen.getByRole("button", { name: "Cancel search" })).toBeEnabled();
  await advance(2500);
  expect(authorized).toHaveBeenCalledTimes(2);
  await advance(2500);
  expect(authorized).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("cancels a ticket that the initial status check returns after the page was hidden", async () => {
  let finish: (value: unknown) => void = () => { throw new Error("Not initialized"); };
  authorized.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  renderLobby();
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  await act(async () => { finish(queued); });
  expect(deleteOnExit).toHaveBeenCalledExactlyOnceWith(`/matchmaking/${ticket}`, authResult.user.id);
  expect(screen.queryByRole("heading", { name: "Searching for an opponent" })).toBeNull();
});

it("keeps the stored ratings when reloading the account fails", async () => {
  reloadUser.mockRejectedValueOnce(new Error("offline"));
  authorized.mockResolvedValueOnce(idle);
  renderLobby();
  await settle();
  expect(screen.getByText("Your rapid rating: 1200")).toBeVisible();
  expect(reloadUser).toHaveBeenCalledOnce();
});
