import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

// Development only. This creates one disposable account and saves one game.
const target = new URL(process.env.GAME_URL ?? "http://localhost:5173");
assert(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && /^https?:$/.test(target.protocol),
  "Use a loopback development server for the contrast test.");
const base = target.origin;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const page = await browser.newPage({ reducedMotion: "reduce" });
// Optional: check a theme other than Classic, e.g. APPEARANCE='{"theme":"nitro","pieces":"classic","effects":false}'.
if (process.env.APPEARANCE) await page.addInitScript(value => localStorage.setItem("chess-room-appearance", value), process.env.APPEARANCE);
const screenshots = process.env.HISTORY_SCREENSHOTS;
const button = name => page.getByRole("button", { name, exact: true });
const failures = new Map();
const minima = { light: {}, dark: {} };

// Let Chromium composite backgrounds (including the translucent last-move
// overlay). Hide ink only for sampling, so glyph antialiasing can't skew it.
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
  for (const el of document.querySelectorAll("main *")) {
    const square = el.closest("[data-square]");
    if (el.closest(":disabled") || (square && el.matches("svg"))) continue;
    const text = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    if (!text && el !== square && !el.matches("input, select, textarea, svg")) continue;
    const rect = el.getBoundingClientRect();
    // Ignore collapsed details and visually hidden table labels.
    if (!el.checkVisibility({ visibilityProperty: true }) || rect.width < 2 || rect.height < 2) continue;
    const s = getComputedStyle(el);
    const x = rect.left + scrollX;
    const y = rect.top + scrollY + rect.height / 2;
    const center = x + rect.width / 2;
    let opacity = 1;
    for (let node = el; node; node = node.parentElement) opacity *= getComputedStyle(node).opacity;
    function check(kind, color, minimum, at = center) {
      if (at < 0 || at >= canvas.width || y < 0 || y >= canvas.height) throw Error("Outside screenshot: " + kind);
      const bg = pixels.getImageData(at, y, 1, 1);
      ink.putImageData(bg, 0, 0);
      ink.globalAlpha = opacity;
      ink.fillStyle = color;
      ink.fillRect(0, 0, 1, 1);
      const a = luminance(bg.data);
      const b = luminance(ink.getImageData(0, 0, 1, 1).data);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const label = square?.dataset.square ?? el.getAttribute("aria-label") ?? el.localName;
      checks.push({ kind, label, ratio, minimum });
    }
    function border(kind, color, edge = x) {
      check(kind, color, 3, edge - 1); // outside
      check(kind, color, 3, edge + 4); // control fill
    }

    const large = parseFloat(s.fontSize) >= (Number(s.fontWeight) >= 700 ? 56 / 3 : 24);
    if (el === square) {
      const piece = el.querySelector("svg g");
      if (piece) {
        // Each piece uses a dark silhouette or dark contour on both board colors.
        const style = getComputedStyle(piece);
        const dark = el.getAttribute("aria-label").includes("White") ? style.stroke : style.fill;
        check("piece", dark, 3);
      }
      if (el.matches(":focus-visible, .last")) {
        if (!parseFloat(s.outlineWidth)) throw Error("Missing square indicator");
        check(el.matches(":focus-visible") ? "board focus" : "last move", s.outlineColor, 3);
      }
      continue;
    }
    if (square) check("coordinate", s.color, 4.5);
    else if (el.matches("svg")) check("icon", s.color, 3);
    else if (el.matches("input[type=file]")) {
      const file = getComputedStyle(el, "::file-selector-button");
      const edge = x + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft) + parseFloat(file.marginLeft);
      check("file text", file.color, 4.5, edge + parseFloat(file.borderLeftWidth) + 3);
      check("filename", s.color, 4.5, x + rect.width - parseFloat(s.borderRightWidth) - 2);
      border("file border", file.borderLeftColor, edge);
    } else check(large ? "heading" : "text", s.color, large ? 3 : 4.5);
    if (el.matches("select, textarea")) border("field border", s.borderLeftColor);
    if (el.matches('[aria-current="step"]')) border("selection", s.borderLeftColor);
    else if (el.matches("button, a") && !el.closest("li") && parseFloat(s.borderLeftWidth)) {
      border("button border", s.borderLeftColor);
    }
    if (el.matches(":is(a, button, input, textarea, select):focus-visible")) {
      if (s.outlineStyle === "none" || !parseFloat(s.outlineWidth)) throw Error("Missing keyboard outline on " + el.localName);
      const extent = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth);
      const scroller = el.closest("ol, .history-table-wrap");
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        if (rect.top - extent < box.top || rect.bottom + extent > box.bottom ||
            rect.left - extent < box.left || rect.right + extent > box.right) {
          throw Error("Clipped keyboard focus on " + el.getAttribute("aria-label"));
        }
      }
      check("focus", s.outlineColor, 3, extent < 0 ? center : x - extent - 1);
    }
  }
  return checks;
}

