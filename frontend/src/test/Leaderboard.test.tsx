import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { leaderboardSchema, type Leaderboard, type LeaderboardRow } from "../api/leaderboard";
import { act } from "react";
import { LeaderboardPage } from "../pages/LeaderboardPage";
import { auth, session } from "./authMock";
import { authResult, deferred, json } from "./fixtures";

vi.mock("../auth/AuthProvider", () => import("./authMock"));

const { authorized } = session;

function row(rank: number, username: string, rating: number, extra: Partial<LeaderboardRow> = {}): LeaderboardRow {
  return { rank, username, avatar_key: null, rating, games: 12, wins: 8, losses: 3, draws: 1, provisional: false, ...extra };
}
function board(extra: Partial<Leaderboard> = {}): Leaderboard {
  return {
    speed: "blitz", page: 1, page_size: 25, total: 4, has_more: false,
    items: [row(1, "ada", 1650), row(2, "grace", 1450), row(2, "kevin", 1450, { games: 3, provisional: true }), row(4, "linus", 1300)],
    me: null, ...extra,
  };
}

/** Shows the router's current URL so tests can check what the page navigated to. */
function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid="where">{pathname}{search}</div>;
}
function page(path = "/leaderboard") {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/leaderboard" element={<><LeaderboardPage /><Where /></>} />
    <Route path="/play" element={<h1>Play</h1>} />
  </Routes></MemoryRouter>);
}
const where = () => screen.getByTestId("where").textContent;
const bodyRows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1);

beforeEach(() => { authorized.mockReset(); auth.user = authResult.user; });

it("renders ranked rows with shared ranks for ties, provisional marks and profile links", async () => {
  authorized.mockResolvedValueOnce(board());
  page("/leaderboard?speed=blitz&page=1");
  const table = await screen.findByRole("table", { name: "Blitz leaderboard, page 1" });
  expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Rank", "Player", "Rating", "Games", "W–L–D"]);
  const rows = bodyRows();
  expect(rows.map((tr) => within(tr).getAllByRole("cell")[0]?.textContent)).toEqual(["1", "2 (tied)", "2 (tied)", "4"]);
  expect(within(rows[0]!).getByRole("link", { name: "ada" })).toHaveAttribute("href", "/players/ada");
  expect(within(rows[0]!).getByText("1650")).toBeVisible();
  expect(rows[2]).toHaveTextContent("1450? provisional");
  expect(rows[1]).not.toHaveTextContent("provisional");
  // The ? is explained only when a provisional rating is on screen.
  expect(screen.getByText("A ? marks a provisional rating: fewer than 5 rated games.")).toBeVisible();
  expect(within(rows[0]!).getByText("8 wins, 3 losses, 1 draws")).toBeInTheDocument();
  expect(authorized).toHaveBeenCalledExactlyOnceWith("/leaderboard?speed=blitz&page=1", leaderboardSchema);
});

it("marks a tie that starts on the previous page", async () => {
  // Positions 25 and 26 share rank 25, so page 2 opens with the second half of the tie.
  authorized.mockResolvedValueOnce(board({ page: 2, total: 27, items: [row(25, "ada", 1400), row(27, "grace", 1300)] }));
  page("/leaderboard?speed=blitz&page=2");
  await screen.findByRole("table", { name: "Blitz leaderboard, page 2" });
  expect(bodyRows().map((tr) => within(tr).getAllByRole("cell")[0]?.textContent)).toEqual(["25 (tied)", "27"]);
});

it("marks the signed-in player's row and summarises their rank", async () => {
  authorized.mockResolvedValueOnce(board({ me: { rank: 2, page: 1, rating: 1450, games: 3, provisional: true } }));
  page("/leaderboard?speed=blitz");
  await screen.findByRole("table");
  const mine = bodyRows()[2]!;
  expect(mine).toHaveAttribute("aria-current", "true");
  expect(within(mine).getByText("You")).toBeVisible();
  expect(bodyRows().filter((tr) => tr.hasAttribute("aria-current"))).toHaveLength(1);
  expect(screen.getByText(/Your rank:/).parentElement).toHaveTextContent("Your rank: #2 of 4 in Blitz · 1450? provisional");
  expect(screen.getByRole("link", { name: "Show my row" })).toHaveAttribute("href", "/leaderboard?speed=blitz&page=1");
});

