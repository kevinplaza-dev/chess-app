import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { crc32, deflateSync } from "node:zlib";
import { chromium } from "playwright";

// Development only. WCAG contrast and overflow audit for /leaderboard and /players/:username
// (text 4.5:1, large text 3:1, non-text 3:1, keyboard focus outline 3:1), at 320px and 1440px,
// light and dark, in every theme (Classic, Gilded, Nitro). Measuring follows history-contrast.mjs.
//
// Seeds two disposable accounts and one rated blitz game through matchmaking (like profile-smoke.mjs),
// and uploads a generated PNG avatar for the second player. Register is limited to 10/hour per IP,
// so run it on a fresh dev stack (gate.sh resets with down -v).
//
// Optional:
//   APPEARANCE='{"theme":"nitro","pieces":"classic","effects":true}'  check one theme only
//   PROFILE_CONTRAST_SCREENSHOTS=dir   also save the owner's review screenshots (2x PNGs) there
const target = new URL(process.env.GAME_URL ?? "http://localhost:5173");
assert(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && /^https?:$/.test(target.protocol),
  "Use a loopback development server for the contrast test.");
const base = target.origin;
const storageKey = "chess-room-appearance";
// Light/dark is the browser's prefers-color-scheme; the theme lives in localStorage. Nitro is dark in both.
const themes = process.env.APPEARANCE ? [process.env.APPEARANCE]
  : ["classic", "gilded", "nitro"].map(theme => JSON.stringify({ theme, pieces: "classic", effects: true }));
const screenshots = process.env.PROFILE_CONTRAST_SCREENSHOTS;
const gamePath = /^\/games\/[0-9a-f-]{36}$/;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const errors = [];
// deviceScaleFactor 2 for the owner's screenshots; contrast captures use scale "css" (1 image px = 1 CSS px).
const contexts = await Promise.all([0, 1].map(() => browser.newContext({ reducedMotion: "reduce", deviceScaleFactor: 2 })));
const [first, second] = await Promise.all(contexts.map(context => context.newPage()));
for (const [i, page] of [first, second].entries()) page.on("pageerror", error => errors.push(`player ${i + 1}: ${error.message}`));
const tokens = {};
const failures = new Map();
const minima = {};
let themeName = "classic";

// ---------------------------------------------------------------- helpers copied from profile-smoke.mjs
async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.fail(message);
}

async function register(context, prefix) {
  const csrf = await context.request.get(`${base}/api/v1/auth/csrf`, { maxRedirects: 0 })
    .catch(() => { throw Error("Could not reach the local authentication service."); });
  assert.equal(csrf.status(), 200);
  const username = `${prefix}_${randomBytes(8).toString("hex")}`;
  const response = await context.request.post(`${base}/api/v1/auth/register`, {
    maxRedirects: 0,
    headers: { Origin: base, "X-CSRF-Token": (await csrf.json()).csrf_token },
    data: { username, email: `${username}@example.com`, password: randomBytes(24).toString("base64url") },
  });
  assert.equal(response.status(), 201, "Local registration failed (rate limit? reset the stack with down -v)");
  tokens[username] = (await response.json()).access_token;
  return username;
}

/** A colourful 256×256 RGB PNG (diagonal rainbow with a light disc) built in memory. */
function png(size = 256) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit depth, truecolour.
  const rows = [];
  for (let y = 0; y < size; y++) {
    rows.push(0); // Filter "none".
    for (let x = 0; x < size; x++) {
      const hue = ((x + y) / (2 * size)) * 6;
      const channel = offset => Math.round(255 * Math.min(1, Math.max(0, Math.abs(((hue + offset) % 6) - 3) - 1)));
      const disc = Math.hypot(x - size * 0.62, y - size * 0.38) < size * 0.2;
      const [r, g, b] = [channel(0), channel(4), channel(2)];
      rows.push(...(disc ? [255, 246, 214] : [r, g, b]));
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0)),
  ]);
}
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');

