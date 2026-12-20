import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { mockServer } from "./fixtures";
import { renderApp } from "./render";

// Each lazy page module is imported once per file, so each scenario uses its own page.
const gates = vi.hoisted(() => {
  const gate = () => { let open = () => {}; const promise = new Promise<void>(resolve => { open = resolve; }); return { promise, open }; };
  return { appearance: gate(), board: gate() };
});
vi.mock("../pages/LeaderboardPage", () => { throw new TypeError("Failed to fetch dynamically imported module"); });
vi.mock("../pages/AppearancePage", async importOriginal => { await gates.appearance.promise; return importOriginal(); });
vi.mock("../pages/BoardPage", async importOriginal => { await gates.board.promise; return importOriginal(); });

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

it("focuses the heading of a page that finishes loading while nothing else has focus", async () => {
  mockServer({ signedIn: false });
  renderApp("/practice");
  expect(await screen.findByText("Loading the page...")).toBeVisible();
  await act(async () => { gates.board.open(); });
  const heading = await screen.findByRole("heading", { level: 1, name: "Your next move." });
  await waitFor(() => expect(heading).toHaveFocus());
});

it("leaves focus where the user moved it while the page was still loading", async () => {
  mockServer({ signedIn: false });
  renderApp("/appearance");
  expect(await screen.findByText("Loading the page...")).toBeVisible();
  const practice = await nav().findByRole("link", { name: "Practice" });
  practice.focus();
  await act(async () => { gates.appearance.open(); });
  expect(await screen.findByRole("heading", { level: 1, name: "Appearance" })).toBeVisible();
  expect(practice).toHaveFocus();
});

it("prefetches every lazy page and settles even when one of them cannot load", async () => {
  const { prefetchPages } = await import("../App");
  await act(async () => { gates.board.open(); gates.appearance.open(); });
  const results = await prefetchPages();
  expect(results).toHaveLength(10);
  expect(results.filter(result => result.status === "rejected")).toHaveLength(1); // the mocked LeaderboardPage
});
