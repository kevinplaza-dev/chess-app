import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { mockServer } from "./fixtures";
import { renderApp } from "./render";

vi.mock("../pages/LeaderboardPage", () => { throw new TypeError("Failed to fetch dynamically imported module"); });

const nav = () => within(screen.getByRole("navigation", { name: "Main navigation" }));

beforeEach(() => { vi.stubGlobal("BroadcastChannel", undefined); });

it("shows a focused retry message inside the app when a page cannot load, instead of a blank page", async () => {
  mockServer({ signedIn: false });
  renderApp("/leaderboard");
  const heading = await screen.findByRole("heading", { level: 1, name: "This page didn't load." });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(screen.getByText("Check your connection, then try again.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  expect(nav().getByRole("link", { name: "Practice" })).toBeVisible();
  expect(document.title).toBe("Leaderboard | Chess Room");
});

it("keeps the header and shows the message when a page fails during in-app navigation", async () => {
  mockServer({ signedIn: false });
  renderApp("/");
  await screen.findByRole("heading", { name: /Your next move/ });
  await userEvent.click(nav().getByRole("link", { name: "Leaderboard" }));
  const heading = await screen.findByRole("heading", { level: 1, name: "This page didn't load." });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(nav().getByRole("link", { name: "Leaderboard" })).toHaveAttribute("aria-current", "page");
});
