import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { AuthForm } from "../components/AuthForm";
import { Layout } from "../components/Layout";
import { SessionStatus } from "../components/SessionStatus";
import { authResult, deferred } from "./fixtures";

type Status = "loading" | "anonymous" | "authenticated" | "error";
const auth = vi.hoisted(() => ({
  value: {
    status: "anonymous" as Status, user: null as unknown, error: null as string | null, waking: undefined as true | undefined,
    session: { login: vi.fn(), register: vi.fn(), logout: vi.fn(), restore: vi.fn() },
  },
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth.value }));

beforeEach(() => {
  auth.value.status = "anonymous";
  auth.value.user = null;
  auth.value.error = null;
  auth.value.waking = undefined;
  for (const fn of Object.values(auth.value.session)) fn.mockReset().mockResolvedValue(undefined);
});

function Where() {
  const { pathname } = useLocation();
  return <h1>At {pathname}</h1>;
}
function form(mode: "login" | "register", state?: unknown) {
  return render(<MemoryRouter initialEntries={[{ pathname: `/${mode}`, state }]}><Routes>
    <Route path="/login" element={<AuthForm mode="login" />} />
    <Route path="/register" element={<AuthForm mode="register" />} />
    <Route path="*" element={<Where />} />
  </Routes></MemoryRouter>);
}
const field = (name: RegExp) => screen.getByLabelText(name);
const gameId = "33333333-3333-4333-8333-333333333333";

