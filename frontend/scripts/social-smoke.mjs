import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

// Creates three disposable local accounts and three private games.
const target = new URL(process.env.GAME_URL ?? "http://localhost:5173");
assert(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && /^https?:$/.test(target.protocol),
  "Use a loopback development server for the social smoke.");
const base = target.origin;
// Any word on the server's mask list works; override it if the list changes.
const masked = process.env.SMOKE_MASKED_WORD ?? "fuck";
const sizes = [[320, 568], [375, 812], [1280, 800]];
const gamePath = /^\/games\/[0-9a-f-]{36}$/;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const errors = [];
const roles = ["white", "black", "spectator"];
const contexts = [];
for (const role of roles) {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  context.on("page", page => page.on("pageerror", error => errors.push(`${role}: ${error.message}`)));
  contexts.push(context);
}
await contexts[0].grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
const [white, black, spectator] = await Promise.all(contexts.map(context => context.newPage()));
const names = {};

async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.fail(message);
}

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
  return username;
}

// Substring match: labels may sit inside a longer status line.
const text = (page, value) => page.getByText(value).first();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const chatLog = page => page.getByRole("log", { name: "Chat messages" });
const connected = page => page.getByText("Connected", { exact: true }).first().waitFor();
const square = (page, name) => page.getByRole("group", { name: "Chessboard" }).locator(`[data-square="${name}"]`);

async function createRoom(page, opponent) {
  await page.goto(`${base}/games`);
  await page.getByLabel("Opponent’s username").fill(opponent);
  await page.getByLabel("Time control").selectOption("3+2");
  await button(page, "Create game").click();
  await page.waitForURL(url => gamePath.test(url.pathname));
  await connected(page);
  return page.url();
}

async function move(page, other, from, to, side) {
  await square(page, from).click();
  await square(page, to).click();
  await other.getByRole("heading", { name: `${side} to move` }).waitFor();
  await page.getByRole("heading", { name: `${side} to move` }).waitFor();
}

