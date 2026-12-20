import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { activate, checkLayouts, expect, expectImageLoaded, type Player, test } from "./support/fixtures";
import { button, heading, pairByMatchmaking, playThenResign, text } from "./support/game";
import { gradientPng, svg } from "./support/images";

// Three accounts and one rated blitz game through matchmaking: leaderboard rows with You and
// provisional marks, profile ratings, chart text, Replay visibility, SVG rejected (client and 415),
// PNG avatar as WebP in nav, remove, not-found page, keyboard tabs and upload, layouts.
const sizes = [[320, 568], [375, 812], [1280, 800]] as const;
const typeError = "Use a PNG, JPEG, WebP or GIF image.";

test("rated game, leaderboard, profiles and avatars", async ({ base, players }, testInfo) => {
  // 1. Three accounts; two of them queue for 3+2 and are paired into one rated blitz game.
  const all = await players({ first: "pa", second: "pb", viewer: "pc" }, { reducedMotion: "reduce" });
  const [w, b] = await pairByMatchmaking(all.first, all.second);
  const [white, black, viewer] = [w.page, b.page, all.viewer.page];
  const [whiteName, blackName] = [w.account.username, b.account.username];
  const gameId = new URL(white.url()).pathname.split("/").at(-1);
  const navAvatar = (page: Page) => page.getByRole("navigation", { name: "Account" }).locator(".nav-profile .avatar");
  const layout = (page: Page, stage: string) => checkLayouts(page, testInfo, stage, sizes);

  // 2. Both move (so the game counts), then White resigns: a rated result.
  await playThenResign(white, black);

  // 3. Leaderboard: both players listed, the viewer's own row marked "You", ratings provisional.
  // The e2e board keeps earlier runs' players, so White opens the page that lists each player.
  const rows = white.locator("tbody tr");
  async function openRow(player: Player) {
    const response = await player.context.request.get(`${base}/api/v1/leaderboard?speed=blitz`,
      { headers: { Authorization: `Bearer ${player.account.token}` } });
    expect(response.status()).toBe(200);
    await white.goto(`/leaderboard?speed=blitz&page=${(await response.json()).me.page}`);
    await heading(white, "Leaderboard").waitFor();
    const row = rows.filter({ hasText: player.account.username });
    await expect(row.locator("td").nth(2), `${player.account.username} is not provisional`).toHaveText(/^\d+\? provisional$/);
    await expect(row.locator("td").nth(3)).toHaveText("1");
    await expect(rows.filter({ hasText: all.viewer.account.username }), "A player with no rated games is listed").toHaveCount(0);
    return row;
  }
  await expect(await openRow(b)).not.toHaveAttribute("aria-current");
  const mine = await openRow(w);
  await expect(mine).toHaveAttribute("aria-current", "true");
  await expect(mine).toHaveText(/You/);
  await expect(white.locator('tbody tr[aria-current="true"]')).toHaveCount(1);
  await text(white, "Your rank:").waitFor();

  // Keyboard: the speed tabs are reachable and switch the board; "Show my row" finds White again.
  const speedNav = white.getByRole("navigation", { name: "Speed" });
  await expect(speedNav.getByRole("link", { name: "Blitz" })).toHaveAttribute("aria-current", "page");
  await activate(white, speedNav.getByRole("link", { name: "Rapid" }));
  await white.waitForURL(url => url.searchParams.get("speed") === "rapid");
  // The e2e server keeps earlier runs' games, so the rapid board may be empty or not; either way it loads.
  await white.getByRole("heading", { name: "No rated rapid games yet" }).or(rows.first()).waitFor();
  await expect(speedNav.getByRole("link", { name: "Rapid" })).toHaveAttribute("aria-current", "page");
  await activate(white, speedNav.getByRole("link", { name: "Blitz" }));
  await activate(white, white.getByRole("link", { name: "Show my row" }));
  await mine.waitFor();
  await layout(white, "leaderboard");

  // 4. Profile as the third player: heading, ratings, chart text, the game without a Replay link.
  await viewer.goto(`/players/${whiteName}`);
  await heading(viewer, whiteName).waitFor();
  await viewer.getByRole("heading", { name: "Ratings" }).waitFor();
  const blitzCard = viewer.locator(".profile-ratings li").filter({ has: viewer.getByRole("heading", { name: "Blitz" }) });
  await expect(blitzCard).toHaveText(/\d+\? provisional/);
  await text(viewer, /Blitz rating went from \d+ to \d+ over \d+ games|One rated blitz game so far, rating \d+/).waitFor();
  await expect(viewer.locator(".profile-games tbody tr").first()).toHaveText(new RegExp(`^Loss by resignation.*vs ${blackName}`));
  await expect(viewer.getByRole("link", { name: /^Replay/ }), "Non-participant sees a Replay link").toHaveCount(0);
  await expect(viewer.getByRole("heading", { name: "Avatar", exact: true })).toHaveCount(0);
  await layout(viewer, "profile-other");

  // 5. Own profile: Replay link for the participant; keyboard speed buttons.
  await white.goto(`/players/${whiteName}`);
  await heading(white, whiteName).waitFor();
  await white.getByRole("heading", { name: "Avatar", exact: true }).waitFor();
  await expect(white.getByRole("link", { name: `Replay game against ${blackName}` }))
    .toHaveAttribute("href", `/history/online/${gameId}`);
  await text(white, /Blitz rating went from \d+ to \d+ over \d+ games|One rated blitz game so far, rating \d+/).waitFor();
  const speeds = white.getByRole("group", { name: "Speed" });
  await activate(white, speeds.getByRole("button", { name: "Bullet" }));
  await expect(speeds.getByRole("button", { name: "Bullet" })).toHaveAttribute("aria-pressed", "true");
  await text(white, "No rated bullet games yet").waitFor();
  await activate(white, speeds.getByRole("button", { name: "Blitz" }));
  await text(white, /Blitz rating went from|One rated blitz game so far/).waitFor();

  // 6. Avatar: the client rejects an SVG; the API rejects one sent directly with 415.
  const fileInput = white.getByLabel("Choose an image");
  await expect(navAvatar(white).locator("img")).toHaveCount(0);
  await fileInput.setInputFiles({ name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg });
  await white.getByRole("alert").filter({ hasText: typeError }).waitFor();
  await expect(fileInput).toHaveAttribute("aria-invalid", "true");
  await expect(button(white, "Upload"), "Upload enabled for an SVG").toBeDisabled();
  const direct = await w.context.request.post(`${base}/api/v1/users/me/avatar`, {
    headers: { Origin: base, Authorization: `Bearer ${w.account.token}` },
    multipart: { file: { name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg } },
  });
  expect(direct.status(), `Direct SVG upload returned ${direct.status()}`).toBe(415);

  // A generated PNG uploads by keyboard; the nav avatar becomes a WebP picture.
  await fileInput.setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: gradientPng() });
  await expectImageLoaded(white.getByRole("img", { name: "Preview of your new avatar" }), "Avatar preview did not load");
  await expect(white.getByRole("alert").filter({ hasText: typeError })).toHaveCount(0);
  await activate(white, button(white, "Upload"));
  await white.getByRole("status").filter({ hasText: "Avatar updated." }).waitFor();
  const navImage = navAvatar(white).locator("img");
  await expect(navImage).toHaveAttribute("src", new RegExp(`^/api/v1/users/${whiteName}/avatar\\?v=`));
  const picture = await w.context.request.get(new URL((await navImage.getAttribute("src"))!, base).href);
  expect(picture.status()).toBe(200);
  expect(picture.headers()["content-type"]).toBe("image/webp");
  await expectImageLoaded(white.getByRole("img", { name: `${whiteName}'s avatar` }), "Nav avatar did not load");
  await layout(white, "profile-own-avatar");

  // Remove brings the letter avatar back.
  await button(white, "Remove").click();
  await white.getByRole("status").filter({ hasText: "Avatar removed." }).waitFor();
  await expect(navAvatar(white).locator("img"), "Nav avatar picture stayed").toHaveCount(0);
  await expect(navAvatar(white)).toHaveText(whiteName[0]!.toUpperCase());
  await button(white, "Remove").waitFor({ state: "detached" });
  await layout(white, "profile-own");

  // 7. Black sees the win; an unknown player shows the not-found page; no page errors anywhere.
  await black.goto(`/players/${blackName}`);
  await expect(black.locator(".profile-games tbody tr").first()).toHaveText(new RegExp(`^Win by resignation.*vs ${whiteName}`));
  await black.getByRole("link", { name: `Replay game against ${whiteName}` }).waitFor();
  await viewer.goto(`/players/nobody_${randomBytes(4).toString("hex")}`);
  await heading(viewer, "Player not found").waitFor();
  await layout(viewer, "profile-missing");
});