it("switches speed tabs, updating the URL and refetching", async () => {
  authorized.mockResolvedValueOnce(board()).mockResolvedValueOnce(board({ speed: "rapid", items: [row(1, "ada", 1500)], total: 1 }));
  page("/leaderboard?speed=blitz&page=3");
  await screen.findByRole("table");
  expect(screen.getByRole("link", { name: "Blitz" })).toHaveAttribute("aria-current", "page");
  await userEvent.click(screen.getByRole("link", { name: "Rapid" }));
  expect(await screen.findByRole("table", { name: "Rapid leaderboard, page 1" })).toBeVisible();
  expect(where()).toBe("/leaderboard?speed=rapid&page=1");
  expect(screen.getByRole("link", { name: "Rapid" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Blitz" })).not.toHaveAttribute("aria-current");
  expect(authorized).toHaveBeenLastCalledWith("/leaderboard?speed=rapid&page=1", leaderboardSchema);
});

it("paginates with Previous/Next links and announces the page", async () => {
  authorized.mockResolvedValueOnce(board({ total: 60, has_more: true }))
    .mockResolvedValueOnce(board({ page: 2, total: 60, has_more: true }))
    .mockResolvedValueOnce(board({ page: 1, total: 60, has_more: true }));
  page("/leaderboard?speed=blitz&page=1");
  expect(await screen.findByText("Page 1 of 3")).toHaveAttribute("aria-live", "polite");
  // On page 1 Previous stays in place but is unavailable.
  expect(screen.getByRole("link", { name: "Previous page" })).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(screen.getByRole("link", { name: "Previous page" }));
  expect(where()).toBe("/leaderboard?speed=blitz&page=1");
  await userEvent.click(screen.getByRole("link", { name: "Next page" }));
  expect(await screen.findByText("Page 2 of 3")).toBeVisible();
  expect(where()).toBe("/leaderboard?speed=blitz&page=2");
  expect(authorized).toHaveBeenLastCalledWith("/leaderboard?speed=blitz&page=2", leaderboardSchema);
  await userEvent.click(screen.getByRole("link", { name: "Previous page" }));
  expect(await screen.findByText("Page 1 of 3")).toBeVisible();
  expect(where()).toBe("/leaderboard?speed=blitz&page=1");
});

it("keeps the table and focused pagination link mounted while the next page loads", async () => {
  const reply = deferred<Leaderboard>();
  authorized.mockResolvedValueOnce(board({ total: 60, has_more: true }))
    .mockReturnValueOnce(reply.promise);
  page("/leaderboard?speed=blitz&page=1");
  await screen.findByText("Page 1 of 3");
  const next = screen.getByRole("link", { name: "Next page" });
  await userEvent.click(next);
  expect(next).toHaveFocus();
  // While loading: the previous rows stay (busy), Next is the same element but unavailable.
  expect(screen.getByText("Loading page 2…")).toBeInTheDocument();
  expect(screen.getByRole("table").parentElement).toHaveAttribute("aria-busy", "true");
  expect(next).toHaveAttribute("aria-disabled", "true");
  await act(async () => { reply.resolve(board({ page: 2, total: 60, has_more: true, items: [row(26, "zed", 1100)] })); });
  expect(await screen.findByText("Page 2 of 3")).toBeVisible();
  expect(screen.getByRole("table", { name: "Blitz leaderboard, page 2" })).toHaveAttribute("class", "leaderboard-table");
  expect(screen.getByRole("link", { name: "Next page" })).toBe(next);
  expect(next).toHaveFocus();
  expect(next).not.toHaveAttribute("aria-disabled");
});

it("ignores a stale response for a speed the player has already left", async () => {
  const pending: Record<string, (value: Leaderboard) => void> = {};
  authorized.mockResolvedValueOnce(board())
    .mockImplementation((path: string) => new Promise((resolve) => { pending[path] = resolve; }));
  page("/leaderboard?speed=blitz&page=1");
  await screen.findByRole("table", { name: "Blitz leaderboard, page 1" });
  await userEvent.click(screen.getByRole("link", { name: "Rapid" }));
  await userEvent.click(screen.getByRole("link", { name: "Bullet" }));
  await act(async () => { pending["/leaderboard?speed=bullet&page=1"]?.(board({ speed: "bullet", items: [row(1, "bea", 1400)], total: 1 })); });
  await act(async () => { pending["/leaderboard?speed=rapid&page=1"]?.(board({ speed: "rapid", items: [row(1, "rob", 1500)], total: 1 })); });
  expect(await screen.findByRole("table", { name: "Bullet leaderboard, page 1" })).toBeVisible();
  expect(screen.getByRole("link", { name: "bea" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "rob" })).toBeNull();
});

it("jumps to the page holding the player's row with Show my row", async () => {
  const me = { rank: 30, page: 2, rating: 1210, games: 6, provisional: false };
  authorized.mockResolvedValueOnce(board({ total: 40, has_more: true, me }))
    .mockResolvedValueOnce(board({ page: 2, total: 40, me, items: [row(30, "kevin", 1210)] }));
  page("/leaderboard?speed=blitz&page=1");
  await userEvent.click(await screen.findByRole("link", { name: "Show my row" }));
  expect(await screen.findByRole("table", { name: "Blitz leaderboard, page 2" })).toBeVisible();
  expect(where()).toBe("/leaderboard?speed=blitz&page=2");
  expect(bodyRows()[0]).toHaveAttribute("aria-current", "true");
});

it("shows the rank without Show my row when the row is past the last page", async () => {
  // 25,002 players: the viewer's row (position 25,002) is past page 1000, the last page the API serves.
  const me = { rank: 25002, page: null, rating: 1000, games: 1, provisional: true };
  authorized.mockResolvedValueOnce(board({ page: 1000, total: 25002, has_more: false, me }));
  page("/leaderboard?speed=blitz&page=1000");
  await screen.findByRole("table", { name: "Blitz leaderboard, page 1000" });
  expect(screen.getByText(/Your rank:/).parentElement).toHaveTextContent("Your rank: #25002 of 25002 in Blitz · 1000? provisional");
  expect(screen.queryByRole("link", { name: "Show my row" })).not.toBeInTheDocument();
  expect(screen.getByText("The leaderboard lists the top 25,000 places, so your row is not shown.")).toBeVisible();
  // The page count stops at the last reachable page, matching the unavailable Next link.
  expect(screen.getByText("Page 1000 of 1000")).toBeVisible();
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("aria-disabled", "true");
});

it("accepts a missing page for the viewer's row but never one past the last page", () => {
  const me = { rank: 25002, page: null, rating: 1000, games: 1, provisional: true };
  expect(leaderboardSchema.safeParse(board({ me })).success).toBe(true);
  expect(leaderboardSchema.safeParse(board({ me: { ...me, page: 1000 } })).success).toBe(true);
  expect(leaderboardSchema.safeParse(board({ me: { ...me, page: 1001 } })).success).toBe(false);
});

it("shows the empty state with a link to play, and a past-the-end page links back to page 1", async () => {
  authorized.mockResolvedValueOnce(board({ speed: "bullet", total: 0, items: [] }))
    .mockResolvedValueOnce(board({ page: 9, total: 4, items: [] }));
  const view = page("/leaderboard?speed=bullet");
  expect(await screen.findByRole("heading", { name: "No rated bullet games yet" })).toBeVisible();
  // Only the empty state offers it (no second copy in the rank summary).
  expect(screen.getByRole("link", { name: "Find a rated game" })).toHaveAttribute("href", "/play");
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  view.unmount();
  page("/leaderboard?speed=blitz&page=9");
  expect(await screen.findByRole("heading", { name: "No players on this page" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to page 1" })).toHaveAttribute("href", "/leaderboard?speed=blitz&page=1");
});

it("shows a loading status, then a retryable error", async () => {
  authorized.mockRejectedValueOnce(new Error("Database unavailable")).mockResolvedValueOnce(board());
  page();
  expect(screen.getByRole("status")).toHaveTextContent("Loading leaderboard…");
  expect(await screen.findByRole("alert")).toHaveTextContent("Database unavailable");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("table")).toBeVisible();
  expect(authorized).toHaveBeenCalledTimes(2);
});

it("fetches anonymously without credentials and nudges to sign in", async () => {
  auth.user = null;
  const fetchMock = vi.fn<typeof fetch>(async () => json(board()));
  vi.stubGlobal("fetch", fetchMock);
  page("/leaderboard?speed=blitz&page=1");
  expect(await screen.findByRole("table")).toBeVisible();
  expect(authorized).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(url).toBe("/api/v1/leaderboard?speed=blitz&page=1");
  expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  expect(screen.getByText(/to see where you rank/)).toBeVisible();
  expect(screen.queryByText("You")).not.toBeInTheDocument();
});

it("falls back to safe defaults for invalid URL parameters", async () => {
  authorized.mockResolvedValue(board());
  page("/leaderboard?speed=classical&page=-4");
  expect(await screen.findByRole("table", { name: "Blitz leaderboard, page 1" })).toBeVisible();
  expect(authorized).toHaveBeenCalledWith("/leaderboard?speed=blitz&page=1", leaderboardSchema);
  authorized.mockClear();
  page("/leaderboard?speed=rapid&page=1001");
  await screen.findByRole("table", { name: "Rapid leaderboard, page 1" });
  expect(authorized).toHaveBeenCalledWith("/leaderboard?speed=rapid&page=1", leaderboardSchema);
});

it("defaults to the signed-in player's most played speed", async () => {
  auth.user = { ...authResult.user, ratings: authResult.user.ratings.map((rating) =>
    rating.speed === "bullet" ? { ...rating, wins: 4 } : rating) };
  authorized.mockResolvedValueOnce(board({ speed: "bullet" }));
  page();
  expect(await screen.findByRole("table", { name: "Bullet leaderboard, page 1" })).toBeVisible();
  expect(authorized).toHaveBeenCalledWith("/leaderboard?speed=bullet&page=1", leaderboardSchema);
});

it("rejects malformed leaderboard responses", () => {
  expect(leaderboardSchema.safeParse(board()).success).toBe(true);
  expect(leaderboardSchema.safeParse(board({ items: [row(0, "ada", 1500)] })).success).toBe(false);
  expect(leaderboardSchema.safeParse({ ...board(), items: [{ ...row(1, "Ada<script>", 1500) }] }).success).toBe(false);
});
