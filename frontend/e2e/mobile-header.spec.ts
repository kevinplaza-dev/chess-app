import type { Page } from "@playwright/test";
import { expect, expectNoHorizontalOverflow, register, screenshot, test } from "./support/fixtures";

// The site header at phone, tablet and desktop widths (two rows below 1024px, styles.css), signed in (with the longest, widest
// username the server allows) and signed out: at most two rows on phones and tablets, one on
// desktop, every destination on screen, no horizontal scrolling and no target under 24x24 CSS px
// (WCAG 2.5.8). Checked on an ordinary page and on a board page (same 64px desktop header), and with
// enlarged text (a browser or OS text-size setting), where the header must reflow instead of overlapping.
test.use({ reducedMotion: "reduce" });

const phones = [[320, 568], [375, 667], [390, 844], [430, 932]] as const;
const tablets = [[768, 1024], [1023, 768]] as const;
const desktops = [[1024, 768], [1279, 800], [1440, 900]] as const;

/** Rows of the header's visible items (brand, links, buttons), grouped by vertical centre. */
async function header(page: Page) {
  return page.locator(".site-header").evaluate(root => {
    const items = [...root.querySelectorAll<HTMLElement>(".brand, nav a, nav button")]
      .map(el => ({ name: el.getAttribute("aria-label") ?? el.textContent!.trim(), box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0);
    const centres = items.map(({ box }) => box.top + box.height / 2).sort((a, b) => a - b);
    const rows = centres.filter((centre, i) => i === 0 || centre - centres[i - 1]! > 8).length;
    const overlaps = items.flatMap((a, i) => items.slice(i + 1).filter(b =>
      a.box.left < b.box.right && b.box.left < a.box.right && a.box.top < b.box.bottom && b.box.top < a.box.bottom,
    ).map(b => `${a.name} / ${b.name}`));
    return {
      rows, overlaps,
      offscreen: items.filter(({ box }) => box.left < 0 || box.right > innerWidth).map(item => item.name),
      small: items.filter(({ box }) => box.width < 24 || box.height < 24).map(item => item.name),
    };
  });
}

async function check(page: Page, label: string, sizes: readonly (readonly [number, number])[], maxRows: number) {
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const where = `${label} at ${width}px`;
    const result = await header(page);
    expect(result.rows, `${where}: header rows`).toBeLessThanOrEqual(maxRows);
    expect(result.overlaps, `${where}: overlapping header items`).toEqual([]);
    expect(result.offscreen, `${where}: header items off screen`).toEqual([]);
    expect(result.small, `${where}: header targets under 24x24`).toEqual([]);
    await expectNoHorizontalOverflow(page, `${where} overflows`);
  }
}

/** Large text (a browser or OS text-size setting) at phone widths: the brand, account and main rows may wrap
 * (measured: at most 4 rows, signed in at 320px) but never overlap, leave the screen or scroll sideways. */
async function checkLargeText(page: Page, label: string) {
  for (const size of ["125%", "150%"]) {
    await page.evaluate(size => { document.documentElement.style.fontSize = size; }, size);
    await check(page, `${label}, ${size} text`, [[320, 568], [375, 667]], 4);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
}

test("compact header on phones, tablets and desktop", async ({ page, context, base }, testInfo) => {
  // Signed out first, on the same context that registers below.
  await page.goto("/");
  await page.getByRole("navigation", { name: "Account" }).getByRole("link", { name: "Sign in" }).waitFor();
  await check(page, "signed out, home", [...phones, ...tablets], 2);
  await check(page, "signed out, home", desktops, 1);
  await checkLargeText(page, "signed out, home");

  const account = await register(context.request, base, "wwwwwwwwwww");
  expect(account.username).toHaveLength(24);
  for (const [path, label] of [["/", "home"], ["/practice", "practice board"]] as const) {
    await page.goto(path);
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    const accountNav = page.getByRole("navigation", { name: "Account" });
    await accountNav.getByRole("button", { name: "Sign out" }).waitFor();
    for (const name of ["Practice", "Play", "Leaderboard", "History"]) {
      await expect(nav.getByRole("link", { name, exact: true }), `${name} link`).toBeVisible();
    }
    await expect(accountNav.getByRole("link", { name: "Appearance", exact: true }), "Appearance link").toBeVisible();
    await expect(accountNav.getByRole("link", { name: `@${account.username}`, exact: true }), "profile link").toBeVisible();
    await check(page, `signed in, ${label}`, [...phones, ...tablets], 2);
    await check(page, `signed in, ${label}`, desktops, 1);
    await page.setViewportSize({ width: 320, height: 568 });
    await screenshot(page, testInfo, `header-${label.replace(" ", "-")}-320`);
  }

  await page.goto("/");
  await page.getByRole("navigation", { name: "Account" }).getByRole("button", { name: "Sign out" }).waitFor();
  await checkLargeText(page, "signed in, home");
});
