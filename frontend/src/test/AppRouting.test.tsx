import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { AuthProvider } from "../auth/AuthProvider";
import { AuthSession } from "../auth/session";
import { authResult, json } from "./fixtures";

type Route = (path: string, init?: RequestInit) => Response | Promise<Response> | undefined;

/** Fetch double: `refresh` decides the restored session, `extra` answers anything else first. */
function server({ signedIn, refresh, extra }: { signedIn: boolean; refresh?: () => Response | Promise<Response>; extra?: Route }) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input);
    const answer = await extra?.(path, init);
    if (answer) return answer;
    if (path.endsWith("/csrf")) return json({ csrf_token: "test-csrf" });
    if (path.endsWith("/refresh")) {
      if (refresh) return refresh();
      return signedIn ? json(authResult) : json({ detail: "Please sign in again." }, 401);
    }
    if (path.endsWith("/logout")) return json({ message: "Signed out" });
    if (path.endsWith("/auth/me")) return json(authResult.user);
    if (path.includes("/history?")) return json({ items: [], page: 1, has_more: false });
    return json({ detail: "Not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderApp(path: string) {
  return render(<MemoryRouter initialEntries={[path]}>
    <AuthProvider session={new AuthSession()}><App /></AuthProvider>
  </MemoryRouter>);
}

const nav = () => within(screen.getByRole("navigation", { name: "Main navigation" }));

beforeEach(() => { vi.stubGlobal("BroadcastChannel", undefined); });

it("shows a focused not-found page for unknown addresses with a way back", async () => {
  server({ signedIn: false });
  renderApp("/no/such/page");
  const heading = await screen.findByRole("heading", { name: "That page isn't on the board." });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(document.title).toBe("Page not found | Chess Room");
  await userEvent.click(screen.getByRole("link", { name: "Back to the room" }));
  expect(await screen.findByRole("heading", { name: /Your next move/ })).toBeVisible();
  expect(document.title).toBe("Welcome | Chess Room");
});

it("restores a signed-in session on load and shows the member navigation", async () => {
  server({ signedIn: true });
  renderApp("/");
  expect(await screen.findByRole("heading", { name: "Welcome, kevin." })).toBeVisible();
  expect(document.title).toBe("Your account | Chess Room");
  expect(nav().getByRole("link", { name: "History" })).toHaveAttribute("href", "/history");
  expect(nav().getByRole("link", { name: "@kevin" })).toHaveAttribute("href", "/players/kevin");
  expect(nav().getByRole("button", { name: "Sign out" })).toBeEnabled();
  expect(nav().queryByRole("link", { name: "Sign in" })).toBeNull();
  expect(screen.getByText("kevin@example.com")).toBeVisible();
  expect(screen.getByRole("link", { name: "View public profile" })).toHaveAttribute("href", "/players/kevin");
});

it("shows guest navigation and hides the link to the page you are already on", async () => {
  server({ signedIn: false });
  renderApp("/login");
  expect(await screen.findByRole("heading", { name: "Welcome back." })).toBeVisible();
  expect(nav().queryByRole("link", { name: "Sign in" })).toBeNull();
  expect(nav().getByRole("link", { name: "Create account" })).toHaveAttribute("href", "/register");
  expect(nav().queryByRole("link", { name: "History" })).toBeNull();
  expect(nav().queryByRole("button", { name: "Sign out" })).toBeNull();
  await userEvent.click(nav().getByRole("link", { name: "Create account" }));
  await screen.findByRole("heading", { name: "Take your seat." });
  expect(nav().getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  expect(nav().queryByRole("link", { name: "Create account" })).toBeNull();
});

it("renders no account links while the session is still being checked", async () => {
  // Auth requests share one module-level queue, so settle the refresh before the next test.
  let finish: (response: Response) => void = () => { throw new Error("Not initialized"); };
  server({ signedIn: false, refresh: () => new Promise<Response>(resolve => { finish = resolve; }) });
  renderApp("/");
  expect(screen.getByRole("status")).toHaveTextContent("Checking your session...");
  expect(nav().queryByRole("link", { name: "Sign in" })).toBeNull();
  expect(nav().queryByRole("button", { name: "Sign out" })).toBeNull();
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/refresh"))).toBe(true));
  finish(json({ detail: "Please sign in again." }, 401));
  expect(await nav().findByRole("link", { name: "Sign in" })).toBeVisible();
});

it.each([
  ["/history", "Sign in to view your games"],
  ["/history/import", "Sign in to import a game"],
  ["/history/online/33333333-3333-4333-8333-333333333333", "Sign in to view this game"],
])("keeps member-only page %s behind a sign-in link when logged out", async (path, link) => {
  const fetchMock = server({ signedIn: false });
  renderApp(path);
  expect(await screen.findByRole("link", { name: link })).toHaveAttribute("href", "/login");
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/history?") || String(url).includes("/history/online"))).toBe(false);
});

it("offers a retry when the server is unreachable during session restore", async () => {
  let attempts = 0;
  server({
    signedIn: true,
    refresh: () => { attempts++; if (attempts === 1) throw new TypeError("Failed to fetch"); return json(authResult); },
  });
  renderApp("/");
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server.");
  expect(document.title).toBe("Welcome | Chess Room");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "Welcome, kevin." })).toBeVisible();
});

