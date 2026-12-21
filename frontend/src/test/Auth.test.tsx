import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { authResult, deferred, FakeSocket, json, mockServer } from "./fixtures";
import { renderApp } from "./render";

beforeEach(() => { vi.stubGlobal("BroadcastChannel", undefined); });

it("registers an account and renders the authenticated dashboard", async () => {
  const fetchMock = mockServer();
  renderApp("/register");
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Username"), "kevin");
  await user.type(screen.getByLabelText("Email address"), "kevin@example.com");
  await user.type(screen.getByLabelText("Password"), "a safe passphrase");
  await user.click(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByRole("heading", { name: "kevin", level: 1 })).toBeInTheDocument();
  expect(screen.getAllByText("No rated games yet")).toHaveLength(3);
  const registration = fetchMock.mock.calls.find(([path]) => String(path).endsWith("/register"));
  expect(registration?.[1]?.credentials).toBe("same-origin");
  expect(new Headers(registration?.[1]?.headers).get("X-CSRF-Token")).toBe("test-csrf");
});

it("loads the current rating when entering the account page", async () => {
  mockServer({ extra: path => path.endsWith("/auth/me") ? json({
    ...authResult.user,
    ratings: authResult.user.ratings.map(row =>
      row.speed === "blitz" ? { ...row, rating: 1216, wins: 1 } : row),
  }) : undefined });
  renderApp("/login");
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email address"), "kevin@example.com");
  await user.type(screen.getByLabelText("Password"), "a safe passphrase");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("1216")).toBeVisible();
  expect(screen.getByText("1 rated game")).toBeVisible();
});

it("shows invalid credentials and keeps the user on the login page", async () => {
  mockServer({ rejectLogin: true });
  renderApp("/login");
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email address"), "kevin@example.com");
  await user.type(screen.getByLabelText("Password"), "incorrect password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect email or password.");
  expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
});

it("toggles password visibility without submitting the form", async () => {
  const fetchMock = mockServer();
  renderApp("/login");
  const user = userEvent.setup();
  const password = await screen.findByLabelText("Password");
  expect(password).toHaveAttribute("type", "password");
  await user.click(screen.getByRole("button", { name: "Show password" }));
  expect(password).toHaveAttribute("type", "text");
  expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/login"))).toBe(false);
});

it("signs out through the server and returns to the public homepage", async () => {
  mockServer();
  renderApp("/login");
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email address"), "kevin@example.com");
  await user.type(screen.getByLabelText("Password"), "a safe passphrase");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await user.click(await screen.findByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(screen.queryByRole("heading", { level: 1, name: "kevin" })).not.toBeInTheDocument());
  expect(screen.getByRole("heading", { name: "Find a game at your rating" })).toBeInTheDocument();
});

it("describes invalid fields and focuses the first one without submitting", async () => {
  const fetchMock = mockServer();
  renderApp("/register");
  const user = userEvent.setup();
  await screen.findByLabelText("Username");
  await user.click(screen.getByRole("button", { name: "Create account" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Check the highlighted fields");
  expect(screen.getByLabelText("Username")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Username")).toHaveFocus();
  expect(screen.getByLabelText("Email address")).toHaveAccessibleDescription("Enter a valid email address.");
  expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/register"))).toBe(false);
});

it("connects server validation errors to their field", async () => {
  const fetchMock = mockServer();
  renderApp("/login");
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email address"), "kevin@example.com");
  await user.type(screen.getByLabelText("Password"), "a safe passphrase");
  fetchMock.mockImplementation(async (input) => String(input).endsWith("/csrf")
    ? json({ csrf_token: "test-csrf" })
    : json({ detail: [{ loc: ["body", "email"], msg: "Invalid email", type: "value_error" }] }, 422));
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(screen.getByLabelText("Email address")).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText("Email address")).toHaveFocus();
  expect(screen.getByLabelText("Email address")).toHaveAccessibleDescription("Enter a valid email address.");
});

it("disables the form while a login is pending", async () => {
  const fetchMock = mockServer();
  renderApp("/login");
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Email address"), "kevin@example.com");
  await user.type(screen.getByLabelText("Password"), "a safe passphrase");
  const delayed = deferred<Response>();
  fetchMock.mockImplementation(async (input) => String(input).endsWith("/csrf")
    ? json({ csrf_token: "test-csrf" }) : delayed.promise);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();
  expect(screen.getByLabelText("Password")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Show password" })).toBeDisabled();
  delayed.resolve(json(authResult));
  expect(await screen.findByRole("heading", { name: "kevin", level: 1 })).toBeInTheDocument();
});

it("moves focus to the heading after keyboard navigation between auth pages", async () => {
  mockServer();
  renderApp("/login");
  const user = userEvent.setup();
  await screen.findByLabelText("Email address");
  const links = screen.getAllByRole("link", { name: "Create account" });
  const link = links.at(-1);
  if (!link) throw new Error("Missing registration link");
  link.focus();
  await user.keyboard("{Enter}");
  const heading = await screen.findByRole("heading", { level: 1, name: "Create account" });
  expect(heading).toHaveFocus();
  expect(document.title).toBe("Create account | Chess Room");
});

it.each([
  ["😀".repeat(6), "at least 12 characters"],
  ["😀".repeat(19), "too long"],
  ["a".repeat(80), "too long"],
])("validates Unicode passwords by characters and encoded size", async (password, message) => {
  const fetchMock = mockServer();
  renderApp("/register");
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Username"), "kevin");
  await user.type(screen.getByLabelText("Email address"), "kevin@example.com");
  await user.click(screen.getByLabelText("Password"));
  await user.paste(password);
  await user.click(screen.getByRole("button", { name: "Create account" }));
  expect(screen.getByLabelText("Password")).toHaveAccessibleDescription(expect.stringContaining(message));
  expect(screen.getByLabelText("Password")).toHaveFocus();
  expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/register"))).toBe(false);
});

it("returns to a watch link after signing in, keeping its key out of the address", async () => {
  const gameId = "d34b8367-7ab5-4e6f-b55a-613562b9c9f1";
  vi.stubGlobal("WebSocket", FakeSocket);
  mockServer();
  history.replaceState(null, "", `/watch/${gameId}#k=watch-secret`);
  try {
    renderApp(`/watch/${gameId}`);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Email address"), "kevin@example.com");
    expect(location.hash).toBe("");
    await user.type(screen.getByLabelText("Password"), "a safe passphrase");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const ws = await FakeSocket.opened();
    expect(ws.frames()).toEqual([{ type: "auth", token: authResult.access_token, watch_key: "watch-secret" }]);
  } finally { history.replaceState(null, "", "/"); sessionStorage.clear(); }
});