async function audit(state, hover, highlighted = []) {
  for (const [width, height] of [[320, 720], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      // A fixed offscreen skip link can otherwise land inside a full-page capture.
      await page.evaluate(() => window.scrollTo(0, 0));
      if (hover) await hover.hover(state === "file-focus" ? { position: { x: 30, y: 30 } } : {});
      else await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      if (scrollWidth > width) failures.set(state, `${state}: ${scrollWidth}px wide at ${width}px`);
      if (screenshots) await page.screenshot({ fullPage: true, path: `${screenshots}/${state}-${width}-${colorScheme}.png` });
      const png = await page.screenshot({
        fullPage: true, animations: "disabled",
        style: `main *, main ::file-selector-button { -webkit-text-fill-color: transparent !important }
                main svg { visibility: hidden !important }`,
      });
      const checks = await page.evaluate(measure, png.toString("base64"));
      assert(checks.length, `No visible content in ${state}`);
      if (highlighted.length) {
        const labels = checks.filter(c => c.kind === "coordinate").map(c => c.label);
        assert.equal(labels.length, 16, "Expected eight ranks and eight files");
        for (const square of highlighted) assert(labels.includes(square), `No coordinate on ${square}`);
        assert(checks.some(c => c.kind === "selection"), "No selected move");
        assert.equal(checks.filter(c => c.kind === "last move").length, 2, "Expected two last-move outlines");
      }
      const stats = minima[colorScheme];
      for (const { kind, label, ratio, minimum } of checks) {
        const group = kind === "coordinate" && highlighted.includes(label) ? "highlighted coordinate" : kind;
        if (ratio >= (stats[group] ?? Infinity)) continue;
        stats[group] = ratio;
        if (!(ratio >= minimum)) failures.set(`${colorScheme} ${group}`,
          `${colorScheme} ${state} ${width} ${group} ${label}: ${ratio.toFixed(3)} < ${minimum}`);
      }
    }
  }
}

try {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  const csrf = await page.request.get(`${base}/api/v1/auth/csrf`, { maxRedirects: 0 })
    .catch(() => { throw Error("Could not reach the local authentication service."); });
  assert.equal(csrf.status(), 200, "CSRF setup failed");
  const username = "contrast_" + randomBytes(6).toString("hex");
  const account = await page.request.post(`${base}/api/v1/auth/register`, {
    maxRedirects: 0, headers: { Origin: base, "X-CSRF-Token": (await csrf.json()).csrf_token },
    data: { username, email: `${username}@example.com`, password: randomBytes(18).toString("base64url") + "aA1!" },
  }).catch(() => { throw Error("Could not register a local test account."); });
  assert.equal(account.status(), 201, "Disposable registration failed");

  // Hold one real request open to measure the otherwise fleeting loading state.
  const pending = Promise.withResolvers();
  await page.route(/\/api\/v1\/history\?/, route => pending.resolve(route), { times: 1 });
  await page.goto(`${base}/history`);
  await page.getByRole("status").filter({ hasText: /Loading your games/ }).waitFor();
  await audit("loading");
  await (await pending.promise).continue();
  await page.getByRole("heading", { name: "No games here yet" }).waitFor();
  const open = page.getByRole("link", { name: "Import PGN", exact: true });
  await open.focus();
  await page.keyboard.press("Tab");
  await audit("empty", open);
  await open.click();

  const paste = page.getByLabel("Or paste PGN");
  await paste.focus();
  await page.keyboard.press("Shift+Tab");
  await audit("file-focus", page.getByLabel("Choose a PGN file"));
  await page.keyboard.press("Tab");
  await paste.fill("1. e4 e5 2. " + "W".repeat(32) + " *");
  await audit("paste-focus");
  const submit = button("Import and replay");
  await submit.click();
  await page.getByRole("alert").filter({ hasText: "ply 3" }).waitFor();
  await audit("invalid", paste);

  // Single pawn moves highlight both rank colors. The rooks do the same for files.
  await paste.fill('[' + "W".repeat(64) + ' "long tag"] [White "Ada"] [Black "Grace"]\n1. a3 h6 2. Nc3 Nf6 3. Rb1 Rg8 *');
  await submit.click();
  await page.getByRole("heading", { name: "Ada vs Grace" }).waitFor();
  await page.getByText("Game details", { exact: true }).click();
  await page.keyboard.press("Tab");
  await page.locator('[data-square="a1"]').focus();
  await audit("details");
  await page.getByText("Game details", { exact: true }).click();
  await button("Next move").focus();
  await page.keyboard.press("Tab");
  await audit("start");
  await button("Next move").click();
  await audit("ranks", button("Next move"), ["a2", "a3"]);
  await button("Go to move 3. Rb1").click();
  await page.keyboard.press("Tab");
  await button("Go to move 3... Rg8").focus();
  await audit("files", null, ["a1", "b1"]);
  await button("Flip board").click();
  await button("Go to move 1... h6").click();
  await audit("flipped-ranks", null, ["h7", "h6"]);
  await button("Last position").click();
  await audit("flipped-files", null, ["h8", "g8"]);

  await page.getByRole("link", { name: "Back to your games" }).click();
  const replay = page.getByRole("link", { name: "Replay Ada versus Grace" });
  await replay.waitFor();
  await page.keyboard.press("Tab");
  await replay.focus();
  await audit("populated", replay);
  await page.goto(`${base}/history?page=2`);
  await page.getByRole("heading", { name: "No games on this page" }).waitFor();
  await audit("pager", button("Previous page"));
  for (const values of Object.values(minima)) {
    for (const kind of ["piece", "last move", "board focus", "focus", "selection"]) {
      assert(Number.isFinite(values[kind]), "Missing contrast sample for " + kind);
    }
    for (const key in values) values[key] = values[key].toFixed(3);
  }
  console.table(minima);
  assert.equal(failures.size, 0, [...failures.values()].join("\n"));
  console.log("History, import and replay contrast passed on desktop and phone in both themes.");
} finally {
  await browser.close();
}