const button = (page, name) => page.getByRole("button", { name, exact: true });
const connected = page => page.getByText("Connected", { exact: true }).first().waitFor();
const square = (page, name) => page.getByRole("group", { name: "Chessboard" }).locator(`[data-square="${name}"]`);
const heading = (page, name) => page.getByRole("heading", { level: 1, name, exact: true });

async function move(page, other, from, to, side) {
  await square(page, from).click();
  await square(page, to).click();
  await other.getByRole("heading", { name: `${side} to move` }).waitFor();
  await page.getByRole("heading", { name: `${side} to move` }).waitFor();
}

async function search(page) {
  await page.goto(`${base}/play`);
  await page.getByLabel("Time control").selectOption("3+2");
  await button(page, "Find opponent").click();
}

async function colour(page) {
  const label = await page.getByText(/^You · (White|Black)$/).first().textContent();
  return label?.endsWith("Black") ? "black" : "white";
}

// Tabs towards the target in document order until it has keyboard focus.
async function tabTo(page, locator) {
  await locator.waitFor();
  const backwards = await locator.evaluate(el =>
    Boolean(document.activeElement && document.activeElement !== document.body
      && (el.compareDocumentPosition(document.activeElement) & Node.DOCUMENT_POSITION_FOLLOWING)));
  for (let i = 0; i < 80; i++) {
    if (await locator.evaluate(el => el === document.activeElement && el.matches(":focus-visible"))) return;
    await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
  }
  assert.fail(`Unreachable by keyboard: ${locator}`);
}

/** Keyboard focus (with :focus-visible): one Tab marks the keyboard as last input, then jump straight there. */
async function keyFocus(page, locator) {
  await locator.waitFor();
  await page.keyboard.press("Tab");
  await locator.focus();
  if (!(await locator.evaluate(el => el.matches(":focus-visible")))) await tabTo(page, locator);
}

