import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { HomePage } from "../pages/HomePage";
import type { User } from "../types/api";
import { auth, session } from "./authMock";
import { authResult } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));

const { reloadUser } = session;

beforeEach(() => { reloadUser.mockReset(); reloadUser.mockResolvedValue(undefined); auth.user = authResult.user; });

const page = () => render(<MemoryRouter><HomePage /></MemoryRouter>);

it("invites a visitor to create an account or sign in", () => {
  auth.user = null;
  page();
  expect(screen.getByRole("heading", { level: 1, name: "Find a game at your rating" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Create account" })).toHaveAttribute("href", "/register");
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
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
  expect(within(screen.getByRole("article", { name: "Blitz rating" })).getByText("3 rated games")).toBeVisible();
  const rapid = screen.getByRole("article", { name: "Rapid rating" });
  expect(within(rapid).getByText("No rating")).toBeVisible();
  expect(within(rapid).getByText("Starting rating")).toBeVisible();
  expect(screen.getByRole("link", { name: "Find a rated game" })).toHaveAttribute("href", "/play");
  expect(screen.getByRole("link", { name: "Play the computer" })).toHaveAttribute("href", "/games");
  expect(screen.getByRole("link", { name: "Practice board" })).toHaveAttribute("href", "/practice");
});

it("refreshes the account on entry and keeps the shown details if that fails", async () => {
  reloadUser.mockRejectedValueOnce(new Error("offline"));
  page();
  expect(reloadUser).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(screen.getByRole("heading", { level: 1, name: "Welcome, kevin" })).toBeVisible();
  expect(screen.getByText(authResult.user.email)).toBeVisible();
  expect(screen.getByText("Member since October 2026")).toBeVisible();
});
