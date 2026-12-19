import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { ApiError } from "../api/client";
import type { Replay } from "../api/history";
import { HistoryPage } from "../pages/HistoryPage";
import { ImportPage } from "../pages/ImportPage";
import { ReplayPage } from "../pages/ReplayPage";
import { authResult } from "./fixtures";

const { authorized, session, auth } = vi.hoisted(() => {
  const authorized = vi.fn();
  return { authorized, session: { authorized }, auth: { user: null as typeof authResult.user | null } };
});
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: auth.user, status: auth.user ? "authenticated" : "anonymous", session }) }));

const id = "33333333-3333-4333-8333-333333333333";
const otherId = "44444444-4444-4444-8444-444444444444";
const game: Replay = {
  id, source: "online", headers: { White: "kevin", Black: "Grace", Result: "1-0" },
  initial_fen: START_FEN, result: "1-0", termination: "checkmate", pgn: "1. e4 1-0\n",
  moves: [{ uci: "e2e4", san: "e4", fen_after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1" }],
};
const row = {
  id, source: "online", white: "kevin", black: "Grace", result: "1-0", status: "finished",
  rated: true, time_control: "3+2", ply_count: 1, created_at: "2026-11-13T12:00:00Z",
  rating_before: 1200, rating_after: 1216,
};

beforeEach(() => { authorized.mockReset(); auth.user = authResult.user; });

function page(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/history" element={<HistoryPage />} />
    <Route path="/history/import" element={<ImportPage />} />
    <Route path="/history/:source/:id" element={<ReplayPage />} />
    <Route path="/play" element={<h1>Play</h1>} />
  </Routes></MemoryRouter>);
}

// History list

it("describes rated online games with their rating change", async () => {
  authorized.mockResolvedValueOnce({ items: [row, { ...row, id: otherId, status: "aborted", result: "*", rated: false, time_control: null, ply_count: 0, rating_before: null, rating_after: null }], page: 1, has_more: false });
  page("/history");
  const table = await screen.findByRole("table", { name: "Your game history, page 1" });
  const [, first, second] = within(table).getAllByRole("row");
  if (!first || !second) throw new Error("Missing rows");
  expect(first).toHaveTextContent("White wins");
  expect(first).toHaveTextContent("Rated · 3+2");
  expect(first).toHaveTextContent("1 ply · Your rating 1200 → 1216");
  expect(second).toHaveTextContent("Aborted");
  expect(second).toHaveTextContent("Unrated · No clock");
  expect(second).toHaveTextContent("0 plies");
  expect(second).not.toHaveTextContent("Your rating");
  expect(within(table).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Players", "Result", "Details", "Date", "Replay"]);
});

it("goes back a page and disables Previous on the first page", async () => {
  authorized.mockResolvedValueOnce({ items: [row], page: 2, has_more: false })
    .mockResolvedValueOnce({ items: [row], page: 1, has_more: true });
  page("/history?page=2&source=online");
  expect(await screen.findByText("Page 2")).toBeVisible();
  expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Previous page" }));
  expect(await screen.findByText("Page 1")).toBeVisible();
  expect(authorized).toHaveBeenLastCalledWith("/history?page=1&source=online", expect.anything());
  expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Next page" })).toBeEnabled();
  expect(screen.getByRole("navigation", { name: "History pages" })).toBeVisible();
});

it.each([
  ["?page=0&source=weird", "/history?page=1&source=all"],
  ["?page=abc", "/history?page=1&source=all"],
  ["?page=1.5&source=import", "/history?page=1&source=import"],
  ["?page=501", "/history?page=1&source=all"],
  ["?page=500", "/history?page=500&source=all"],
])("normalises the query %s before requesting", async (search, request) => {
  authorized.mockResolvedValueOnce({ items: [row], page: 1, has_more: true });
  page(`/history${search}`);
  await screen.findByRole("table");
  expect(authorized).toHaveBeenCalledExactlyOnceWith(request, expect.anything());
});

it("never offers a next page beyond page 500", async () => {
  authorized.mockResolvedValueOnce({ items: [row], page: 500, has_more: true });
  page("/history?page=500");
  expect(await screen.findByText("Page 500")).toBeVisible();
  expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
});

it("explains an empty later page and links to play", async () => {
  authorized.mockResolvedValueOnce({ items: [], page: 4, has_more: false });
  page("/history?page=4");
  expect(await screen.findByRole("heading", { name: "No games on this page" })).toBeVisible();
  expect(screen.getByText("Return to an earlier page to see your games.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
  await userEvent.click(screen.getByRole("link", { name: "Find a game" }));
  expect(screen.getByRole("heading", { name: "Play" })).toBeVisible();
});

it("shows a loading status, hides pagination until data arrives, and links to import", () => {
  authorized.mockReturnValueOnce(new Promise(() => { /* pending */ }));
  page("/history");
  expect(screen.getByRole("status")).toHaveTextContent("Loading your games…");
  expect(screen.queryByRole("navigation", { name: "History pages" })).toBeNull();
  expect(screen.getByRole("link", { name: "Import PGN" })).toHaveAttribute("href", "/history/import");
});

it.each([
  [new ApiError(0, "Could not reach the server. Check your connection and try again."), "Could not reach the server."],
  [new ApiError(503, "History is temporarily unavailable."), "History is temporarily unavailable."],
  ["not an error object", "Something went wrong. Please try again."],
])("shows history API failures (%s) as an alert without pagination", async (failure, message) => {
  authorized.mockRejectedValueOnce(failure);
  page("/history");
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(screen.queryByRole("navigation", { name: "History pages" })).toBeNull();
  expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
});

// Import

it("asks for PGN instead of sending an empty import", async () => {
  page("/history/import");
  fireEvent.change(screen.getByLabelText("Or paste PGN"), { target: { value: "   \n " } });
  await userEvent.click(screen.getByRole("button", { name: "Import and replay" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Paste a PGN or choose a PGN file.");
  expect(screen.getByRole("alert")).toHaveFocus();
  expect(authorized).not.toHaveBeenCalled();
});

it("rejects pasted PGN over 64 KiB of UTF-8 before sending", async () => {
  page("/history/import");
  // 30,000 three-byte characters fit the 65,536 character limit but not the byte limit.
  fireEvent.change(screen.getByLabelText("Or paste PGN"), { target: { value: "♞".repeat(30_000) } });
  await userEvent.click(screen.getByRole("button", { name: "Import and replay" }));
  expect(screen.getByRole("alert")).toHaveTextContent("PGN must be at most 64 KiB.");
  expect(authorized).not.toHaveBeenCalled();
});

it("explains when a chosen file cannot be read", async () => {
  page("/history/import");
  const file = new File(["x"], "broken.pgn", { type: "text/plain" });
  Object.defineProperty(file, "text", { value: () => Promise.reject(new Error("read failed")) });
  await userEvent.upload(screen.getByLabelText("Choose a PGN file"), file);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not read that file. Try again or paste its PGN.");
});

it("connects the help text to the PGN field and re-enables the form after a server error", async () => {
  authorized.mockRejectedValueOnce(new ApiError(422, "PGN contains more than one game."));
  page("/history/import");
  const field = screen.getByLabelText("Or paste PGN");
  expect(field).toHaveAccessibleDescription(expect.stringContaining("up to 64 KiB and 1,000 plies"));
  fireEvent.change(field, { target: { value: "1. e4 *\n\n1. d4 *" } });
  await userEvent.click(screen.getByRole("button", { name: "Import and replay" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("PGN contains more than one game.");
  expect(screen.getByRole("button", { name: "Import and replay" })).toBeEnabled();
  expect(field).toBeEnabled();
  expect(field).toHaveValue("1. e4 *\n\n1. d4 *");
});

it("gates import behind sign-in", () => {
  auth.user = null;
  page("/history/import");
  expect(screen.getByRole("heading", { name: "Import PGN" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Sign in to import a game" })).toHaveAttribute("href", "/login");
  expect(screen.queryByLabelText("Or paste PGN")).toBeNull();
});

// Replay

it("loads an online replay and shows its result", async () => {
  authorized.mockResolvedValueOnce(game);
  page(`/history/online/${id}`);
  expect(screen.getByRole("status")).toHaveTextContent("Loading game…");
  expect(await screen.findByRole("heading", { name: "kevin vs Grace" })).toBeVisible();
  expect(authorized).toHaveBeenCalledExactlyOnceWith(`/history/online/${id}`, expect.anything());
  expect(screen.getByRole("link", { name: "Back to your games" })).toHaveAttribute("href", "/history");
});

it("refuses a replay that does not match the requested game", async () => {
  authorized.mockResolvedValueOnce({ ...game, id: otherId });
  page(`/history/online/${id}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("The server returned a different game.");
  expect(screen.queryByRole("heading", { name: "kevin vs Grace" })).toBeNull();
});

it("refuses a replay from the other source", async () => {
  authorized.mockResolvedValueOnce({ ...game, source: "import" });
  page(`/history/online/${id}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("The server returned a different game.");
});

it("shows a missing replay error and retries on request", async () => {
  authorized.mockRejectedValueOnce(new ApiError(404, "Game not found.")).mockResolvedValueOnce(game);
  page(`/history/online/${id}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("Game not found.");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("heading", { name: "kevin vs Grace" })).toBeVisible();
  expect(authorized).toHaveBeenCalledTimes(2);
});

it.each(["/history/archive/" + id, "/history/import/123"])("rejects the bad replay link %s without a request", path => {
  page(path);
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid replay link.");
  expect(authorized).not.toHaveBeenCalled();
});

it("gates replays behind sign-in", () => {
  auth.user = null;
  page(`/history/online/${id}`);
  expect(screen.getByRole("link", { name: "Sign in to view this game" })).toHaveAttribute("href", "/login");
  expect(authorized).not.toHaveBeenCalled();
});

it("drops a replay that arrives after leaving for another game", async () => {
  let finish: (value: Replay) => void = () => { throw new Error("Not initialized"); };
  authorized.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ...game, id: otherId, headers: { White: "Ada", Black: "Grace" } });
  const view = render(<MemoryRouter initialEntries={[`/history/online/${id}`]}><Routes>
    <Route path="/history/:source/:id" element={<ReplayPage />} />
  </Routes></MemoryRouter>);
  view.rerender(<MemoryRouter initialEntries={[`/history/online/${otherId}`]} key="other"><Routes>
    <Route path="/history/:source/:id" element={<ReplayPage />} />
  </Routes></MemoryRouter>);
  expect(await screen.findByRole("heading", { name: "Ada vs Grace" })).toBeVisible();
  await act(async () => { finish(game); });
  expect(screen.queryByRole("heading", { name: "kevin vs Grace" })).toBeNull();
});
