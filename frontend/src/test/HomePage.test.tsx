import { act, render, screen, within } from "@testing-library/react";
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

const { reloadUser } = session;

beforeEach(() => {
  reloadUser.mockReset(); reloadUser.mockResolvedValue(undefined); auth.user = authResult.user;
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