// ---------------------------------------------------------------- measuring (from history-contrast.mjs)
// Runs in the page. Chromium composites the backgrounds; ink is hidden for the capture, so each
// sample is the real background under the element, and the element's colour is composited on it.
async function measure(png) {
  const image = new Image();
  image.src = "data:image/png;base64," + png;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const pixels = canvas.getContext("2d", { willReadFrequently: true });
  pixels.drawImage(image, 0, 0);
  const ink = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  function luminance([r, g, b]) {
    const linear = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    return 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
  }

  const checks = [];
  for (const el of document.querySelectorAll(".site-header *, main *")) {
    // Inactive controls are exempt from WCAG contrast (disabled buttons, aria-disabled Previous/Next).
    if (el.closest(':disabled, [aria-disabled="true"]')) continue;
    const chart = el.matches(".rating-chart svg");
    const text = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    if (!text && !chart && !el.matches("input, select, textarea, svg")) continue;
    const rect = el.getBoundingClientRect();
    // Ignore collapsed details and visually hidden labels.
    if (!el.checkVisibility({ visibilityProperty: true }) || rect.width < 2 || rect.height < 2) continue;
    const s = getComputedStyle(el);
    const x = rect.left + scrollX;
    const y = rect.top + scrollY + rect.height / 2;
    const center = x + rect.width / 2;
    let opacity = 1;
    for (let node = el; node; node = node.parentElement) opacity *= getComputedStyle(node).opacity;
    function check(kind, color, minimum, at = center, atY = y) {
      if (at < 0 || at >= canvas.width || atY < 0 || atY >= canvas.height) throw Error("Outside screenshot: " + kind);
      const bg = pixels.getImageData(at, atY, 1, 1);
      ink.putImageData(bg, 0, 0);
      ink.globalAlpha = opacity;
      ink.fillStyle = color;
      ink.fillRect(0, 0, 1, 1);
      const a = luminance(bg.data);
      const b = luminance(ink.getImageData(0, 0, 1, 1).data);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const label = el.getAttribute("aria-label") ?? (el.textContent.trim().slice(0, 24) || el.localName);
      checks.push({ kind, label, ratio, minimum });
    }
    function border(kind, color, edge = x) {
      check(kind, color, 3, edge - 1); // outside
      check(kind, color, 3, edge + 4); // control fill
    }

    const large = parseFloat(s.fontSize) >= (Number(s.fontWeight) >= 700 ? 56 / 3 : 24);
    if (chart) {
      // The rating line against the chart's own fill (the line itself is hidden for the capture).
      check("chart line", getComputedStyle(el.querySelector(".rating-chart-line")).stroke, 3);
      continue;
    }
    if (el.matches("svg")) check("icon", s.color, 3);
    else if (el.matches("input[type=file]")) {
      const file = getComputedStyle(el, "::file-selector-button");
      const edge = x + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft) + parseFloat(file.marginLeft);
      check("file text", file.color, 4.5, edge + parseFloat(file.borderLeftWidth) + 3);
      check("filename", s.color, 4.5, x + rect.width - parseFloat(s.borderRightWidth) - 2);
      border("file border", file.borderLeftColor, edge);
    } else if (el.matches(".avatar")) check("avatar letter", s.color, 4.5);
    else check(large ? "heading" : "text", s.color, large ? 3 : 4.5);

    if (el.matches('[aria-pressed="true"]')) {
      check("pressed fill", s.backgroundColor, 3, x - 1); // selected speed: filled, against the page
    } else if (el.matches("button, a") && !el.closest("li, .site-header") && parseFloat(s.borderLeftWidth)) {
      // Header quiet buttons keep DESIGN's quiet divider border; their text names them (WCAG 1.4.11).
      border("button border", s.borderLeftColor);
    }
    if (el.matches('.leaderboard-tab[aria-current="page"]')) {
      // Current speed tab: the accent underline against the page just below it.
      check("tab underline", s.borderBottomColor, 3, center, rect.bottom + scrollY + 2);
    }
    if (el.matches(".leaderboard-me td:first-child")) {
      // Collapsed table borders straddle the cell edge, so sample clear of the 3px marker on both sides.
      check("row marker", s.borderLeftColor, 3, x - 4);
      check("row marker", s.borderLeftColor, 3, x + 6);
    }
    if (el.matches(":is(a, button, input, textarea, select, summary):focus-visible")) {
      if (s.outlineStyle === "none" || !parseFloat(s.outlineWidth)) throw Error("Missing keyboard outline on " + el.localName);
      const extent = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth);
      const scroller = el.closest(".leaderboard-table-wrap");
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        if (rect.top - extent < box.top || rect.bottom + extent > box.bottom ||
            rect.left - extent < box.left || rect.right + extent > box.right) {
          throw Error("Clipped keyboard focus on " + el.textContent);
        }
      }
      check("focus", s.outlineColor, 3, extent < 0 ? center : x - extent - 1);
    }
  }
  return checks;
}

