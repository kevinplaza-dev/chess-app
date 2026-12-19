import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, expectNoHorizontalOverflow, register, reviewScreenshots, screenshot, tabTo, test, until } from "./support/fixtures";
import { button, colour, connected, gamePath, heading, move, search, text } from "./support/game";
import { gradientPng, svg } from "./support/images";

// Three accounts and one rated blitz game through matchmaking: leaderboard rows with You and
// provisional marks, profile ratings, chart text, Replay visibility, SVG rejected (client and 415),
// PNG avatar as WebP in nav, remove, not-found page, keyboard tabs and upload, layouts.
const sizes = [[320, 568], [375, 812], [1280, 800]] as const;
const typeError = "Use a PNG, JPEG, WebP or GIF image.";

test("rated game, leaderboard, profiles and avatars", async ({ base, newContext, errors }, testInfo) => {
  // The missing player's profile is answered 404 by design.
  errors.allowConsole(/status of 404 .*\(\S+\/api\/v1\/users\/nobody_[0-9a-f]+\)$/);
  const roles = ["first", "second", "viewer"] as const;
  const contexts = await Promise.all(roles.map(role => newContext({ role, reducedMotion: "reduce" })));
  const [firstContext, secondContext, viewerContext] = contexts;
  if (!firstContext || !secondContext || !viewerContext) throw new Error("contexts not created");
  const [first, second, viewer] = await Promise.all(contexts.map(context => context.newPage())) as [Page, Page, Page];
  const navAvatar = (page: Page) => page.getByRole("navigation", { name: "Main navigation" }).locator(".nav-profile .avatar");

  async function layout(page: Page, stage: string) {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => document.fonts.ready.then(() => {}));
        await expectNoHorizontalOverflow(page, `${stage} overflows at ${width}×${height} in ${scheme}`);
        if (reviewScreenshots) await screenshot(page, testInfo, `${stage}-${scheme}-${width}x${height}`);
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 800 });
  }

  // 1. Three accounts; two of them queue for 3+2 and are paired into one rated blitz game.
  const firstAccount = await register(firstContext.request, base, "pa");
  const secondAccount = await register(secondContext.request, base, "pb");
  const viewerAccount = await register(viewerContext.request, base, "pc");
  await search(first);
  await heading(first, "Rated play").waitFor();
  await first.getByRole("heading", { name: "Searching for an opponent" }).waitFor();
  await search(second);
  await Promise.all([first, second].map(page => page.waitForURL(url => gamePath.test(url.pathname), { timeout: 20_000 })));
  expect(first.url(), "Matchmaking paired the players into different games").toBe(second.url());
  const gameId = new URL(first.url()).pathname.split("/").at(-1);
  await Promise.all([connected(first), connected(second)]);
  let white = first, black = second;
  await until(async () => (await colour(first)) !== (await colour(second)), "Players never saw opposite colours");
  if ((await colour(first)) === "black") [white, black] = [second, first];
  const [whiteAccount, blackAccount] = white === first ? [firstAccount, secondAccount] : [secondAccount, firstAccount];
  const whiteContext = white === first ? firstContext : secondContext;
  const whiteName = whiteAccount.username;
  const blackName = blackAccount.username;

  // 2. Both move (so the game counts), then White resigns: a rated result.
  await move(white, black, "e2", "e4", "Black");
  await move(black, white, "e7", "e5", "White");
  await button(white, "Resign").click();
  await button(white, "Confirm resignation").click();
  for (const page of [white, black]) await text(page, "Black wins by resignation").waitFor();

  // 3. Leaderboard: both players listed, the viewer's own row marked "You", ratings provisional.
  await white.goto("/leaderboard?speed=blitz");
  await heading(white, "Leaderboard").waitFor();
  const rows = white.locator("tbody tr");
  await rows.filter({ hasText: blackName }).waitFor();
  const mine = rows.filter({ hasText: whiteName });
  expect(await mine.getAttribute("aria-current")).toBe("true");
  expect((await mine.textContent()) ?? "").toMatch(/You/);
  expect(await rows.filter({ hasText: blackName }).getAttribute("aria-current")).toBeNull();
  expect(await white.locator('tbody tr[aria-current="true"]').count()).toBe(1);
  for (const name of [whiteName, blackName]) {
    const cells = rows.filter({ hasText: name }).locator("td");
    expect((await cells.nth(2).textContent()) ?? "", `${name} is not provisional`).toMatch(/^\d+\? provisional$/);
    expect((await cells.nth(3).textContent())?.trim()).toBe("1");
  }
  expect(await rows.filter({ hasText: viewerAccount.username }).count(), "A player with no rated games is listed").toBe(0);
  await text(white, "Your rank:").waitFor();

  // Keyboard: the speed tabs are reachable and switch the board.
  const speedNav = white.getByRole("navigation", { name: "Speed" });
  expect(await speedNav.getByRole("link", { name: "Blitz" }).getAttribute("aria-current")).toBe("page");
  await tabTo(white, speedNav.getByRole("link", { name: "Rapid" }));
  await white.keyboard.press("Enter");
  await white.waitForURL(url => url.searchParams.get("speed") === "rapid");
  await white.getByRole("heading", { name: "No rated rapid games yet" }).waitFor();
  await tabTo(white, speedNav.getByRole("link", { name: "Blitz" }));
  await white.keyboard.press("Enter");
  await rows.filter({ hasText: whiteName }).waitFor();
  await layout(white, "leaderboard");

  // 4. Profile as the third player: heading, ratings, chart text, the game without a Replay link.
  await viewer.goto(`/players/${whiteName}`);
  await heading(viewer, whiteName).waitFor();
  await viewer.getByRole("heading", { name: "Ratings" }).waitFor();
  const blitzCard = viewer.locator(".profile-ratings li").filter({ has: viewer.getByRole("heading", { name: "Blitz" }) });
  expect((await blitzCard.textContent()) ?? "").toMatch(/\d+\? provisional/);
  await text(viewer, /Blitz rating went from \d+ to \d+ over \d+ games?/).waitFor();
  const viewerGames = viewer.locator(".profile-games li");
  await viewerGames.first().waitFor();
  expect((await viewerGames.first().textContent()) ?? "").toMatch(new RegExp(`vs ${blackName}.*Loss`));
  expect(await viewer.getByRole("link", { name: /^Replay/ }).count(), "Non-participant sees a Replay link").toBe(0);
  expect(await viewer.getByRole("heading", { name: "Avatar", exact: true }).count()).toBe(0);
  await layout(viewer, "profile-other");

  // 5. Own profile: Replay link for the participant; keyboard speed buttons.
  await white.goto(`/players/${whiteName}`);
  await heading(white, whiteName).waitFor();
  await white.getByRole("heading", { name: "Avatar", exact: true }).waitFor();
  const replay = white.getByRole("link", { name: `Replay game against ${blackName}` });
  expect(await replay.getAttribute("href")).toBe(`/history/online/${gameId}`);
  await text(white, /Blitz rating went from \d+ to \d+ over \d+ games?/).waitFor();
  const speeds = white.getByRole("group", { name: "Speed" });
  await tabTo(white, speeds.getByRole("button", { name: "Bullet" }));
  await white.keyboard.press("Enter");
  expect(await speeds.getByRole("button", { name: "Bullet" }).getAttribute("aria-pressed")).toBe("true");
  await text(white, "No rated bullet games yet").waitFor();
  await tabTo(white, speeds.getByRole("button", { name: "Blitz" }));
  await white.keyboard.press("Enter");
  await text(white, /Blitz rating went from/).waitFor();

  // 6. Avatar: the client rejects an SVG; the API rejects one sent directly with 415.
  const fileInput = white.getByLabel("Choose an image");
  expect(await navAvatar(white).locator("img").count()).toBe(0);
  await fileInput.setInputFiles({ name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg });
  await white.getByRole("alert").filter({ hasText: typeError }).waitFor();
  expect(await fileInput.getAttribute("aria-invalid")).toBe("true");
  expect(await button(white, "Upload").isDisabled(), "Upload enabled for an SVG").toBe(true);
  const direct = await whiteContext.request.post(`${base}/api/v1/users/me/avatar`, {
    headers: { Origin: base, Authorization: `Bearer ${whiteAccount.token}` },
    multipart: { file: { name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg } },
  });
  expect(direct.status(), `Direct SVG upload returned ${direct.status()}`).toBe(415);

  // A generated PNG uploads by keyboard; the nav avatar becomes a WebP picture.
  await fileInput.setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: gradientPng() });
  await white.getByRole("img", { name: "Preview of your new avatar" }).waitFor();
  expect(await white.getByRole("alert").filter({ hasText: typeError }).count()).toBe(0);
  await tabTo(white, button(white, "Upload"));
  await white.keyboard.press("Enter");
  await white.getByRole("status").filter({ hasText: "Avatar updated." }).waitFor();
  const navImage = navAvatar(white).locator("img");
  await navImage.waitFor();
  const src = await navImage.getAttribute("src");
  expect(src ?? "").toMatch(new RegExp(`^/api/v1/users/${whiteName}/avatar\\?v=`));
  const picture = await whiteContext.request.get(new URL(src!, base).href);
  expect(picture.status()).toBe(200);
  expect(picture.headers()["content-type"]).toBe("image/webp");
  await white.getByRole("img", { name: `${whiteName}'s avatar` }).waitFor();
  await layout(white, "profile-own-avatar");

  // Remove brings the letter avatar back.
  await button(white, "Remove").click();
  await white.getByRole("status").filter({ hasText: "Avatar removed." }).waitFor();
  await until(async () => (await navAvatar(white).locator("img").count()) === 0, "Nav avatar picture stayed");
  expect((await navAvatar(white).textContent())?.trim()).toBe(whiteName[0]!.toUpperCase());
  await button(white, "Remove").waitFor({ state: "detached" });
  await layout(white, "profile-own");

  // 7. Black sees the win; an unknown player shows the not-found page; no page errors anywhere.
  await black.goto(`/players/${blackName}`);
  const win = black.locator(".profile-games li").first();
  await win.waitFor();
  expect((await win.textContent()) ?? "").toMatch(new RegExp(`vs ${whiteName}.*Win`));
  await black.getByRole("link", { name: `Replay game against ${whiteName}` }).waitFor();
  await viewer.goto(`/players/nobody_${randomBytes(4).toString("hex")}`);
  await heading(viewer, "Player not found").waitFor();
  await layout(viewer, "profile-missing");
});