describe("AuthForm validation", () => {
  it.each([
    ["a short username", "ab", "kevin@example.com", "a long enough passphrase", /username/i, "Use 3–24 letters"],
    ["a username with symbols", "kev!n", "kevin@example.com", "a long enough passphrase", /username/i, "Use 3–24 letters"],
    ["a malformed email", "kevin", "not-an-email", "a long enough passphrase", /email/i, "Enter a valid email address."],
    ["a short password", "kevin", "kevin@example.com", "short", /^password$/i, "Use at least 12 characters"],
    ["a password over 72 bytes", "kevin", "kevin@example.com", "é".repeat(40), /^password$/i, "too long"],
  ])("rejects %s before contacting the server", async (_name, username, email, password, label, message) => {
    form("register");
    await userEvent.type(field(/username/i), username);
    await userEvent.type(field(/email/i), email);
    await userEvent.type(field(/^password$/i), password);
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(field(label)).toHaveAttribute("aria-invalid", "true");
    expect(field(label)).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(field(label)).toHaveFocus();
    expect(auth.value.session.register).not.toHaveBeenCalled();
  });

  it("shows a broken rule once: the error replaces the hint it restates", async () => {
    form("register");
    expect(field(/username/i)).toHaveAccessibleDescription("3–24 letters, numbers or underscores.");
    expect(field(/^password$/i)).toHaveAccessibleDescription("At least 12 characters. A passphrase works well.");
    // An empty password states the rule too, since its hint is gone.
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(field(/username/i)).toHaveAccessibleDescription("Use 3–24 letters, numbers or underscores.");
    expect(field(/^password$/i)).toHaveAccessibleDescription("Use at least 12 characters. A passphrase works well.");
    expect(screen.queryByText("3–24 letters, numbers or underscores.")).toBeNull();
    expect(screen.queryByText("At least 12 characters. A passphrase works well.")).toBeNull();
  });

  it("does not apply the 12-character rule when signing in", async () => {
    form("login");
    await userEvent.type(field(/email/i), "  kevin@example.com ");
    await userEvent.type(field(/^password$/i), "short");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(auth.value.session.login).toHaveBeenCalledExactlyOnceWith({ email: "kevin@example.com", password: "short" });
    expect(await screen.findByRole("heading", { name: "At /" })).toBeInTheDocument();
  });

  it("words an over-long password as a sign-in problem, not a registration hint", async () => {
    form("login");
    await userEvent.type(field(/email/i), "kevin@example.com");
    await userEvent.type(field(/^password$/i), "é".repeat(40));
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(field(/^password$/i)).toHaveAccessibleDescription("This password is too long or has an unsupported character.");
    expect(auth.value.session.login).not.toHaveBeenCalled();
  });

  it("asks for a missing password", async () => {
    form("login");
    await userEvent.type(field(/email/i), "kevin@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(field(/^password$/i)).toHaveAccessibleDescription("Enter your password.");
  });

  it("trims the username and email it registers with", async () => {
    form("register");
    await userEvent.type(field(/username/i), " Kevin_1 ");
    await userEvent.type(field(/email/i), "kevin@example.com");
    await userEvent.type(field(/^password$/i), "a long enough passphrase");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(auth.value.session.register).toHaveBeenCalledWith({ username: "Kevin_1", email: "kevin@example.com", password: "a long enough passphrase" });
  });
});

describe("AuthForm submission", () => {
  async function signIn() {
    await userEvent.type(field(/email/i), "kevin@example.com");
    await userEvent.type(field(/^password$/i), "a safe passphrase");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  }

  it("shows a server error in a focused alert and keeps the form usable", async () => {
    auth.value.session.login.mockRejectedValue(new ApiError(0, "Could not reach the server."));
    form("login");
    await signIn();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not reach the server.");
    expect(alert).toHaveFocus();
    expect(field(/^password$/i)).toBeEnabled();
  });

  it("uses a generic message for a non-Error failure", async () => {
    auth.value.session.login.mockRejectedValue("nope");
    form("login");
    await signIn();
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
  });

  it("shows the busy label while signing in", async () => {
    const pending = deferred<undefined>();
    auth.value.session.login.mockReturnValue(pending.promise);
    form("login");
    await signIn();
    expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();
    pending.resolve(undefined);
    expect(await screen.findByRole("heading", { name: "At /" })).toBeInTheDocument();
  });

  it.each([
    ["/leaderboard?speed=rapid&page=2", "/leaderboard"],
    ["/players/grace_h", "/players/grace_h"],
    [`/games/${gameId}`, `/games/${gameId}`],
    ["/play", "/play"],
    ["/games", "/games"],
    ["/history", "/history"],
    ["/history?page=2&source=online", "/history"],
    ["/history/import", "/history/import"],
    [`/history/online/${gameId}`, `/history/online/${gameId}`],
    [`/history/import/${gameId}?page=2`, `/history/import/${gameId}`],
  ])("returns to the allowed path %s after signing in", async (from, pathname) => {
    form("login", { from });
    await signIn();
    expect(await screen.findByRole("heading", { name: `At ${pathname}` })).toBeInTheDocument();
  });

  it.each([
    "https://evil.example/", "//evil.example", "/players/a", 42,
    "/\\evil.example", "javascript:alert(1)", "/games/%2F%2Fevil.example", `/games/${gameId}/../../evil`,
    `/games/${gameId}?next=//evil.example`, "/games/D34B8367-7AB5-4E6F-B55A-613562B9C9F1", `/games/${gameId}0`,
    `/games/${gameId.slice(1)}`, `/games/${"-".repeat(36)}`, `//games/${gameId}`, ` /games/${gameId}`,
    "//play", "/play/", "/play?next=//evil.example", "/play\n", "//history", "/history/../evil", "/history//evil.example",
    "/history?next=//evil.example", "/history/import/evil", `/history/evil/${gameId}`, `/history/online/${gameId}0`,
  ])(
    "ignores the unsafe return path %j", async (from) => {
      form("login", { from });
      await signIn();
      expect(await screen.findByRole("heading", { name: "At /" })).toBeInTheDocument();
    });

  it("keeps the return path when switching between sign-in and register", async () => {
    form("login", { from: "/players/grace_h" });
    await userEvent.click(screen.getByRole("link", { name: "Create account" }));
    await userEvent.type(field(/username/i), "kevin");
    await userEvent.type(field(/email/i), "kevin@example.com");
    await userEvent.type(field(/^password$/i), "a long enough passphrase");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("heading", { name: "At /players/grace_h" })).toBeInTheDocument();
  });

  it("keeps a game room return path through registering, including a switch from sign-in", async () => {
    form("login", { from: `/games/${gameId}` });
    await userEvent.click(screen.getByRole("link", { name: "Create account" }));
    await userEvent.type(field(/username/i), "kevin");
    await userEvent.type(field(/email/i), "kevin@example.com");
    await userEvent.type(field(/^password$/i), "a long enough passphrase");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("heading", { name: `At /games/${gameId}` })).toBeInTheDocument();
  });

  it("keeps a game room return path when switching from register back to sign-in", async () => {
    form("register", { from: `/games/${gameId}` });
    await userEvent.click(screen.getByRole("link", { name: "Sign in" }));
    await signIn();
    expect(await screen.findByRole("heading", { name: `At /games/${gameId}` })).toBeInTheDocument();
  });

  it.each(["loading", "error"] as const)("shows the session status while %s", (status) => {
    auth.value.status = status;
    auth.value.error = status === "error" ? "Offline." : null;
    form("login");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole(status === "error" ? "alert" : "status")).toBeInTheDocument();
  });

  it("redirects a signed-in visitor straight away", () => {
    auth.value.status = "authenticated";
    form("register", { from: "/leaderboard" });
    expect(screen.getByRole("heading", { name: "At /leaderboard" })).toBeInTheDocument();
  });
});

