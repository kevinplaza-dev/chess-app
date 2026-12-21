import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeSocket, gameId, mockServer } from "./fixtures";
import { renderApp } from "./render";

// Route navigation focuses the page heading (DESIGN.md), so a screen reader announces it.
beforeEach(() => {
  FakeSocket.instances.length = 0;
  sessionStorage.clear();
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => { history.replaceState(null, "", "/"); });

it.each([
  [`/games/${gameId}`, "Game"],
  ["/history", "Your games"],
  ["/history/import", "Import a game"],
  [`/history/online/${gameId}`, "Game replay"],
])("focuses the signed-out heading on %s", async (path, name) => {
  mockServer({ signedIn: false });
  renderApp(path);
  const heading = await screen.findByRole("heading", { level: 1, name });
  await waitFor(() => expect(heading).toHaveFocus());
});

it("focuses the heading of a watch link without a key", async () => {
  mockServer({ signedIn: true });
  renderApp(`/watch/${gameId}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("This watch link was turned off or replaced.");
  await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Watch a game" })).toHaveFocus());
});

it("moves focus to the heading when the server rejects a watch key", async () => {
  mockServer({ signedIn: true });
  history.replaceState(null, "", `/watch/${gameId}#k=old-key`);
  renderApp(`/watch/${gameId}`);
  const ws = await FakeSocket.opened();
  await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Watching a game" })).toHaveFocus());
  ws.drop(4403);
  expect(await screen.findByRole("alert")).toHaveTextContent("This watch link was turned off or replaced.");
  await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Watch a game" })).toHaveFocus());
});
