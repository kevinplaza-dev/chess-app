import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { crc32, deflateSync } from "node:zlib";
import { chromium } from "playwright";

// Creates three disposable local accounts and one rated blitz game through matchmaking.
const target = new URL(process.env.GAME_URL ?? "http://localhost:5173");
assert(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && /^https?:$/.test(target.protocol),
  "Use a loopback development server for the profile smoke.");
const base = target.origin;
const sizes = [[320, 568], [375, 812], [1280, 800]];
const gamePath = /^\/games\/[0-9a-f-]{36}$/;
const typeError = "Use a PNG, JPEG, WebP or GIF image.";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const errors = [];
const roles = ["first", "second", "viewer"];
const contexts = [];
for (const role of roles) {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  context.on("page", page => page.on("pageerror", error => errors.push(`${role}: ${error.message}`)));
  contexts.push(context);
}
const [first, second, viewer] = await Promise.all(contexts.map(context => context.newPage()));
const names = {};
const tokens = {};

async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.fail(message);
}

// Returns the username; keeps the access token for direct API calls (step 6).
async function register(context, prefix) {
  const csrf = await context.request.get(`${base}/api/v1/auth/csrf`, { maxRedirects: 0 });
  assert.equal(csrf.status(), 200);
  const username = `${prefix}_${randomBytes(8).toString("hex")}`;
  const response = await context.request.post(`${base}/api/v1/auth/register`, {
    maxRedirects: 0,
    headers: { Origin: base, "X-CSRF-Token": (await csrf.json()).csrf_token },
    data: { username, email: `${username}@example.com`, password: randomBytes(24).toString("base64url") },
  });
  assert.equal(response.status(), 201, "Local registration failed");
  tokens[username] = (await response.json()).access_token;
  return username;
}

/** A valid 64×64 RGB PNG (the server needs at least 32×32) built in memory, so no binary fixture lives in the repo. */
function png() {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const size = 64;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit depth, truecolour, default compression/filter/interlace.
  const rows = [];
  for (let y = 0; y < size; y++) {
    rows.push(0); // Filter type "none" for each scanline.
    for (let x = 0; x < size; x++) rows.push(x * 4, y * 4, 160);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0)),
  ]);
}
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');

// Substring match: labels may sit inside a longer status line.
const text = (page, value) => page.getByText(value).first();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const connected = page => page.getByText("Connected", { exact: true }).first().waitFor();
const square = (page, name) => page.getByRole("group", { name: "Chessboard" }).locator(`[data-square="${name}"]`);
const navAvatar = page => page.getByRole("navigation", { name: "Main navigation" }).locator(".nav-profile .avatar");
const heading = (page, name) => page.getByRole("heading", { level: 1, name, exact: true });

async function move(page, other, from, to, side) {
  await square(page, from).click();
  await square(page, to).click();
  await other.getByRole("heading", { name: `${side} to move` }).waitFor();
  await page.getByRole("heading", { name: `${side} to move` }).waitFor();
}

// Tabs towards the target in document order until it has keyboard focus.
async function tabTo(page, locator) {
  await locator.waitFor();
  const backwards = await locator.evaluate(el =>
    Boolean(document.activeElement && document.activeElement !== document.body
      && (el.compareDocumentPosition(document.activeElement) & Node.DOCUMENT_POSITION_FOLLOWING)));
  for (let i = 0; i < 60; i++) {
    if (await locator.evaluate(el => el === document.activeElement && el.matches(":focus-visible"))) return;
    await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
  }
  assert.fail(`Unreachable by keyboard: ${locator}`);
}

