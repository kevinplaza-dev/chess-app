import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { authResult, deferred, FakeSocket, gameId, json, mockServer } from "./fixtures";
import { renderApp } from "./render";

const nav = () => within(screen.getByRole("navigation", { name: "Main navigation" }));
const account = () => within(screen.getByRole("navigation", { name: "Account" }));

beforeEach(() => { vi.stubGlobal("BroadcastChannel", undefined); });

it("shows a focused not-found page for unknown addresses with a way back", async () => {
  mockServer({ signedIn: false });
  renderApp("/no/such/page");
  const heading = await screen.findByRole("heading", { name: "Page not found" });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(document.title).toBe("Page not found | Chess Room");
  expect(screen.getByText("/no/such/page")).toBeVisible();
  expect(screen.getByRole("link", { name: "practice board" })).toHaveAttribute("href", "/practice");
  expect(screen.getByRole("link", { name: "leaderboard" })).toHaveAttribute("href", "/leaderboard");
  await userEvent.click(screen.getByRole("link", { name: "Go to the home page" }));
  expect(await screen.findByRole("heading", { name: "Find a game at your rating" })).toBeVisible();
  expect(document.title).toBe("Chess Room");
});

it("restores a signed-in session on load and shows the member navigation", async () => {
  mockServer({ signedIn: true });
  renderApp("/");
  expect(await screen.findByRole("heading", { name: "kevin", level: 1 })).toBeVisible();
  expect(document.title).toBe("Home | Chess Room");
  expect(nav().getByRole("link", { name: "History" })).toHaveAttribute("href", "/history");
  expect(account().getByRole("link", { name: "@kevin" })).toHaveAttribute("href", "/players/kevin");
  expect(account().getByRole("button", { name: "Sign out" })).toBeEnabled();
  expect(account().queryByRole("link", { name: "Sign in" })).toBeNull();
  expect(screen.getByText("kevin@example.com")).toBeVisible();
  expect(screen.getByRole("link", { name: "View public profile" })).toHaveAttribute("href", "/players/kevin");
});

it("shows guest navigation and hides the link to the page you are already on", async () => {
  mockServer({ signedIn: false });
  renderApp("/login");
  expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  expect(account().queryByRole("link", { name: "Sign in" })).toBeNull();
  expect(account().getByRole("link", { name: "Create account" })).toHaveAttribute("href", "/register");
  expect(nav().queryByRole("link", { name: "History" })).toBeNull();
  expect(account().queryByRole("button", { name: "Sign out" })).toBeNull();
  await userEvent.click(account().getByRole("link", { name: "Create account" }));
  await screen.findByRole("heading", { level: 1, name: "Create account" });
  expect(account().getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  expect(account().queryByRole("link", { name: "Create account" })).toBeNull();
});

it("renders no account links while the session is still being checked", async () => {
  // Auth requests share one module-level queue, so settle the refresh before the next test.
  const refresh = deferred<Response>();
  mockServer({ signedIn: false, refresh: () => refresh.promise });
  renderApp("/");
  expect(screen.getByRole("status")).toHaveTextContent("Loading your account…");
  expect(account().getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/appearance"]);
  expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/refresh"))).toBe(true));
  refresh.resolve(json({ detail: "Sign in again." }, 401));
  expect(within(await screen.findByRole("navigation", { name: "Account" })).getByRole("link", { name: "Sign in" })).toBeVisible();
});

it.each([
  ["/history", "Sign in or create an account to see your games."],
  ["/history/import", "Sign in or create an account to import a game."],
  ["/history/online/33333333-3333-4333-8333-333333333333", "Sign in or create an account to see this game."],
])("keeps member-only page %s behind a sign-in link when logged out", async (path, lead) => {
  const fetchMock = mockServer({ signedIn: false });
  renderApp(path);
  expect(await screen.findByText(lead)).toBeVisible();
  expect(within(screen.getByRole("main")).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/history?") || String(url).includes("/history/online"))).toBe(false);
});

it.each([
  ["/play", "Rated play"], ["/games", "New game"], ["/history?page=2&source=online", "Your games"],
])("comes back to %s after signing in from its gate", async (path, heading) => {
  const fetchMock = mockServer({ signedIn: false });
  renderApp(path);
  await screen.findByRole("heading", { level: 1, name: heading });
  await userEvent.click(within(screen.getByRole("main")).getByRole("link", { name: "Sign in" }));
  await userEvent.type(await screen.findByLabelText(/email/i), "kevin@example.com");
  await userEvent.type(screen.getByLabelText(/^password$/i), "a long enough passphrase");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeVisible();
  expect(account().getByRole("button", { name: "Sign out" })).toBeVisible();
  if (path.startsWith("/history")) {
    await waitFor(() => expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(`/api/v1${path}`));
  }
});

it("offers a retry when the session restore fails", async () => {
  let attempts = 0;
  mockServer({
    signedIn: true,
    refresh: () => { attempts++; return attempts === 1 ? json({ detail: "Something broke." }, 500) : json(authResult); },
  });
  renderApp("/");
  expect(await screen.findByRole("alert")).toHaveTextContent("Something broke.");
  expect(document.title).toBe("Chess Room");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "kevin", level: 1 })).toBeVisible();
});

