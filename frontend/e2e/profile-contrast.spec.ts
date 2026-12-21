import type { Locator, Page } from "@playwright/test";
import { expect, expectImageLoaded, reviewScreenshots, tabTo, test } from "./support/fixtures";
import { appearanceKey, appearances, ContrastAudit } from "./support/contrast";
import { button, heading, pairByMatchmaking, playThenResign } from "./support/game";
import { rainbowPng, svg } from "./support/images";

// WCAG contrast and overflow audit for /leaderboard and /players/:username (rules in
// support/contrast.ts), at 320px and 1440px, light and dark, in every theme (Classic, Gilded,
// Nitro; APPEARANCE checks one). E2E_SCREENSHOTS=1 also saves the owner's review screenshots (2x).
//
// Seeds two disposable accounts and one rated blitz game through matchmaking (like
// profile.spec.ts), and uploads a generated PNG avatar for the second player.
test.use({ trace: "off" });

interface Row {
  rank: number; username: string; avatar_key: string | null; rating: number;
  games: number; wins: number; losses: number; draws: number; provisional: boolean;
}

// The e2e board keeps every run's players, so the first player's view shows only this test's two
// players (ranked 1 and 2), then sample rows: a full page of 25, a tie, the longest possible
// username, settled (non-provisional) ratings, and three pages for Previous/Next.
function sampleRow(rank: number, i: number): Row {
  const username = i === 0 ? "sample_long_username_123" : `sample_player_${String(rank).padStart(2, "0")}`;
  const games = 8 + (rank % 23);
  const wins = Math.floor(games / 2);
  return { rank, username, avatar_key: null, rating: 1180 - rank * 7, games, wins,
    losses: games - wins - 1, draws: 1, provisional: false };
}
async function sampleLeaderboard(page: Page, players: Row[], me: string) {
  const ours = players.toSorted((a, b) => b.rating - a.rating).map((row, i) => ({ ...row, rank: i + 1 }));
  const mine = ours.find(row => row.username === me)!;
  await page.route(/\/api\/v1\/leaderboard\?/, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const real = body.page === 1 ? ours : [];
    const start = body.page === 1 ? real.length + 1 : (body.page - 1) * 25 + 1;
    const rows = Array.from({ length: 25 - real.length }, (_, i) => sampleRow(start + i, i));
    if (rows.length > 4) rows[4]!.rank = rows[3]!.rank; // a tie
    await route.fulfill({ response, json: { ...body, items: [...real, ...rows], total: 60, has_more: body.page < 3,
      me: { rank: mine.rank, page: 1, rating: mine.rating, games: mine.games, provisional: mine.provisional } } });
  });
}

/** One rated game draws no chart (only a sentence), so the history gains a starting point before it: the
    chart, its stats and the data table are then on screen to audit. */
async function twoPointHistory(page: Page) {
  await page.route(/\/api\/v1\/users\/[^/]+\/rating-history\?/, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const first = body.points[0];
    const points = body.points.length === 1
      ? [{ at: new Date(Date.parse(first.at) - 86_400_000).toISOString(), rating: 1200, game_id: "00000000-0000-4000-8000-000000000001" }, first]
      : body.points;
    await route.fulfill({ response, json: { ...body, points } });
  });
}

/** Keyboard focus (with :focus-visible): one Tab marks the keyboard as last input, then jump straight there. */
async function keyFocus(page: Page, locator: Locator) {
  await locator.waitFor();
  await page.keyboard.press("Tab");
  await locator.focus();
  if (!(await locator.evaluate(el => el.matches(":focus-visible")))) await tabTo(page, locator, { max: 80 });
}