async function layout(page, stage) {
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${stage} overflows at ${width}×${height} in ${scheme}`);
      if (process.env.PROFILE_SCREENSHOTS) {
        await mkdir(process.env.PROFILE_SCREENSHOTS, { recursive: true });
        await page.screenshot({
          path: `${process.env.PROFILE_SCREENSHOTS}/${stage}-${scheme}-${width}x${height}.png`, fullPage: true,
        });
      }
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function search(page) {
  await page.goto(`${base}/play`);
  await page.getByLabel("Time control").selectOption("3+2");
  await button(page, "Find opponent").click();
}

/** Colour shown in "You · White/Black" once the game state has loaded. */
async function colour(page) {
  const label = await page.getByText(/^You · (White|Black)$/).first().textContent();
  return label?.endsWith("Black") ? "black" : "white";
}

try {
  // 1. Three accounts; two of them queue for 3+2 and are paired into one rated blitz game.
  names.first = await register(contexts[0], "pa");
  names.second = await register(contexts[1], "pb");
  names.viewer = await register(contexts[2], "pc");
  await search(first);
  await heading(first, "Rated play").waitFor();
  await first.getByRole("heading", { name: "Searching for an opponent" }).waitFor();
  await search(second);
  await Promise.all([first, second].map(page => page.waitForURL(url => gamePath.test(url.pathname), { timeout: 20000 })));
  assert.equal(first.url(), second.url(), "Matchmaking paired the players into different games");
  const gameId = new URL(first.url()).pathname.split("/").at(-1);
  await Promise.all([connected(first), connected(second)]);
  let white = first, black = second;
  await until(async () => (await colour(first)) !== (await colour(second)), "Players never saw opposite colours");
  if ((await colour(first)) === "black") [white, black] = [second, first];
  const whiteName = white === first ? names.first : names.second;
  const blackName = white === first ? names.second : names.first;

  // 2. Both move (so the game counts), then White resigns: a rated result.
  await move(white, black, "e2", "e4", "Black");
  await move(black, white, "e7", "e5", "White");
  await button(white, "Resign").click();
  await button(white, "Confirm resignation").click();
  for (const page of [white, black]) await text(page, "Black wins by resignation").waitFor();

  // 3. Leaderboard: both players listed, the viewer's own row marked "You", ratings provisional.
  await white.goto(`${base}/leaderboard?speed=blitz`);
  await heading(white, "Leaderboard").waitFor();
  const rows = white.locator("tbody tr");
  await rows.filter({ hasText: blackName }).waitFor();
  const mine = rows.filter({ hasText: whiteName });
  assert.equal(await mine.getAttribute("aria-current"), "true");
  assert.match((await mine.textContent()) ?? "", /You/);
  assert.equal(await rows.filter({ hasText: blackName }).getAttribute("aria-current"), null);
  assert.equal(await white.locator('tbody tr[aria-current="true"]').count(), 1);
  for (const name of [whiteName, blackName]) {
    const cells = rows.filter({ hasText: name }).locator("td");
    assert.match((await cells.nth(2).textContent()) ?? "", /^\d+\? provisional$/, `${name} is not provisional`);
    assert.equal((await cells.nth(3).textContent())?.trim(), "1");
  }
  assert.equal(await rows.filter({ hasText: names.viewer }).count(), 0, "A player with no rated games is listed");
  await text(white, "Your rank:").waitFor();

  // Keyboard: the speed tabs are reachable and switch the board.
  const speedNav = white.getByRole("navigation", { name: "Speed" });
  assert.equal(await speedNav.getByRole("link", { name: "Blitz" }).getAttribute("aria-current"), "page");
  await tabTo(white, speedNav.getByRole("link", { name: "Rapid" }));
  await white.keyboard.press("Enter");
  await white.waitForURL(url => url.searchParams.get("speed") === "rapid");
  await white.getByRole("heading", { name: "No rated rapid games yet" }).waitFor();
  await tabTo(white, speedNav.getByRole("link", { name: "Blitz" }));
  await white.keyboard.press("Enter");
  await rows.filter({ hasText: whiteName }).waitFor();
  await layout(white, "leaderboard");

  // 4. Profile as the third player: heading, ratings, chart text, the game without a Replay link.
  await viewer.goto(`${base}/players/${whiteName}`);
  await heading(viewer, whiteName).waitFor();
  await viewer.getByRole("heading", { name: "Ratings" }).waitFor();
  const blitzCard = viewer.locator(".profile-ratings li").filter({ has: viewer.getByRole("heading", { name: "Blitz" }) });
  assert.match((await blitzCard.textContent()) ?? "", /\d+\? provisional/);
  await text(viewer, /Blitz rating went from \d+ to \d+ over \d+ games?/).waitFor();
  const viewerGames = viewer.locator(".profile-games li");
  await viewerGames.first().waitFor();
  assert.match((await viewerGames.first().textContent()) ?? "", new RegExp(`vs ${blackName}.*Loss`));
  assert.equal(await viewer.getByRole("link", { name: /^Replay/ }).count(), 0, "Non-participant sees a Replay link");
  assert.equal(await viewer.getByRole("heading", { name: "Avatar", exact: true }).count(), 0);
  await layout(viewer, "profile-other");

  // 5. Own profile: Replay link for the participant; keyboard speed buttons.
  await white.goto(`${base}/players/${whiteName}`);
  await heading(white, whiteName).waitFor();
  await white.getByRole("heading", { name: "Avatar", exact: true }).waitFor();
  const replay = white.getByRole("link", { name: `Replay game against ${blackName}` });
  assert.equal(await replay.getAttribute("href"), `/history/online/${gameId}`);
  await text(white, /Blitz rating went from \d+ to \d+ over \d+ games?/).waitFor();
  const speeds = white.getByRole("group", { name: "Speed" });
  await tabTo(white, speeds.getByRole("button", { name: "Bullet" }));
  await white.keyboard.press("Enter");
  assert.equal(await speeds.getByRole("button", { name: "Bullet" }).getAttribute("aria-pressed"), "true");
  await text(white, "No rated bullet games yet").waitFor();
  await tabTo(white, speeds.getByRole("button", { name: "Blitz" }));
  await white.keyboard.press("Enter");
  await text(white, /Blitz rating went from/).waitFor();

  // 6. Avatar: the client rejects an SVG; the API rejects one sent directly with 415.
  const fileInput = white.getByLabel("Choose an image");
  assert.equal(await navAvatar(white).locator("img").count(), 0);
  await fileInput.setInputFiles({ name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg });
  await white.getByRole("alert").filter({ hasText: typeError }).waitFor();
  assert.equal(await fileInput.getAttribute("aria-invalid"), "true");
  assert(await button(white, "Upload").isDisabled(), "Upload enabled for an SVG");
  const direct = await contexts[0].request.post(`${base}/api/v1/users/me/avatar`, {
    headers: { Origin: base, Authorization: `Bearer ${tokens[whiteName]}` },
    multipart: { file: { name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg } },
  });
  assert.equal(direct.status(), 415, `Direct SVG upload returned ${direct.status()}`);

  // A generated PNG uploads by keyboard; the nav avatar becomes a WebP picture.
  await fileInput.setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: png() });
  await white.getByRole("img", { name: "Preview of your new avatar" }).waitFor();
  assert.equal(await white.getByRole("alert").filter({ hasText: typeError }).count(), 0);
  await tabTo(white, button(white, "Upload"));
  await white.keyboard.press("Enter");
  await white.getByRole("status").filter({ hasText: "Avatar updated." }).waitFor();
  const navImage = navAvatar(white).locator("img");
  await navImage.waitFor();
  const src = await navImage.getAttribute("src");
  assert.match(src ?? "", new RegExp(`^/api/v1/users/${whiteName}/avatar\\?v=`));
  const picture = await contexts[0].request.get(new URL(src, base).href);
  assert.equal(picture.status(), 200);
  assert.equal(picture.headers()["content-type"], "image/webp");
  await white.getByRole("img", { name: `${whiteName}'s avatar` }).waitFor();
  await layout(white, "profile-own-avatar");

  // Remove brings the letter avatar back.
  await button(white, "Remove").click();
  await white.getByRole("status").filter({ hasText: "Avatar removed." }).waitFor();
  await until(async () => (await navAvatar(white).locator("img").count()) === 0, "Nav avatar picture stayed");
  assert.equal((await navAvatar(white).textContent())?.trim(), whiteName[0].toUpperCase());
  await button(white, "Remove").waitFor({ state: "detached" });
  await layout(white, "profile-own");

  // 7. Black sees the win; an unknown player shows the not-found page; no page errors anywhere.
  await black.goto(`${base}/players/${blackName}`);
  const win = black.locator(".profile-games li").first();
  await win.waitFor();
  assert.match((await win.textContent()) ?? "", new RegExp(`vs ${whiteName}.*Win`));
  await black.getByRole("link", { name: `Replay game against ${whiteName}` }).waitFor();
  await viewer.goto(`${base}/players/nobody_${randomBytes(4).toString("hex")}`);
  await heading(viewer, "Player not found").waitFor();
  await layout(viewer, "profile-missing");
  assert.deepEqual(errors, []);
  console.log("Profile smoke passed: rated matchmaking game, leaderboard rows with You and provisional marks, "
    + "profile ratings, chart text, Replay visibility, SVG rejected (client and 415), PNG avatar as WebP in nav, "
    + "remove, not-found page, keyboard tabs and upload, layouts at three sizes in light and dark.");
} finally {
  await browser.close();
}
