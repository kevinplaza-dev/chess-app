import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import { ApiError } from "../api/client";
import { replaySchema, type Replay } from "../api/history";
import { ReplayBoard } from "../components/ReplayBoard";
import { HistoryPage } from "../pages/HistoryPage";
import { ImportPage } from "../pages/ImportPage";
import { ReplayPage } from "../pages/ReplayPage";
import { auth, session } from "./authMock";
import { authResult, deferred } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));
// The "In progress" list has its own request and its own tests (ActiveGames.test.tsx).
vi.mock("../components/ActiveGames", () => ({ ActiveGames: () => null }));

const { authorized } = session;
const id = "33333333-3333-4333-8333-333333333333";
const game: Replay = {
  id, source: "import", headers: { White: "Ada", Black: "Grace", Result: "*" },
  initial_fen: START_FEN, result: "*", termination: null, pgn: "1. e4 e5 *\n",
  moves: [
    { uci: "e2e4", san: "e4", fen_after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1" },
    { uci: "e7e5", san: "e5", fen_after: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2" },
  ],
};
const item = {
  id, source: "import", white: "Ada", black: "Grace", result: "*", status: "imported",
  rated: false, time_control: null, ply_count: 2, created_at: "2026-11-13T12:00:00Z",
  rating_before: null, rating_after: null,
};
const otherId = "44444444-4444-4444-8444-444444444444";
const onlineGame: Replay = {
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

it("loads history, paginates and resets the page when filtering", async () => {
  authorized.mockResolvedValueOnce({ items: [item], page: 1, has_more: true })
    .mockResolvedValueOnce({ items: [item], page: 2, has_more: false })
    .mockResolvedValueOnce({ items: [], page: 1, has_more: false });
  page("/history");
  expect(await screen.findByRole("link", { name: "Replay Ada versus Grace" })).toHaveAttribute("href", `/history/import/${id}?page=1&source=all`);
  expect(screen.getByText("PGN import · Unrated")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(await screen.findByText("Page 2")).toBeVisible();
  expect(authorized).toHaveBeenLastCalledWith("/history?page=2&source=all", expect.anything());
  await userEvent.selectOptions(screen.getByLabelText("Show"), "online");
  expect(await screen.findByText("No games here yet")).toBeVisible();
  expect(authorized).toHaveBeenLastCalledWith("/history?page=1&source=online", expect.anything());
});

it("shows a retryable history error", async () => {
  authorized.mockRejectedValueOnce(new Error("Database unavailable")).mockResolvedValueOnce({ items: [], page: 1, has_more: false });
  page("/history");
  expect(await screen.findByRole("alert")).toHaveTextContent("Database unavailable");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No games here yet")).toBeVisible();
});

it("preserves the history filter and page across replay and its return link", async () => {
  const listing = { items: [item], page: 3, has_more: false };
  authorized.mockResolvedValueOnce(listing).mockResolvedValueOnce(game).mockResolvedValueOnce(listing);
  page("/history?source=import&page=3");
  await userEvent.click(await screen.findByRole("link", { name: "Replay Ada versus Grace" }));
  await screen.findByRole("heading", { name: "Ada vs Grace" });
  expect(screen.getByRole("link", { name: "Back to your games" })).toHaveAttribute("href", "/history?page=3&source=import");
  await userEvent.click(screen.getByRole("link", { name: "Back to your games" }));
  expect(await screen.findByText("Page 3")).toBeVisible();
  expect(screen.getByLabelText("Show")).toHaveValue("import");
});

it("keeps replay return context after a direct load and focuses once after loading", async () => {
  const reply = deferred<Replay>();
  authorized.mockReturnValueOnce(reply.promise);
  page(`/history/import/${id}?source=import&page=3`);
  expect(screen.getByRole("heading", { name: "Game replay" })).toHaveAttribute("tabindex", "-1");
  await act(async () => { reply.resolve(game); });
  expect(screen.getByRole("heading", { name: "Ada vs Grace" })).toHaveFocus();
  expect(screen.getByRole("link", { name: "Back to your games" })).toHaveAttribute("href", "/history?source=import&page=3");
  await userEvent.click(screen.getByRole("button", { name: "Next move" }));
  expect(screen.getByRole("button", { name: "Next move" })).toHaveFocus();
  expect(screen.getByRole("heading", { name: "Ada vs Grace" })).not.toHaveFocus();
});

it("never displays old history after an account change", async () => {
  const reply = deferred<unknown>();
  authorized.mockReturnValueOnce(reply.promise)
    .mockResolvedValueOnce({ items: [], page: 1, has_more: false });
  const view = render(<MemoryRouter><HistoryPage /></MemoryRouter>);
  auth.user = { ...authResult.user, id: id };
  view.rerender(<MemoryRouter><HistoryPage /></MemoryRouter>);
  await act(async () => { reply.resolve({ items: [item], page: 1, has_more: false }); });
  expect(await screen.findByText("No games here yet")).toBeVisible();
  expect(screen.queryByText("Ada")).not.toBeInTheDocument();
});

it("replays exact positions forward, backward, by move and keyboard", async () => {
  render(<ReplayBoard game={game} />);
  expect(screen.getByRole("button", { name: "Back one move" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "e2, White pawn" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Next move" }));
  expect(screen.getByRole("button", { name: "e4, White pawn" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("After 1. e4");
  expect(screen.getByRole("status")).not.toHaveTextContent("final position");
  await userEvent.click(screen.getByRole("button", { name: "Go to move 1... e5" }));
  expect(screen.getByRole("button", { name: "e5, Black pawn" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Next move" })).toBeDisabled();
  fireEvent.keyDown(screen.getByRole("button", { name: "Back one move" }), { key: "Home" });
  expect(screen.getByRole("status")).toHaveTextContent("Starting position");
  await userEvent.click(screen.getByRole("button", { name: "Last position" }));
  await userEvent.click(screen.getByRole("button", { name: "Back one move" }));
  expect(screen.getByRole("status")).toHaveTextContent("After 1. e4");
  expect(screen.queryByText("Select a piece to see its legal moves.")).not.toBeInTheDocument();
  const calls = authorized.mock.calls.length;
  await userEvent.click(screen.getByRole("button", { name: "e4, White pawn" }));
  expect(authorized).toHaveBeenCalledTimes(calls);
  await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
  expect(within(screen.getByRole("group", { name: "Chessboard" })).getAllByRole("button")[0]).toHaveAttribute("data-square", "h1");
});

it("numbers a black-to-move custom starting position correctly", () => {
  render(<ReplayBoard game={{ ...game, initial_fen: "4k3/8/8/8/8/8/7p/4K3 b - - 0 23",
    moves: [{ uci: "h2h1q", san: "h1=Q+", fen_after: "4k3/8/8/8/8/8/8/4K2q w - - 0 24" }] }} />);
  expect(screen.getByRole("button", { name: "Go to move 23... h1=Q+" })).toBeVisible();
  // The two-column move list keeps White's moves on the left, so Black's first move starts in the right column.
  expect(screen.getByRole("button", { name: "Go to move 23... h1=Q+" }).closest("li")).toHaveStyle({ gridColumn: "2" });
});

it("downloads canonical PGN using a blob without putting auth tokens in URLs", async () => {
  const create = vi.fn<(blob: Blob) => string>(() => "blob:test");
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<ReplayBoard game={game} />);
  await userEvent.click(screen.getByRole("button", { name: "Download PGN" }));
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0]?.[0]).toBeInstanceOf(Blob);
  expect(click).toHaveBeenCalledOnce();
  expect(authorized).not.toHaveBeenCalled();
});

it("imports pasted PGN, disables duplicate submissions and opens the replay", async () => {
  const reply = deferred<Replay>();
  authorized.mockReturnValueOnce(reply.promise).mockResolvedValueOnce(game);
  page("/history/import");
  await userEvent.type(screen.getByLabelText("Or paste PGN"), "1. e4 e5 *");
  await userEvent.click(screen.getByRole("button", { name: "Import and replay" }));
  expect(screen.getByRole("button", { name: "Importing…" })).toBeDisabled();
  expect(authorized).toHaveBeenCalledExactlyOnceWith("/history/import", expect.anything(), { method: "POST", body: JSON.stringify({ pgn: "1. e4 e5 *" }) });
  await act(async () => { reply.resolve(game); });
  expect(await screen.findByRole("heading", { name: "Ada vs Grace" })).toBeVisible();
});

it("reads an uploaded PGN file into the editor", async () => {
  page("/history/import");
  const file = new File(["1. e4 *"], "game.pgn", { type: "text/plain" });
  Object.defineProperty(file, "text", { value: async () => "1. e4 *" });
  await userEvent.upload(screen.getByLabelText("Choose a PGN file"), file);
  expect(await screen.findByDisplayValue("1. e4 *")).toBeVisible();
  expect(screen.getByText("game.pgn")).toBeVisible();
  // Once the text is edited it is no longer that file, so the name goes.
  await userEvent.type(screen.getByLabelText("Or paste PGN"), " e5");
  expect(screen.getByLabelText("Or paste PGN")).toHaveValue("1. e4 * e5");
  expect(screen.queryByText("game.pgn")).toBeNull();
});

it("rejects oversized files and focuses server validation errors", async () => {
  authorized.mockRejectedValueOnce(new Error("Invalid move at ply 3: e4"));
  page("/history/import");
  const file = new File(["a".repeat(65537)], "large.pgn", { type: "text/plain" });
  await userEvent.upload(screen.getByLabelText("Choose a PGN file"), file);
  expect(screen.getByRole("alert")).toHaveTextContent("64 KiB");
  expect(screen.queryByText("large.pgn")).toBeNull();
  fireEvent.change(screen.getByLabelText("Or paste PGN"), { target: { value: "1. e4 e5 2. e4 *" } });
  await userEvent.click(screen.getByRole("button", { name: "Import and replay" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("ply 3");
  expect(screen.getByRole("alert")).toHaveFocus();
});

it("does not open a late import after navigation away", async () => {
  const reply = deferred<Replay>();
  authorized.mockReturnValueOnce(reply.promise)
    .mockResolvedValueOnce({ items: [], page: 1, has_more: false });
  page("/history/import");
  await userEvent.type(screen.getByLabelText("Or paste PGN"), "*");
  await userEvent.click(screen.getByRole("button", { name: "Import and replay" }));
  await userEvent.click(screen.getByRole("link", { name: "Back to your games" }));
  await act(async () => { reply.resolve(game); });
  expect(screen.getByRole("heading", { name: "Your games" })).toBeVisible();
});

it("rejects malformed replay responses and bad route IDs", async () => {
  expect(replaySchema.safeParse({ ...game, initial_fen: "8/8 w - - 0 1" }).success).toBe(false);
  page("/history/online/not-a-uuid");
  expect(screen.getByRole("alert")).toHaveTextContent("This replay link is broken");
  expect(authorized).not.toHaveBeenCalled();
});

it("gates history behind authentication", () => {
  auth.user = null;
  page("/history");
  expect(screen.getByRole("link", { name: "Sign in to view your games" })).toBeVisible();
  expect(authorized).not.toHaveBeenCalled();
});

// History list

it("describes rated online games with their rating change", async () => {
  authorized.mockResolvedValueOnce({ items: [row, { ...row, id: otherId, status: "aborted", result: "*", rated: false, time_control: null, ply_count: 0, rating_before: null, rating_after: null },
    { ...row, id: "55555555-5555-4555-8555-555555555555", ply_count: 41 }], page: 1, has_more: false });
  page("/history");
  const table = await screen.findByRole("table", { name: "Your game history, page 1" });
  const [, first, second, third] = within(table).getAllByRole("row");
  if (!first || !second) throw new Error("Missing rows");
  expect(first).toHaveTextContent("White wins");
  expect(first).toHaveTextContent("Rated · 3+2");
  expect(first).toHaveTextContent("1 move · Your rating 1200 → 1216");
  expect(second).toHaveTextContent("Aborted");
  expect(second).toHaveTextContent("Unrated · No clock");
  expect(second).toHaveTextContent("No moves");
  // 41 single turns are 21 moves: the last move is White's alone.
  expect(third).toHaveTextContent("21 moves");
  expect(second).not.toHaveTextContent("Your rating");
  expect(within(table).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Players", "Result", "Details", "Date", "Replay"]);
});

it("goes back a page and disables Previous on the first page", async () => {
  authorized.mockResolvedValueOnce({ items: [row], page: 2, has_more: false })
    .mockResolvedValueOnce({ items: [row], page: 1, has_more: true });
  page("/history?page=2&source=online");
  expect(await screen.findByText("Page 2")).toBeVisible();
  expect(screen.getByRole("button", { name: "Next page" })).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(authorized).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "Previous page" }));
  expect(await screen.findByText("Page 1")).toBeVisible();
  expect(authorized).toHaveBeenLastCalledWith("/history?page=1&source=online", expect.anything());
  expect(screen.getByRole("button", { name: "Previous page" })).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("button", { name: "Next page" })).toHaveAttribute("aria-disabled", "false");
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

it("keeps the page and the keyboard focus on the pager while the next page loads, also when it is the last", async () => {
  const second = deferred<unknown>();
  authorized.mockResolvedValueOnce({ items: [row], page: 1, has_more: true }).mockReturnValueOnce(second.promise);
  page("/history");
  const next = await screen.findByRole("button", { name: "Next page" });
  next.focus();
  await userEvent.keyboard("{Enter}");
  expect(screen.getByText("Loading page 2…")).toBeVisible();
  expect(screen.getByRole("table", { name: "Your game history, page 1" })).toBeVisible();
  // A row of page 1 still leads back to page 1.
  expect(screen.getByRole("link", { name: "Replay kevin versus Grace" })).toHaveAttribute("href", `/history/online/${id}?page=1&source=all`);
  await userEvent.keyboard("{Enter}");
  expect(authorized).toHaveBeenCalledTimes(2);
  await act(async () => { second.resolve({ items: [{ ...row, id: otherId }], page: 2, has_more: false }); });
  expect(screen.getByRole("table", { name: "Your game history, page 2" })).toBeVisible();
  expect(next).toHaveFocus();
});

it.each([
  [{ ...row, white: "Grace", black: "kevin", result: "0-1" }, "Win", "Black wins · 0-1"],
  [{ ...row, result: "0-1" }, "Loss", "Black wins · 0-1"],
  [{ ...row, white: "Computer", black: "kevin", result: "1/2-1/2" }, "Draw", "1/2-1/2"],
  // An import may name anyone, so it states the game's result.
  [{ ...item, white: "kevin", result: "0-1" }, "Black wins", "0-1"],
])("leads your own games with your result (%#)", async (game, lead, detail) => {
  authorized.mockResolvedValueOnce({ items: [game], page: 1, has_more: false });
  page("/history");
  const cell = within(await screen.findByRole("table")).getAllByRole("cell")[1]!;
  expect(cell).toHaveTextContent(`${lead}${detail}`);
  expect(cell.querySelector(".history-secondary")).toHaveTextContent(detail);
});

it("never offers a next page beyond page 500", async () => {
  authorized.mockResolvedValueOnce({ items: [row], page: 500, has_more: true });
  page("/history?page=500");
  expect(await screen.findByText("Page 500")).toBeVisible();
  expect(screen.getByRole("button", { name: "Next page" })).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(authorized).toHaveBeenCalledOnce();
});

it("explains an empty later page and links to play", async () => {
  authorized.mockResolvedValueOnce({ items: [], page: 4, has_more: false });
  page("/history?page=4");
  expect(await screen.findByRole("heading", { name: "No games on this page" })).toBeVisible();
  expect(screen.getByText("Return to an earlier page to see your games.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
  await userEvent.click(screen.getByRole("link", { name: "Find a rated game" }));
  expect(screen.getByRole("heading", { name: "Play" })).toBeVisible();
});

it("hides pagination when every game fits on one page", async () => {
  authorized.mockResolvedValueOnce({ items: [row], page: 1, has_more: false });
  page("/history");
  await screen.findByRole("table");
  expect(screen.queryByRole("navigation", { name: "History pages" })).toBeNull();
});

it("words the empty state for the PGN imports filter and links to import", async () => {
  authorized.mockResolvedValueOnce({ items: [], page: 1, has_more: false });
  page("/history?source=import");
  expect(await screen.findByRole("heading", { name: "No games here yet" })).toBeVisible();
  expect(screen.getByText("Games you import appear here.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Import a PGN" })).toHaveAttribute("href", "/history/import");
  expect(screen.queryByRole("link", { name: "Find a rated game" })).toBeNull();
  expect(screen.getByLabelText("Show")).toHaveAccessibleDescription("Imports are visible only to you. Aborted games are listed too.");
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
  ["not an error object", "Something went wrong. Try again."],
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
  expect(screen.getByRole("alert")).toHaveTextContent("This PGN is over 64 KiB. Paste one game at a time.");
  expect(authorized).not.toHaveBeenCalled();
});

it("never cuts a long paste: the field has no length limit, so the size check sees all of it", async () => {
  page("/history/import");
  const field = screen.getByLabelText("Or paste PGN");
  expect(field).not.toHaveAttribute("maxlength");
  await userEvent.click(field);
  await userEvent.paste("x".repeat(65_537));
  await userEvent.click(screen.getByRole("button", { name: "Import and replay" }));
  expect(screen.getByRole("alert")).toHaveTextContent("This PGN is over 64 KiB. Paste one game at a time.");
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
  expect(field).toHaveAccessibleDescription(expect.stringContaining("up to 64 KiB and 500 moves"));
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
  expect(screen.getByRole("heading", { name: "Import a game" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Sign in to import a game" })).toHaveAttribute("href", "/login");
  expect(screen.queryByLabelText("Or paste PGN")).toBeNull();
});

// Replay

it("loads an online replay and shows its result", async () => {
  authorized.mockResolvedValueOnce(onlineGame);
  page(`/history/online/${id}`);
  expect(screen.getByRole("status")).toHaveTextContent("Loading game…");
  expect(await screen.findByRole("heading", { name: "kevin vs Grace" })).toBeVisible();
  expect(authorized).toHaveBeenCalledExactlyOnceWith(`/history/online/${id}`, expect.anything());
  expect(screen.getByRole("link", { name: "Back to your games" })).toHaveAttribute("href", "/history");
});

it("refuses a replay that does not match the requested game", async () => {
  authorized.mockResolvedValueOnce({ ...onlineGame, id: otherId });
  page(`/history/online/${id}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("The server returned a different game.");
  expect(screen.queryByRole("heading", { name: "kevin vs Grace" })).toBeNull();
});

it("refuses a replay from the other source", async () => {
  authorized.mockResolvedValueOnce({ ...onlineGame, source: "import" });
  page(`/history/online/${id}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("The server returned a different game.");
});

it("offers no retry for a replay that does not exist", async () => {
  authorized.mockRejectedValueOnce(new ApiError(404, "Game not found."));
  page(`/history/online/${id}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("Game not found.");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.getByRole("link", { name: "Back to your games" })).toBeVisible();
});

it("opens a replay link with uppercase letters in its id, keeping the list's page and filter", async () => {
  const lower = "abcdefab-3333-4333-8333-333333333333";
  authorized.mockResolvedValueOnce({ ...onlineGame, id: lower });
  page(`/history/online/${lower.toUpperCase()}?page=2&source=online`);
  expect(await screen.findByRole("heading", { name: "kevin vs Grace" })).toBeVisible();
  expect(authorized).toHaveBeenCalledExactlyOnceWith(`/history/online/${lower}`, expect.anything());
  expect(screen.getByRole("link", { name: "Back to your games" })).toHaveAttribute("href", "/history?page=2&source=online");
});

it("shows a replay that failed to load and retries on request", async () => {
  authorized.mockRejectedValueOnce(new ApiError(503, "Try again shortly.")).mockResolvedValueOnce(onlineGame);
  page(`/history/online/${id}`);
  expect(await screen.findByRole("alert")).toHaveTextContent("Try again shortly.");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("heading", { name: "kevin vs Grace" })).toBeVisible();
  expect(authorized).toHaveBeenCalledTimes(2);
});

it.each(["/history/archive/" + id, "/history/import/123"])("rejects the bad replay link %s without a request", path => {
  page(path);
  expect(screen.getByRole("alert")).toHaveTextContent("This replay link is broken. Open the game again from your games.");
  expect(authorized).not.toHaveBeenCalled();
});

it("gates replays behind sign-in", () => {
  auth.user = null;
  page(`/history/online/${id}`);
  expect(screen.getByRole("link", { name: "Sign in to view this game" })).toHaveAttribute("href", "/login");
  expect(authorized).not.toHaveBeenCalled();
});

it("drops a replay that arrives after leaving for another game", async () => {
  const first = deferred<Replay>();
  authorized.mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ ...onlineGame, id: otherId, headers: { White: "Ada", Black: "Grace" } });
  const view = render(<MemoryRouter initialEntries={[`/history/online/${id}`]}><Routes>
    <Route path="/history/:source/:id" element={<ReplayPage />} />
  </Routes></MemoryRouter>);
  view.rerender(<MemoryRouter initialEntries={[`/history/online/${otherId}`]} key="other"><Routes>
    <Route path="/history/:source/:id" element={<ReplayPage />} />
  </Routes></MemoryRouter>);
  expect(await screen.findByRole("heading", { name: "Ada vs Grace" })).toBeVisible();
  await act(async () => { first.resolve(onlineGame); });
  expect(screen.queryByRole("heading", { name: "kevin vs Grace" })).toBeNull();
});