it("treats a 5xx refresh failure as a session error rather than signing out", async () => {
  server({ signedIn: true, refresh: () => json({ detail: "Database unavailable" }, 503) });
  renderApp("/");
  expect(await screen.findByRole("heading", { name: "We couldn't check your session." })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Database unavailable");
});

it("keeps the user signed in and explains why when signing out fails", async () => {
  server({ signedIn: true, extra: path => path.endsWith("/logout") ? json({ detail: "Sign-out failed. Try again." }, 500) : undefined });
  renderApp("/");
  await screen.findByRole("heading", { name: "Welcome, kevin." });
  await userEvent.click(nav().getByRole("button", { name: "Sign out" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Sign-out failed. Try again.");
  expect(nav().getByRole("button", { name: "Sign out" })).toBeEnabled();
  expect(screen.getByRole("heading", { name: "Welcome, kevin." })).toBeVisible();
});

it("disables the sign-out button while the request is pending", async () => {
  let finish: (response: Response) => void = () => { throw new Error("Not initialized"); };
  server({ signedIn: true, extra: path => path.endsWith("/logout") ? new Promise<Response>(resolve => { finish = resolve; }) : undefined });
  renderApp("/");
  await screen.findByRole("heading", { name: "Welcome, kevin." });
  await userEvent.click(nav().getByRole("button", { name: "Sign out" }));
  expect(nav().getByRole("button", { name: "Signing out..." })).toBeDisabled();
  finish(json({ message: "Signed out" }));
  expect(await screen.findByRole("heading", { name: /Your next move/ })).toBeVisible();
});

it.each([
  ["/practice", "Practice board"],
  ["/play", "Rated play"],
  ["/history", "Game history"],
  ["/leaderboard", "Leaderboard"],
])("titles %s as %s and marks current nav items", async (path, title) => {
  server({ signedIn: false, extra: url => url.includes("/board/position") || url.includes("/leaderboard") ? new Promise<Response>(() => { /* pending */ }) : undefined });
  renderApp(path);
  await waitFor(() => expect(document.title).toBe(`${title} | Chess Room`));
  const leaderboard = nav().getByRole("link", { name: "Leaderboard" });
  if (path === "/leaderboard") expect(leaderboard).toHaveAttribute("aria-current", "page");
  else expect(leaderboard).not.toHaveAttribute("aria-current");
});

it("provides a skip link to the main content", async () => {
  server({ signedIn: false });
  renderApp("/");
  await screen.findByRole("heading", { name: /Your next move/ });
  expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main-content");
  expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
});
