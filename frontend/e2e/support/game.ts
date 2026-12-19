import type { Page } from "@playwright/test";

export const gamePath = /^\/games\/[0-9a-f-]{36}$/;

/** Substring match: labels may sit inside a longer status line. */
export const text = (page: Page, value: string | RegExp) => page.getByText(value).first();
export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });
export const connected = (page: Page) => page.getByText("Connected", { exact: true }).first().waitFor();
export const square = (page: Page, name: string) =>
  page.getByRole("group", { name: "Chessboard" }).locator(`[data-square="${name}"]`);

/** Plays from→to on `page`, then waits until both pages show `side` to move. */
export async function move(page: Page, other: Page, from: string, to: string, side: "White" | "Black") {
  await square(page, from).click();
  await square(page, to).click();
  await other.getByRole("heading", { name: `${side} to move` }).waitFor();
  await page.getByRole("heading", { name: `${side} to move` }).waitFor();
}

/** Joins the rated 3+2 queue from /play. */
export async function search(page: Page) {
  await page.goto("/play");
  await page.getByLabel("Time control").selectOption("3+2");
  await button(page, "Find opponent").click();
}

/** Colour shown in "You · White/Black" once the game state has loaded. */
export async function colour(page: Page): Promise<"white" | "black"> {
  const label = await page.getByText(/^You · (White|Black)$/).first().textContent();
  return label?.endsWith("Black") ? "black" : "white";
}