async function shows(page, name, piece) {
  await until(async () => (await square(page, name).getAttribute("aria-label"))?.startsWith(`${name}, ${piece}`),
    `${piece} never appeared on ${name}`);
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

async function focused(locator, message) {
  assert(await locator.evaluate(el => el === document.activeElement), message);
}

async function sendChat(page, message) {
  await page.getByLabel("Message", { exact: true }).fill(message);
  await button(page, "Send").click();
}

async function layout(page, stage) {
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${stage} overflows at ${width}×${height} in ${scheme}`);
      if (process.env.SOCIAL_SCREENSHOTS) {
        await mkdir(process.env.SOCIAL_SCREENSHOTS, { recursive: true });
        await page.screenshot({
          path: `${process.env.SOCIAL_SCREENSHOTS}/${stage}-${scheme}-${width}x${height}.png`, fullPage: true,
        });
      }
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

try {
  // 1. Three accounts; White creates a 3+2 private room; both connect and move.
  names.white = await register(contexts[0], "w");
  names.black = await register(contexts[1], "b");
  names.spectator = await register(contexts[2], "s");
  const firstGame = await createRoom(white, names.black);
  const gameId = new URL(firstGame).pathname.split("/").at(-1);
  await black.goto(firstGame);
  await connected(black);
  await text(white, `${names.black} is online`).waitFor();
  await text(black, `${names.white} is online`).waitFor();
  await move(white, black, "e2", "e4", "Black");
  await move(black, white, "e7", "e5", "White");

  // 2. White shares a watch link; the spectator opens it.
  await white.getByRole("heading", { name: "Spectators" }).scrollIntoViewIfNeeded();
  const created = white.waitForResponse(`${base}/api/v1/games/${gameId}/watch-link`);
  await button(white, "Create watch link").click();
  assert.equal((await created).status(), 201);
  const linkInput = white.getByLabel("Watch link", { exact: true });
  await until(async () => (await linkInput.inputValue()) !== "", "Watch link never filled in");
  const link = await linkInput.inputValue();
  assert.equal(link.slice(0, link.indexOf("#")), `${base}/watch/${gameId}`);
  assert.match(link.slice(link.indexOf("#")), /^#k=[A-Za-z0-9_-]{43}$/);
  assert.equal(await linkInput.getAttribute("readonly"), "");
  await button(white, "Copy").click();
  await white.getByRole("status").filter({ hasText: /^(Link copied|Copy blocked — select the link)$/ }).waitFor();
  await button(white, "New link").waitFor();

  await spectator.goto(link);
  await spectator.getByRole("heading", { name: `Watching ${names.white} vs ${names.black}` }).waitFor();
  assert.equal(await spectator.evaluate(() => location.hash), "");
  assert.equal(new URL(spectator.url()).pathname, `/watch/${gameId}`);
  const watchSquares = spectator.getByRole("group", { name: "Chessboard" }).locator("[data-square]");
  assert.equal(await watchSquares.count(), 64);
  assert.deepEqual(new Set(await watchSquares.evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-disabled")))),
    new Set(["true"]));
  assert.equal(await spectator.locator("#replay-help").count(), 1);
  for (const name of ["Offer draw", "Resign", "Send"]) assert.equal(await button(spectator, name).count(), 0);
  assert.equal(await chatLog(spectator).count(), 0);
  await shows(spectator, "e5", "Black pawn");
  await move(white, black, "g1", "f3", "Black");
  await move(black, white, "b8", "c6", "White");
  await shows(spectator, "c6", "Black knight");

  // 3. Chat both ways; the masked word never reaches either log.
  await sendChat(white, "Good luck, have fun");
  await chatLog(black).getByText("Good luck, have fun").waitFor();
  await sendChat(black, `Thanks ${masked} indeed`);
  for (const page of [white, black]) {
    const log = chatLog(page);
    await log.getByText(/Thanks .* indeed/).waitFor();
    const content = (await log.textContent()) ?? "";
    assert(!content.toLowerCase().includes(masked.toLowerCase()), "Masked word reached the chat log");
  }
  assert.equal(await spectator.getByText("Good luck, have fun").count(), 0);

  // 4. Draw offer declined, re-enabled after both move, then White resigns.
  await button(white, "Offer draw").click();
  await text(white, "Draw offer sent").waitFor();
  await text(black, `${names.white} offers a draw`).waitFor();
  await button(black, "Decline draw").click();
  await text(white, "Draw declined").waitFor();
  const offer = button(white, "Offer draw");
  await until(() => offer.isDisabled(), "Offer draw stayed enabled after a decline");
  await move(white, black, "d2", "d4", "Black");
  assert(await offer.isDisabled(), "Offer draw re-enabled before both players moved");
  await move(black, white, "e5", "d4", "White");
  await until(() => offer.isEnabled(), "Offer draw stayed disabled after both players moved");
  await button(white, "Resign").click();
  await focused(button(white, "Keep playing"), "Keep playing is not focused");
  await button(white, "Confirm resignation").click();
  for (const page of [white, black, spectator]) await text(page, "Black wins by resignation").waitFor();

  // 5. Rematch with colours swapped; the spectator sees the game end.
  await button(black, "Offer rematch").click();
  await button(white, "Accept rematch").click();
  const firstPath = new URL(firstGame).pathname;
  const rematched = url => url.pathname !== firstPath && gamePath.test(url.pathname);
  await Promise.all([white.waitForURL(rematched), black.waitForURL(rematched)]);
  assert.equal(white.url(), black.url());
  const rematch = white.url();
  await Promise.all([connected(white), connected(black)]);
  await text(black, "You · White").waitFor();
  await text(white, "You · Black").waitFor();
  assert.equal(await black.getByRole("group", { name: "Chessboard" }).locator("[data-square]").first()
    .getAttribute("data-square"), "a8");
  await text(spectator, "Game over").waitFor();
  // Play the first moves so the 30-second first-move abort cannot end the room during the presence checks.
  await move(black, white, "e2", "e4", "Black");
  await move(white, black, "e7", "e5", "White");

  // 6. Presence: a second tab closing keeps Black online; closing the last tab shows Black offline.
  const online = text(white, `${names.black} is online`);
  await online.waitFor();
  const secondTab = await contexts[1].newPage();
  await secondTab.goto(rematch);
  await connected(secondTab);
  await secondTab.close();
  for (let i = 0; i < 25; i++) {
    assert(await online.isVisible(), "Black shown offline while another tab is still open");
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  await black.close();
  await text(white, `${names.black} is offline`).waitFor({ timeout: 35000 });

  // 7. Keyboard-only chat, draw and resign in a fresh game; layouts and page errors.
  const keyboardBlack = await contexts[1].newPage();
  const thirdGame = await createRoom(white, names.black);
  await keyboardBlack.goto(thirdGame);
  await connected(keyboardBlack);
  await move(white, keyboardBlack, "e2", "e4", "Black");
  await move(keyboardBlack, white, "e7", "e5", "White");

  const draft = "Typed with keys";
  await tabTo(white, white.getByLabel("Message", { exact: true }));
  await white.keyboard.type(draft);
  await text(white, `${200 - [...draft].length} characters left`).waitFor();
  await tabTo(white, button(white, "Send"));
  await white.keyboard.press("Enter");
  await chatLog(keyboardBlack).getByText(draft).waitFor();
  assert.equal(await white.getByLabel("Message", { exact: true }).inputValue(), "");
  await tabTo(keyboardBlack, chatLog(keyboardBlack));
  await tabTo(keyboardBlack, keyboardBlack.getByLabel("Message", { exact: true }));
  await keyboardBlack.keyboard.type("Reply by keyboard");
  await tabTo(keyboardBlack, button(keyboardBlack, "Send"));
  await keyboardBlack.keyboard.press("Enter");
  await chatLog(white).getByText("Reply by keyboard").waitFor();

  await tabTo(white, button(white, "Offer draw"));
  await white.keyboard.press("Enter");
  await text(keyboardBlack, `${names.white} offers a draw`).waitFor();
  await tabTo(keyboardBlack, button(keyboardBlack, "Decline draw"));
  await keyboardBlack.keyboard.press("Enter");
  await text(white, "Draw declined").waitFor();
  await layout(white, "white-active");
  await layout(keyboardBlack, "black-active");

  await tabTo(white, button(white, "Resign"));
  await white.keyboard.press("Enter");
  await focused(button(white, "Keep playing"), "Keep playing is not focused");
  await white.keyboard.press("Escape");
  await button(white, "Confirm resignation").waitFor({ state: "hidden" });
  await tabTo(white, button(white, "Resign"));
  await white.keyboard.press("Enter");
  await focused(button(white, "Keep playing"), "Keep playing is not focused");
  await tabTo(white, button(white, "Confirm resignation"));
  await white.keyboard.press("Enter");
  for (const page of [white, keyboardBlack]) await text(page, "Black wins by resignation").waitFor();

  await layout(white, "white-ended");
  await layout(keyboardBlack, "black-ended");
  await layout(spectator, "watch-ended");
  assert.deepEqual(errors, []);
  console.log("Social smoke passed: watch link, spectator, chat masking, draw decline, resignation, rematch, "
    + "two-tab presence, keyboard chat/draw/resign, layouts at three sizes in light and dark.");
} finally {
  await browser.close();
}