it("treats a 5xx refresh failure as a session error rather than signing out", async () => {
  mockServer({ signedIn: true, refresh: () => json({ detail: "Database unavailable" }, 500) });
  renderApp("/");
  expect(await screen.findByRole("heading", { name: "We couldn't load your account" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Database unavailable");
});

it("keeps the user signed in and explains why when signing out fails", async () => {
  mockServer({ signedIn: true, extra: path => path.endsWith("/logout") ? json({ detail: "Sign-out failed. Try again." }, 500) : undefined });
  renderApp("/");
  await screen.findByRole("heading", { name: "kevin", level: 1 });
  await userEvent.click(account().getByRole("button", { name: "Sign out" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Sign-out failed. Try again.");
  expect(account().getByRole("button", { name: "Sign out" })).toBeEnabled();
  expect(screen.getByRole("heading", { name: "kevin", level: 1 })).toBeVisible();
});

it("disables the sign-out button while the request is pending", async () => {
  const logout = deferred<Response>();
  mockServer({ signedIn: true, extra: path => path.endsWith("/logout") ? logout.promise : undefined });
  renderApp("/");
  await screen.findByRole("heading", { name: "kevin", level: 1 });
  await userEvent.click(account().getByRole("button", { name: "Sign out" }));
  expect(account().getByRole("button", { name: "Signing out…" })).toBeDisabled();
  logout.resolve(json({ message: "Signed out" }));
  expect(await screen.findByRole("heading", { name: "Find a game at your rating" })).toBeVisible();
});

it.each([
  ["/practice", "Practice board", "Practice board"],
  ["/play", "Rated play", "Rated play"],
  ["/history", "Game history", "Your games"],
  ["/leaderboard", "Leaderboard", "Leaderboard"],
])("titles %s as %s and marks current nav items", async (path, title, heading) => {
  mockServer({ signedIn: false, extra: url => url.includes("/board/position") || url.includes("/leaderboard") ? new Promise<Response>(() => { /* pending */ }) : undefined });
  renderApp(path);
  await waitFor(() => expect(document.title).toBe(`${title} | Chess Room`));
  // The title comes from Layout before the page's own chunk has loaded; wait for the page so it settles in this test.
  expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeVisible();
  const leaderboard = nav().getByRole("link", { name: "Leaderboard" });
  if (path === "/leaderboard") expect(leaderboard).toHaveAttribute("aria-current", "page");
  else expect(leaderboard).not.toHaveAttribute("aria-current");
});

// On /play the link is the page itself ("page"); computer and private games sit under Play, so it is the current
// section there ("true") without claiming to be that page.
it.each([
  ["/play", "page"], ["/games", "true"], ["/games/123e4567-e89b-42d3-a456-426614174000", "true"], ["/practice", null],
])("marks Play as current on %s: %s", async (path, current) => {
  mockServer({ signedIn: false, extra: url => url.includes("/board/position") || url.includes("/games") ? new Promise<Response>(() => { /* pending */ }) : undefined });
  renderApp(path);
  const play = nav().getByRole("link", { name: "Play" });
  await waitFor(() => expect(play.getAttribute("aria-current")).toBe(current));
  expect(play).toHaveAttribute("href", "/play");
});

it("provides a skip link to the main content", async () => {
  mockServer({ signedIn: false });
  renderApp("/");
  await screen.findByRole("heading", { name: "Find a game at your rating" });
  expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main-content");
  expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
});

it.each([
  ["signing in", null, "Sign in", null],
  ["registering", "Create account", "Create account", "main"],
  ["registering from the header link", "Create account", "Create account", "header"],
  ["signing in from the header link on /register", "Create account", "Sign in", "header"],
] as const)("returns a signed-out invitee to the game room after %s", async (_name, switchLink, submit, where) => {
  vi.stubGlobal("WebSocket", FakeSocket);
  const fetchMock = mockServer({ signedIn: false });
  renderApp(`/games/${gameId}`);
  await screen.findByText("Sign in or create an account to join this game.");
  await userEvent.click(within(screen.getByRole("main")).getByRole("link", { name: "Sign in" }));
  if (switchLink) {
    await userEvent.click((where === "main" ? within(screen.getByRole("main")) : account()).getByRole("link", { name: switchLink }));
    if (submit === "Sign in") {
      await screen.findByRole("heading", { level: 1, name: "Create account" });
      await userEvent.click(account().getByRole("link", { name: "Sign in" })); // back to /login from /register's header
    } else await userEvent.type(await screen.findByLabelText(/username/i), "kevin");
  }
  await userEvent.type(await screen.findByLabelText(/email/i), "kevin@example.com");
  await userEvent.type(screen.getByLabelText(/^password$/i), "a long enough passphrase");
  await userEvent.click(screen.getByRole("button", { name: submit }));
  expect(await screen.findByRole("heading", { name: "Loading game…" })).toBeVisible();
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith(`/games/${gameId}/ticket`))).toBe(true));
});