describe("SessionStatus", () => {
  it("announces the check while loading", () => {
    auth.value.status = "loading";
    render(<SessionStatus />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading your account…");
    expect(screen.getByRole("heading", { name: "Loading your account" })).toBeInTheDocument();
  });

  it("says why it takes long while the server is not answering", () => {
    auth.value.status = "loading";
    auth.value.waking = true;
    render(<SessionStatus />);
    expect(screen.getByRole("status")).toHaveTextContent("The server isn't answering yet. It may be waking up, which takes about a minute. This page keeps trying.");
  });

  it("shows the error and retries on request", async () => {
    auth.value.status = "error";
    auth.value.error = "Could not reach the server.";
    render(<SessionStatus />);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the server.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(auth.value.session.restore).toHaveBeenCalledTimes(1);
  });
});

describe("Layout", () => {
  function layout(path: string) {
    const view = render(<MemoryRouter initialEntries={[path]}><Routes><Route element={<Layout />}>
      <Route path="*" element={<h1 tabIndex={-1}>Page</h1>} />
    </Route></Routes></MemoryRouter>);
    const account = screen.queryByRole("navigation", { name: "Account" });
    return { view, nav: within(screen.getByRole("navigation", { name: "Main navigation" })), account: account && within(account) };
  }

  it.each([
    ["/login", "Sign in"], ["/register", "Create account"], ["/history/import", "Game history"],
    ["/practice", "Practice board"], ["/play", "Rated play"], ["/games", "New game"], ["/games/x", "Game"],
    ["/history", "Game history"], ["/history/online/x", "Game replay"],
    ["/appearance", "Appearance"], ["/watch/x", "Watching a game"], ["/nowhere", "Page not found"],
  ])("titles %s as %s and focuses the page heading", (path, title) => {
    layout(path);
    expect(document.title).toBe(`${title} | Chess Room`);
    expect(screen.getByRole("heading", { name: "Page" })).toHaveFocus();
  });

  it("leaves focus in a field when only the session check finishes", () => {
    const tree = () => <MemoryRouter initialEntries={["/practice"]}><Routes><Route element={<Layout />}>
      <Route path="*" element={<><h1 tabIndex={-1}>Page</h1><input aria-label="FEN" /></>} />
    </Route></Routes></MemoryRouter>;
    auth.value.status = "loading";
    const { rerender } = render(tree());
    const input = screen.getByLabelText("FEN");
    input.focus();
    auth.value.status = "anonymous";
    rerender(tree());
    expect(input).toHaveFocus();
    // Nothing useful holds focus: the heading takes it, as after signing out.
    input.blur();
    auth.value.status = "authenticated";
    auth.value.user = authResult.user;
    rerender(tree());
    expect(screen.getByRole("heading", { name: "Page" })).toHaveFocus();
  });

  it("titles the public home with the product name alone", () => {
    layout("/");
    expect(document.title).toBe("Chess Room");
  });

  it("titles the home page for a signed-in player", () => {
    auth.value.status = "authenticated";
    auth.value.user = authResult.user;
    layout("/");
    expect(document.title).toBe("Home | Chess Room");
  });

  it("uses the wide board layout only on board pages", () => {
    const { view } = layout("/practice");
    expect(view.container.firstElementChild).toHaveClass("board-shell");
    view.unmount();
    expect(layout("/leaderboard").view.container.firstElementChild).not.toHaveClass("board-shell");
  });

  it("hides the link to the auth page you are already on", () => {
    const { account } = layout("/login");
    expect(account!.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(account!.getByRole("link", { name: "Create account" })).toBeInTheDocument();
  });

  it("shows no account links while the session is loading", () => {
    auth.value.status = "loading";
    const { account } = layout("/");
    expect(account!.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/appearance"]);
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });

  it("disables Sign out while it runs and shows a failure", async () => {
    auth.value.status = "authenticated";
    auth.value.user = authResult.user;
    const pending = deferred<undefined>();
    auth.value.session.logout.mockReturnValue(pending.promise);
    const { nav, account } = layout("/");
    expect(nav.getByRole("link", { name: "History" })).toHaveAttribute("href", "/history");
    await userEvent.click(account!.getByRole("button", { name: "Sign out" }));
    expect(account!.getByRole("button", { name: "Signing out…" })).toBeDisabled();
    pending.reject(new ApiError(0, "Could not reach the server."));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server.");
    expect(account!.getByRole("button", { name: "Sign out" })).toBeEnabled();
  });

  function From() {
    const from = (useLocation().state as { from?: string } | null)?.from;
    return <h1 tabIndex={-1}>From {from ?? "nowhere"}</h1>;
  }
  function layoutWithAuth(path: string) {
    render(<MemoryRouter initialEntries={[path]}><Routes><Route element={<Layout />}>
      <Route path="/login" element={<From />} />
      <Route path="/register" element={<From />} />
      <Route path="*" element={<h1 tabIndex={-1}>Page</h1>} />
    </Route></Routes></MemoryRouter>);
    return within(screen.getByRole("navigation", { name: "Account" }));
  }

  it.each(["Sign in", "Create account"])("hands a room invite to %s in the header", async (name) => {
    await userEvent.click(layoutWithAuth(`/games/${gameId}`).getByRole("link", { name }));
    expect(screen.getByRole("heading", { name: `From /games/${gameId}` })).toBeInTheDocument();
  });

  it("hands the leaderboard query to Sign in in the header", async () => {
    await userEvent.click(layoutWithAuth("/leaderboard?speed=rapid&page=2").getByRole("link", { name: "Sign in" }));
    expect(screen.getByRole("heading", { name: "From /leaderboard?speed=rapid&page=2" })).toBeInTheDocument();
  });

  it("hands no return path from a page that is not allowed", async () => {
    await userEvent.click(layoutWithAuth("/practice").getByRole("link", { name: "Sign in" }));
    expect(screen.getByRole("heading", { name: "From nowhere" })).toBeInTheDocument();
  });

  it("offers a skip link to the main content", () => {
    layout("/");
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main-content");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  });
});
