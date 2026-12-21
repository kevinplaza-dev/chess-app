import type { Locator } from "@playwright/test";
import { expect, test } from "./support/fixtures";

// Windows High Contrast replaces author backgrounds and drops box shadows, so state shown by a fill disappears
// unless forced-colors rules keep it. Outside the board: the clock picker, the appearance samples and switches.
test.use({ contextOptions: { forcedColors: "active" } });

const style = (target: Locator, pseudo?: string) => target.evaluate((el, pseudo) => {
  const { backgroundColor, borderTopWidth } = getComputedStyle(el, pseudo);
  return { backgroundColor, borderTopWidth };
}, pseudo);

test("piece samples and switches stay visible in high contrast", async ({ page }) => {
  await page.goto("/appearance");
  const squares = page.locator(".piece-sample > span");
  expect((await style(squares.nth(0))).backgroundColor).not.toBe((await style(squares.nth(1))).backgroundColor);

  const toggle = page.getByRole("checkbox", { name: "Animated effects" }).or(page.getByRole("switch", { name: "Animated effects" }));
  for (const checked of [false, true]) {
    await toggle.setChecked(checked);
    expect((await style(toggle)).borderTopWidth).toBe("1px");
    // The track and knob colours fade for 160 ms.
    await expect.poll(async () => (await style(toggle, "::after")).backgroundColor !== (await style(toggle)).backgroundColor).toBe(true);
  }
});

test("the picked clock is marked in high contrast", async ({ players }) => {
  const { host } = await players({ host: "contrast" }, { forcedColors: "active" });
  await host.page.goto("/play");
  const picked = host.page.locator(".tc-tile:has(input:checked) .tc-mark");
  const other = host.page.locator(".tc-tile:not(:has(input:checked)) .tc-mark").first();
  await expect(picked).toHaveCount(1);
  expect((await style(picked)).borderTopWidth).not.toBe((await style(other)).borderTopWidth);
  expect((await style(host.page.getByRole("button", { name: "Find opponent" }))).borderTopWidth).toBe("1px");
});
