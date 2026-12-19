import type { Page } from "@playwright/test";
import { expect, expectNoHorizontalOverflow, register, test } from "./support/fixtures";

// Two accounts in a timed private room: two clocks, moves, reload, offline reconnect, widths.
test("timed room between two accounts", async ({ base, newContext }) => {
  const contexts = [await newContext({ role: "white" }), await newContext({ role: "black" })] as const;
  const [white, black] = await Promise.all(contexts.map(context => context.newPage()));
  if (!white || !black) throw new Error("pages not created");
  // Strict: exactly one "Connected" label per page.
  const connected = (page: Page) => page.getByText("Connected", { exact: true }).waitFor();
  async function move(page: Page, from: string, to: string) {
    await page.locator(`[data-square="${from}"]`).click();
    await page.locator(`[data-square="${to}"]`).click();
  }

  await register(contexts[0].request, base, "white");
  const opponent = await register(contexts[1].request, base, "black");
  await white.goto("/games");
  await white.getByLabel("Opponent’s username").fill(opponent.username);
  await white.getByLabel("Time control").selectOption("3+2");
  await white.getByRole("button", { name: "Create game" }).click();
  await white.waitForURL(/\/games\/[0-9a-f-]{36}$/);
  await connected(white);
  await white.getByRole("timer", { name: "White time remaining" }).waitFor();
  await white.getByRole("timer", { name: "Black time remaining" }).waitFor();
  await black.goto(white.url());
  await connected(black);
  await white.getByText(opponent.username, { exact: true }).waitFor();
  await white.getByRole("timer", { name: "First move deadline" }).waitFor();

  await move(white, "e2", "e4");
  await black.getByRole("heading", { name: "Black to move" }).waitFor();
  await move(black, "e7", "e5");
  await white.getByRole("heading", { name: "White to move" }).waitFor();
  await white.getByRole("timer", { name: "First move deadline" }).waitFor({ state: "hidden" });
  await white.reload();
  await connected(white);
  expect(await white.getByRole("list", { name: "Move history" }).locator("li").count()).toBe(2);

  await contexts[0].setOffline(true);
  await white.getByText("Reconnecting…", { exact: true }).waitFor({ timeout: 60_000 });
  await contexts[0].setOffline(false);
  await connected(white);
  await move(white, "g1", "f3");
  await black.getByRole("heading", { name: "Black to move" }).waitFor();
  for (const [width, height] of [[1280, 720], [390, 844], [320, 720]] as const) {
    await white.setViewportSize({ width, height });
    await expectNoHorizontalOverflow(white, `overflow at ${width}x${height}`);
  }
});