test("leaderboard and profile contrast in every theme", async ({ base, players }, testInfo) => {
  // Contrast captures use scale "css" (1 image px = 1 CSS px); 2x is only for the owner's screenshots.
  const all = await players({ first: "pa", second: "pb" },
    { reducedMotion: "reduce", ...(reviewScreenshots ? { deviceScaleFactor: 2 } : {}) });
  const first = all.first.page;
  const [firstName, secondName] = [all.first.account.username, all.second.account.username];
  const audit = new ContrastAudit({ roots: [".site-header", "main"], inactive: ':disabled, [aria-disabled="true"]',
    scrollers: ".leaderboard-table-wrap" }, testInfo);

  /** Review screenshot for the owner (2x PNG), without keyboard focus or hover. */
  async function shoot(page: Page, name: string, scheme: "light" | "dark", width = 1440, height = 900) {
    if (!reviewScreenshots) return;
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.mouse.move(0, 0);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(() => Promise.all([document.fonts.ready,
      ...[...document.images].map(img => img.complete ? null : img.decode().catch(() => null))]));
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true, animations: "disabled", type: "png" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  // 1. Two accounts are paired by matchmaking; both move, then White resigns: a rated blitz game.
  const [white, black] = await pairByMatchmaking(all.first, all.second);
  await playThenResign(white.page, black.page);

  // 2. A real uploaded avatar for the second player (shown on the leaderboard and in recent games).
  const upload = await all.second.context.request.post(`${base}/api/v1/users/me/avatar`, {
    headers: { Origin: base, Authorization: `Bearer ${all.second.account.token}` },
    multipart: { file: { name: "avatar.png", mimeType: "image/png", buffer: rainbowPng() } },
  });
  expect(upload.status(), `Avatar upload returned ${upload.status()}`).toBe(200);
  const blitzRow = async (username: string): Promise<Row> => {
    const profile = await (await first.request.get(`${base}/api/v1/users/${username}`)).json();
    const { rating, games, wins, losses, draws, provisional } = profile.ratings.find((r: { speed: string }) => r.speed === "blitz");
    return { rank: 0, username, avatar_key: profile.avatar_key, rating, games, wins, losses, draws, provisional };
  };
  await sampleLeaderboard(first, await Promise.all([firstName, secondName].map(blitzRow)), firstName);
  await twoPointHistory(first);

  for (const appearance of appearances) {
    const theme: string = JSON.parse(appearance).theme;
    audit.theme = theme;
    await first.evaluate(([key, value]) => localStorage.setItem(key, value), [appearanceKey, appearance] as const);

    // Leaderboard: tabs, the "You" row, provisional marks, pagination.
    await first.goto("/leaderboard?speed=blitz&page=1");
    await heading(first, "Leaderboard").waitFor();
    await expect(first.locator("html")).toHaveAttribute("data-theme", theme);
    const rows = first.locator("tbody tr");
    await rows.filter({ hasText: secondName }).locator("img").waitFor();
    await expect(rows).toHaveCount(25);
    await expect(rows.filter({ hasText: firstName })).toHaveText(/You.*\d+\? provisional/);
    if (theme === "classic") await shoot(first, "leaderboard-classic-light", "light");
    if (theme === "nitro") await shoot(first, "leaderboard-nitro-dark", "dark");
    const tabs = first.getByRole("navigation", { name: "Speed" });
    await keyFocus(first, tabs.getByRole("link", { name: "Blitz" }));
    await audit.run(first, "leaderboard-tab");
    await keyFocus(first, first.locator(".leaderboard-me").getByRole("link", { name: firstName }));
    await audit.run(first, "leaderboard-own-row");
    const pages = first.getByRole("navigation", { name: "Leaderboard pages" });
    await keyFocus(first, pages.getByRole("link", { name: "Next page" }));
    await audit.run(first, "leaderboard-next");
    await first.keyboard.press("Enter");
    await pages.getByText("Page 2 of 3").waitFor();
    await keyFocus(first, pages.getByRole("link", { name: "Previous page" }));
    await audit.run(first, "leaderboard-page-2");

    // Another player's profile: ratings, chart, data table, recent games.
    await first.goto(`/players/${secondName}`);
    await heading(first, secondName).waitFor();
    await first.getByText(/Blitz rating went from \d+ to \d+ over 2 games/).waitFor();
    await first.locator(".profile-header img").waitFor();
    if (theme === "gilded") await shoot(first, "profile-gilded-light", "light");
    if (theme === "classic") await shoot(first, "profile-phone-classic-light", "light", 390, 844);
    await keyFocus(first, first.getByRole("group", { name: "Speed" }).getByRole("button", { name: "Blitz" }));
    await audit.run(first, "profile-speed");
    const data = first.locator(".rating-chart-data summary");
    await keyFocus(first, data);
    await first.keyboard.press("Enter");
    await first.locator(".rating-chart-data table").waitFor();
    await audit.run(first, "profile-data");
    await keyFocus(first, first.getByRole("link", { name: `Replay game against ${firstName}` }));
    await audit.run(first, "profile-replay");

    // Own profile: the avatar editor, its error message and a chosen picture.
    await first.goto(`/players/${firstName}`);
    await heading(first, firstName).waitFor();
    await first.getByRole("heading", { name: "Avatar", exact: true }).waitFor();
    await first.locator(".profile-games img").waitFor();
    // The chart loads after the profile and adds about 285px above the recent games.
    await first.getByText(/Blitz rating went from \d+ to \d+ over 2 games/).waitFor();
    if (theme === "classic") await shoot(first, "profile-classic-dark", "dark");
    const fileInput = first.getByLabel("Choose an image");
    await fileInput.setInputFiles({ name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg });
    await first.getByRole("alert").filter({ hasText: "Use a PNG, JPEG, WebP or GIF image." }).waitFor();
    await keyFocus(first, fileInput);
    await audit.run(first, "avatar-error");
    await fileInput.setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: rainbowPng() });
    await expectImageLoaded(first.getByRole("img", { name: "Preview of your new avatar" }), "Avatar preview did not load");
    await keyFocus(first, button(first, "Upload"));
    await audit.run(first, "avatar-preview");
  }

  // Every non-text indicator and the focus ring were actually sampled.
  await audit.report(["focus", "chart mark", "tab underline", "avatar letter", "file text"]);
});
