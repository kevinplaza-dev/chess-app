import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

export const gamePath = /^\/games\/[0-9a-f-]{36}$/;

/** Substring match: labels may sit inside a longer status line. */
export const text = (page: Page, value: string | RegExp) => page.getByText(value).first();
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
/** Strict: exactly one "Connected" label on the page. */
export const connected = (page: Page) => page.getByText("Connected", { exact: true }).waitFor();
export const square = (page: Page, name: string) =>
  page.getByRole("group", { name: "Chessboard" }).locator(`[data-square="${name}"]`);

/** Practice board: loads `fen` from the FEN field and waits until the board is ready. */
export async function load(page: Page, fen: string) {
  await page.locator("details").evaluate(node => { (node as HTMLDetailsElement).open = true; });
  await page.getByLabel("FEN", { exact: true }).fill(fen);
  await button(page, "Load position").click();
  await page.waitForFunction(() =>
    !document.querySelector('[aria-label="Chessboard"]')?.getAttribute("aria-busy")?.includes("true"));
}

/** Opens /practice and plays 1. Nf3, leaving Black to move. */
export async function practiceAfterNf3(page: Page) {
  await page.goto("/practice");
  await page.getByRole("heading", { name: "White to move", exact: true }).waitFor();
  await square(page, "g1").click();
  await square(page, "f3").click();
  await page.getByRole("heading", { name: "Black to move", exact: true }).waitFor();
}

/** Plays from→to on `page`, then waits until both pages show `side` to move. */
export async function move(page: Page, other: Page, from: string, to: string, side: "White" | "Black") {
  await square(page, from).click();
  await square(page, to).click();
  await other.getByRole("heading", { name: `${side} to move` }).waitFor();
  await page.getByRole("heading", { name: `${side} to move` }).waitFor();
}

/** Creates a private 3+2 room against `opponent` from /games and returns its URL once connected. */
export async function createRoom(page: Page, opponent: string): Promise<string> {
  await page.goto("/games");
  await page.getByLabel("Opponent’s username").fill(opponent);
  await page.getByLabel("Time control").selectOption("3+2");
  await button(page, "Create game").click();
  await page.waitForURL(url => gamePath.test(url.pathname));
  await connected(page);
  return page.url();
}

/** Joins the rated 3+2 queue from /play, picking the clock by keyboard: arrows move through the radio group. */
async function search(page: Page) {
  await page.goto("/play");
  const clocks = page.getByRole("radiogroup", { name: "Time control" });
  const checked = clocks.getByRole("radio", { checked: true });
  await expect(checked).toHaveAccessibleName("10+0 10 min");
  await checked.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  const blitz = clocks.getByRole("radio", { name: "3+2 3 min + 2 s a move" });
  await expect(blitz).toBeChecked();
  await expect(blitz).toBeFocused();
  await expect(clocks).toHaveAccessibleDescription(/^Rated blitz · 3\+2\./);
  await button(page, "Find opponent").click();
}

/** Colour shown in "You · White/Black" once the game state has loaded. */
async function colour(page: Page): Promise<"white" | "black"> {
  const label = await page.getByText(/^You · (White|Black)$/).first().textContent();
  return label?.endsWith("Black") ? "black" : "white";
}

/** Queues both players for rated 3+2 and returns them as [white, black] once both are connected to one game. */
export async function pairByMatchmaking<P extends { page: Page }>(first: P, second: P): Promise<[P, P]> {
  await search(first.page);
  await heading(first.page, "Rated play").waitFor();
  await first.page.getByRole("heading", { name: "Searching for an opponent" }).waitFor();
  await search(second.page);
  await Promise.all([first, second].map(({ page }) => page.waitForURL(url => gamePath.test(url.pathname), { timeout: 20_000 })));
  expect(first.page.url(), "Matchmaking paired the players into different games").toBe(second.page.url());
  await Promise.all([connected(first.page), connected(second.page)]);
  await expect.poll(async () => (await colour(first.page)) !== (await colour(second.page)), { message: "Players never saw opposite colours" }).toBe(true);
  return (await colour(first.page)) === "white" ? [first, second] : [second, first];
}

/** Both move (so the game is rated), then White resigns. */
export async function playThenResign(white: Page, black: Page) {
  await move(white, black, "e2", "e4", "Black");
  await move(black, white, "e7", "e5", "White");
  await button(white, "Resign").click();
  await button(white, "Confirm resignation").click();
  for (const page of [white, black]) await text(page, "Black wins by resignation").waitFor();
}