async function audit(page, state) {
  const stats = minima[themeName];
  await page.mouse.move(0, 0);
  for (const [width, height] of [[320, 720], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      // A fixed offscreen skip link can otherwise land inside a full-page capture.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      if (scrollWidth > width) failures.set(`${themeName} ${state} overflow`, `${themeName} ${state}: ${scrollWidth}px wide at ${width}px`);
      const capture = await page.screenshot({
        fullPage: true, animations: "disabled", scale: "css",
        style: `main *, .site-header *, main ::file-selector-button { -webkit-text-fill-color: transparent !important }
                main svg *, .site-header svg * { visibility: hidden !important }`,
      });
      const checks = await page.evaluate(measure, capture.toString("base64"));
      assert(checks.length, `No visible content in ${state}`);
      stats[colorScheme] ??= {};
      for (const { kind, label, ratio, minimum } of checks) {
        if (ratio >= (stats[colorScheme][kind] ?? Infinity)) continue;
        stats[colorScheme][kind] = ratio;
        if (!(ratio >= minimum)) failures.set(`${themeName} ${colorScheme} ${kind}`,
          `${themeName} ${colorScheme} ${state} ${width}px ${kind} "${label}": ${ratio.toFixed(3)} < ${minimum}`);
      }
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
}

/** Review screenshot for the owner (2x PNG), without keyboard focus or hover. */
async function shoot(page, name, scheme, width = 1440, height = 900) {
  if (!screenshots) return;
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.mouse.move(0, 0);
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate(() => Promise.all([document.fonts.ready,
    ...[...document.images].map(img => img.complete ? null : img.decode().catch(() => null))]));
  await page.screenshot({ path: `${screenshots}/${name}.png`, fullPage: true, animations: "disabled", type: "png" });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
}

// ---------------------------------------------------------------- leaderboard rows
// Only two real players can be seeded (register is rate limited), so the first player's view
// appends sample rows to the real API response: a full page of 25, a tie, the longest possible
// username, settled (non-provisional) ratings, and three pages for Previous/Next.
function sampleRow(rank, i) {
  const username = i === 0 ? "sample_long_username_123" : `sample_player_${String(rank).padStart(2, "0")}`;
  const games = 8 + (rank % 23);
  const wins = Math.floor(games / 2);
  return { rank, username, avatar_key: null, rating: 1180 - rank * 7, games, wins,
    losses: games - wins - 1, draws: 1, provisional: false };
}
async function sampleLeaderboard(page) {
  await page.route(/\/api\/v1\/leaderboard\?/, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const real = body.page === 1 ? body.items : [];
    const start = body.page === 1 ? real.length + 1 : (body.page - 1) * 25 + 1;
    const rows = Array.from({ length: 25 - real.length }, (_, i) => sampleRow(start + i, i));
    if (rows.length > 4) rows[4].rank = rows[3].rank; // a tie
    await route.fulfill({ response, json: { ...body, items: [...real, ...rows], total: 60, has_more: body.page < 3 } });
  });
}

// ---------------------------------------------------------------- run
try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  // 1. Two accounts are paired by matchmaking; both move, then White resigns: a rated blitz game.
  const firstName = await register(contexts[0], "pa");
  const secondName = await register(contexts[1], "pb");
  await search(first);
  await first.getByRole("heading", { name: "Searching for an opponent" }).waitFor();
  await search(second);
  await Promise.all([first, second].map(page => page.waitForURL(url => gamePath.test(url.pathname), { timeout: 20000 })));
  await Promise.all([connected(first), connected(second)]);
  await until(async () => (await colour(first)) !== (await colour(second)), "Players never saw opposite colours");
  const [white, black] = (await colour(first)) === "white" ? [first, second] : [second, first];
  await move(white, black, "e2", "e4", "Black");
  await move(black, white, "e7", "e5", "White");
  await button(white, "Resign").click();
  await button(white, "Confirm resignation").click();
  for (const page of [white, black]) await page.getByText("Black wins by resignation").first().waitFor();

  // 2. A real uploaded avatar for the second player (shown on the leaderboard and in recent games).
  const upload = await contexts[1].request.post(`${base}/api/v1/users/me/avatar`, {
    headers: { Origin: base, Authorization: `Bearer ${tokens[secondName]}` },
    multipart: { file: { name: "avatar.png", mimeType: "image/png", buffer: png() } },
  });
  assert.equal(upload.status(), 200, `Avatar upload returned ${upload.status()}`);
  await sampleLeaderboard(first);

  for (const appearance of themes) {
    themeName = JSON.parse(appearance).theme;
    minima[themeName] = {};
    await first.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, appearance]);

    // Leaderboard: tabs, the "You" row, provisional marks, pagination.
    await first.goto(`${base}/leaderboard?speed=blitz&page=1`);
    await heading(first, "Leaderboard").waitFor();
    assert.equal(await first.locator("html").getAttribute("data-theme"), themeName);
    const rows = first.locator("tbody tr");
    await rows.filter({ hasText: secondName }).locator("img").waitFor();
    assert.equal(await rows.count(), 25);
    assert.match(await rows.filter({ hasText: firstName }).textContent(), /You.*\d+\? provisional/);
    if (themeName === "classic") await shoot(first, "leaderboard-classic-light", "light");
    if (themeName === "nitro") await shoot(first, "leaderboard-nitro-dark", "dark");
    const tabs = first.getByRole("navigation", { name: "Speed" });
    await keyFocus(first, tabs.getByRole("link", { name: "Blitz" }));
    await audit(first, "leaderboard-tab");
    await keyFocus(first, first.locator(".leaderboard-me").getByRole("link", { name: firstName }));
    await audit(first, "leaderboard-own-row");
    const pages = first.getByRole("navigation", { name: "Leaderboard pages" });
    await keyFocus(first, pages.getByRole("link", { name: "Next" }));
    await audit(first, "leaderboard-next");
    await first.keyboard.press("Enter");
    await pages.getByText("Page 2 of 3").waitFor();
    await keyFocus(first, pages.getByRole("link", { name: "Previous" }));
    await audit(first, "leaderboard-page-2");

    // Another player's profile: ratings, chart, data table, recent games.
    await first.goto(`${base}/players/${secondName}`);
    await heading(first, secondName).waitFor();
    await first.getByText(/Blitz rating went from \d+ to \d+ over 1 game/).waitFor();
    await first.locator(".profile-header img").waitFor();
    if (themeName === "gilded") await shoot(first, "profile-gilded-light", "light");
    if (themeName === "classic") await shoot(first, "profile-phone-classic-light", "light", 390, 844);
    await keyFocus(first, first.getByRole("group", { name: "Speed" }).getByRole("button", { name: "Blitz" }));
    await audit(first, "profile-speed");
    const data = first.locator(".rating-chart-data summary");
    await keyFocus(first, data);
    await first.keyboard.press("Enter");
    await first.locator(".rating-chart-data table").waitFor();
    await audit(first, "profile-data");
    await keyFocus(first, first.getByRole("link", { name: `Replay game against ${firstName}` }));
    await audit(first, "profile-replay");

    // Own profile: the avatar editor, its error message and a chosen picture.
    await first.goto(`${base}/players/${firstName}`);
    await heading(first, firstName).waitFor();
    await first.getByRole("heading", { name: "Avatar", exact: true }).waitFor();
    await first.locator(".profile-games img").waitFor();
    if (themeName === "classic") await shoot(first, "profile-classic-dark", "dark");
    const fileInput = first.getByLabel("Choose an image");
    await fileInput.setInputFiles({ name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg });
    await first.getByRole("alert").filter({ hasText: "Use a PNG, JPEG, WebP or GIF image." }).waitFor();
    await keyFocus(first, fileInput);
    await audit(first, "avatar-error");
    await fileInput.setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: png() });
    await first.getByRole("img", { name: "Preview of your new avatar" }).waitFor();
    await keyFocus(first, button(first, "Upload"));
    await audit(first, "avatar-preview");
  }

  // Every non-text indicator and the focus ring were actually sampled.
  for (const [theme, schemes] of Object.entries(minima)) {
    for (const [scheme, values] of Object.entries(schemes)) {
      for (const kind of ["focus", "chart line", "tab underline", "pressed fill", "row marker", "avatar letter", "file text"]) {
        assert(Number.isFinite(values[kind]), `Missing contrast sample for ${kind} (${theme} ${scheme})`);
      }
    }
  }
  const table = {};
  for (const [theme, schemes] of Object.entries(minima)) {
    for (const [scheme, values] of Object.entries(schemes)) {
      table[`${theme} ${scheme}`] = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.toFixed(2)]));
    }
  }
  console.table(table);
  assert.deepEqual(errors, []);
  assert.equal(failures.size, 0, [...failures.values()].join("\n"));
  console.log(`Leaderboard and profile contrast passed (${Object.keys(minima).join(", ")}) on desktop and phone in light and dark.`);
} finally {
  await browser.close();
}
