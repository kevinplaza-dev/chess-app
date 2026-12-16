import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

// Creates a disposable local account and two untimed games.
const target = new URL(process.env.GAME_URL ?? "http://localhost:5173");
assert(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && /^https?:$/.test(target.protocol),
  "Use a loopback development server for the computer smoke.");
const base = target.origin;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const page = await browser.newPage({ reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const board = page.getByRole("group", { name: "Chessboard" });
const moves = page.getByRole("list", { name: "Move history" }).getByRole("listitem");

async function register() {
  const request = page.context().request;
  const csrf = await request.get(`${base}/api/v1/auth/csrf`, { maxRedirects: 0 });
  assert.equal(csrf.status(), 200);
  const username = `cpu_${randomBytes(8).toString("hex")}`;
  const response = await request.post(`${base}/api/v1/auth/register`, {
    maxRedirects: 0,
    headers: { Origin: base, "X-CSRF-Token": (await csrf.json()).csrf_token },
    data: { username, email: `${username}@example.com`, password: randomBytes(24).toString("base64url") },
  });
  assert.equal(response.status(), 201, "Local registration failed");
}

async function tabTo(target) {
  await target.waitFor();
  for (let i = 0; i < 24; i++) {
    if (await target.evaluate(el => el.matches(":focus-visible"))) return;
    await page.keyboard.press("Tab");
  }
  assert.fail(`Unreachable by keyboard: ${target}`);
}

async function layout(stage, scheme) {
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  const { width, height } = page.viewportSize();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    `${stage} overflows at ${width}×${height} in ${scheme}`);
  if (stage === "game") {
    const bounds = await board.boundingBox();
    assert(bounds && bounds.width >= 240 && Math.abs(bounds.width - bounds.height) < 2,
      `Unusable board at ${width}×${height}`);
  }
  if (process.env.COMPUTER_SCREENSHOTS) {
    await mkdir(process.env.COMPUTER_SCREENSHOTS, { recursive: true });
    await page.screenshot({
      path: `${process.env.COMPUTER_SCREENSHOTS}/${stage}-${scheme}-${width}x${height}.png`, fullPage: true,
    });
  }
}

async function start(white, scheme) {
  await page.goto(`${base}/play`);
  await page.getByRole("button", { name: "Find opponent" }).waitFor();
  await tabTo(page.getByRole("link", { name: /play computer/i }));
  await page.keyboard.press("Enter");
  await page.waitForURL(`${base}/games`);
  const difficulty = page.getByRole("combobox", { name: "Difficulty" });
  const color = page.getByRole("combobox", { name: "Play as" });
  // macOS Chromium ignores Home/End on a closed native <select>, so set values directly after the focus check.
  await tabTo(difficulty);
  await difficulty.selectOption(white ? "1" : "3");
  assert.equal(await difficulty.inputValue(), white ? "1" : "3");
  assert(await difficulty.evaluate(el => el === document.activeElement), "Difficulty lost focus");
  await tabTo(color);
  await color.selectOption(white ? "w" : "b");
  assert.equal(await color.inputValue(), white ? "w" : "b");
  assert(await color.evaluate(el => el === document.activeElement), "Play as lost focus");
  await tabTo(page.getByRole("button", { name: "Play computer", exact: true }));
  await layout("setup", scheme);
  const created = page.waitForResponse(`${base}/api/v1/games/computer`);
  await page.keyboard.press("Enter");
  const response = await created;
  assert.equal(response.status(), 201);
  assert.deepEqual(response.request().postDataJSON(), { level: white ? 1 : 3, color: white ? "w" : "b" });
  await page.waitForURL(`${base}/games/${(await response.json()).id}`);
}

async function humanTurn(white, plies) {
  const side = white ? "White" : "Black";
  await page.getByText("Connected", { exact: true }).waitFor();
  if (plies) await moves.nth(plies - 1).waitFor();
  await page.getByRole("heading", { name: `${side} to move` }).waitFor();
  await page.getByText(`You · ${side}`, { exact: true }).waitFor();
  await page.getByText("Computer", { exact: true }).waitFor();
  await page.getByText(white ? "Easy" : "Hard", { exact: true }).waitFor();
  await page.getByText(/Unrated.*(no clock|untimed)/i).waitFor();
  assert.equal(await page.getByRole("timer").count(), 0);
  assert.equal(await moves.count(), plies);
  assert.equal(await board.locator("[data-square]").first().getAttribute("data-square"), white ? "a8" : "h1");
  assert.equal(await board.locator('[aria-disabled="true"]').count(), 0);
}

async function pawnMove(white) {
  // The board has one tab stop. Follow its actual rank, including on the flipped board.
  await tabTo(board.locator('[tabindex="0"]'));
  const focused = board.locator(":focus");
  const square = await focused.getAttribute("data-square");
  const fileSteps = "e".charCodeAt(0) - square.charCodeAt(0);
  const rankSteps = (white ? 2 : 7) - Number(square[1]);
  for (let i = 0; i < Math.abs(fileSteps); i++) {
    await page.keyboard.press((fileSteps > 0) === white ? "ArrowRight" : "ArrowLeft");
  }
  for (let i = 0; i < Math.abs(rankSteps); i++) {
    await page.keyboard.press((rankSteps > 0) === white ? "ArrowUp" : "ArrowDown");
  }
  assert.equal(await focused.getAttribute("data-square"), white ? "e2" : "e7");
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused.getAttribute("aria-label"), `${white ? "e4" : "e5"}, empty, legal destination`);
  await page.keyboard.press("Enter");
}

async function snapshot() {
  const squares = await board.locator("[data-square]").evaluateAll(nodes => nodes.map(n => n.ariaLabel));
  assert.equal(squares.length, 64);
  return { squares, moves: await moves.allTextContents() };
}

try {
  await register();
  for (const white of [true, false]) {
    const scheme = white ? "light" : "dark";
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize(white ? { width: 1440, height: 900 } : { width: 320, height: 568 });
    await start(white, scheme);
    await humanTurn(white, white ? 0 : 1);
    await pawnMove(white);
    await humanTurn(white, white ? 2 : 3);
    const played = await snapshot();
    assert.equal(played.moves[white ? 0 : 1], white ? "White: e4" : "Black: e5");
    assert.match(played.moves.at(-1), white ? /^Black: \S+/ : /^White: \S+/);
    await page.reload();
    await humanTurn(white, played.moves.length);
    assert.deepEqual(await snapshot(), played);
    for (const [width, height] of [[1440, 900], [390, 844], [320, 568], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await layout("game", scheme);
    }
  }
  assert.deepEqual(errors, []);
  console.log("Computer smoke passed for both colors, keyboard setup and moves, untimed replies, reload and responsive layouts.");
} finally {
  await browser.close();
}
