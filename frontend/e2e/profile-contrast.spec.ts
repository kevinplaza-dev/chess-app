import type { Locator, Page } from "@playwright/test";
import { expect, register, reviewScreenshots, tabTo, test, until } from "./support/fixtures";
import { button, colour, connected, gamePath, heading, move, search } from "./support/game";
import { rainbowPng, svg } from "./support/images";

// WCAG contrast and overflow audit for /leaderboard and /players/:username (text 4.5:1, large
// text 3:1, non-text 3:1, keyboard focus outline 3:1), at 320px and 1440px, light and dark, in
// every theme (Classic, Gilded, Nitro). Measuring follows history-contrast.spec.ts.
//
// Seeds two disposable accounts and one rated blitz game through matchmaking (like
// profile.spec.ts), and uploads a generated PNG avatar for the second player.
//
// Optional:
//   APPEARANCE='{"theme":"nitro","pieces":"classic","effects":true}'  check one theme only
//   E2E_SCREENSHOTS=1   also save the owner's review screenshots (2x PNGs) under test-results/
const storageKey = "chess-room-appearance";
// Light/dark is the browser's prefers-color-scheme; the theme lives in localStorage. Nitro is dark in both.
const themes = process.env.APPEARANCE ? [process.env.APPEARANCE]
  : ["classic", "gilded", "nitro"].map(theme => JSON.stringify({ theme, pieces: "classic", effects: true }));

interface Check { kind: string; label: string; ratio: number; minimum: number }

// Runs in the page. Chromium composites the backgrounds; ink is hidden for the capture, so each
// sample is the real background under the element, and the element's colour is composited on it.
async function measure(png: string): Promise<Check[]> {
  const image = new Image();
  image.src = "data:image/png;base64," + png;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const pixels = canvas.getContext("2d", { willReadFrequently: true })!;
  pixels.drawImage(image, 0, 0);
  const ink = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
  function luminance([r, g, b]: ArrayLike<number> & Iterable<number>) {
    const linear = (x: number) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    return 0.2126 * linear(r! / 255) + 0.7152 * linear(g! / 255) + 0.0722 * linear(b! / 255);
  }

  const checks: Check[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(".site-header *, main *")) {
    // Inactive controls are exempt from WCAG contrast (disabled buttons, aria-disabled Previous/Next).
    if (el.closest(':disabled, [aria-disabled="true"]')) continue;
    const chart = el.matches(".rating-chart svg");
    const text = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
    if (!text && !chart && !el.matches("input, select, textarea, svg")) continue;
    const rect = el.getBoundingClientRect();
    // Ignore collapsed details and visually hidden labels.
    if (!el.checkVisibility({ visibilityProperty: true }) || rect.width < 2 || rect.height < 2) continue;
    const s = getComputedStyle(el);
    const x = rect.left + scrollX;
    const y = rect.top + scrollY + rect.height / 2;
    const center = x + rect.width / 2;
    let opacity = 1;
    for (let node: Element | null = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    function check(kind: string, color: string, minimum: number, at = center, atY = y) {
      if (at < 0 || at >= canvas.width || atY < 0 || atY >= canvas.height) throw Error("Outside screenshot: " + kind);
      const bg = pixels.getImageData(at, atY, 1, 1);
      ink.putImageData(bg, 0, 0);
      ink.globalAlpha = opacity;
      ink.fillStyle = color;
      ink.fillRect(0, 0, 1, 1);
      const a = luminance(bg.data);
      const b = luminance(ink.getImageData(0, 0, 1, 1).data);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const label = el.getAttribute("aria-label") ?? (el.textContent?.trim().slice(0, 24) || el.localName);
      checks.push({ kind, label, ratio, minimum });
    }
    function border(kind: string, color: string, edge = x) {
      check(kind, color, 3, edge - 1); // outside
      check(kind, color, 3, edge + 4); // control fill
    }

    const large = parseFloat(s.fontSize) >= (Number(s.fontWeight) >= 700 ? 56 / 3 : 24);
    if (chart) {
      // The rating line against the chart's own fill (the line itself is hidden for the capture).
      check("chart line", getComputedStyle(el.querySelector(".rating-chart-line")!).stroke, 3);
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

// Only two real players are seeded, so the first player's view appends sample rows to the real
// API response: a full page of 25, a tie, the longest possible username, settled
// (non-provisional) ratings, and three pages for Previous/Next.
function sampleRow(rank: number, i: number) {
  const username = i === 0 ? "sample_long_username_123" : `sample_player_${String(rank).padStart(2, "0")}`;
  const games = 8 + (rank % 23);
  const wins = Math.floor(games / 2);
  return { rank, username, avatar_key: null, rating: 1180 - rank * 7, games, wins,
    losses: games - wins - 1, draws: 1, provisional: false };
}
async function sampleLeaderboard(page: Page) {
  await page.route(/\/api\/v1\/leaderboard\?/, async route => {
    const response = await route.fetch();
    const body = await response.json();
    const real = body.page === 1 ? body.items : [];
    const start = body.page === 1 ? real.length + 1 : (body.page - 1) * 25 + 1;
    const rows = Array.from({ length: 25 - real.length }, (_, i) => sampleRow(start + i, i));
    if (rows.length > 4) rows[4]!.rank = rows[3]!.rank; // a tie
    await route.fulfill({ response, json: { ...body, items: [...real, ...rows], total: 60, has_more: body.page < 3 } });
  });
}

/** Keyboard focus (with :focus-visible): one Tab marks the keyboard as last input, then jump straight there. */
async function keyFocus(page: Page, locator: Locator) {
  await locator.waitFor();
  await page.keyboard.press("Tab");
  await locator.focus();
  if (!(await locator.evaluate(el => el.matches(":focus-visible")))) await tabTo(page, locator, { max: 80 });
}

test("leaderboard and profile contrast in every theme", async ({ base, newContext }, testInfo) => {
  // deviceScaleFactor 2 for the owner's screenshots; contrast captures use scale "css" (1 image px = 1 CSS px).
  const contexts = await Promise.all([1, 2].map(i =>
    newContext({ role: `player ${i}`, reducedMotion: "reduce", deviceScaleFactor: 2 })));
  const [firstContext, secondContext] = contexts as [typeof contexts[0], typeof contexts[0]];
  const [first, second] = await Promise.all(contexts.map(context => context!.newPage())) as [Page, Page];
  const failures = new Map<string, string>();
  const minima: Record<string, Record<string, Record<string, number>>> = {};
  let themeName = "classic";

  async function audit(page: Page, state: string) {
    const stats = minima[themeName]!;
    await page.mouse.move(0, 0);
    for (const [width, height] of [[320, 720], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      for (const colorScheme of ["light", "dark"] as const) {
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
        expect(checks.length, `No visible content in ${state}`).toBeGreaterThan(0);
        const scheme = (stats[colorScheme] ??= {});
        for (const { kind, label, ratio, minimum } of checks) {
          if (ratio >= (scheme[kind] ?? Infinity)) continue;
          scheme[kind] = ratio;
          if (!(ratio >= minimum)) failures.set(`${themeName} ${colorScheme} ${kind}`,
            `${themeName} ${colorScheme} ${state} ${width}px ${kind} "${label}": ${ratio.toFixed(3)} < ${minimum}`);
        }
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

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
  const firstName = (await register(firstContext.request, base, "pa")).username;
  const secondAccount = await register(secondContext.request, base, "pb");
  const secondName = secondAccount.username;
  await search(first);
  await first.getByRole("heading", { name: "Searching for an opponent" }).waitFor();
  await search(second);
  await Promise.all([first, second].map(page => page.waitForURL(url => gamePath.test(url.pathname), { timeout: 20_000 })));
  await Promise.all([connected(first), connected(second)]);
  await until(async () => (await colour(first)) !== (await colour(second)), "Players never saw opposite colours");
  const [white, black] = (await colour(first)) === "white" ? [first, second] : [second, first];
  await move(white, black, "e2", "e4", "Black");
  await move(black, white, "e7", "e5", "White");
  await button(white, "Resign").click();
  await button(white, "Confirm resignation").click();
  for (const page of [white, black]) await page.getByText("Black wins by resignation").first().waitFor();

  // 2. A real uploaded avatar for the second player (shown on the leaderboard and in recent games).
  const upload = await secondContext.request.post(`${base}/api/v1/users/me/avatar`, {
    headers: { Origin: base, Authorization: `Bearer ${secondAccount.token}` },
    multipart: { file: { name: "avatar.png", mimeType: "image/png", buffer: rainbowPng() } },
  });
  expect(upload.status(), `Avatar upload returned ${upload.status()}`).toBe(200);
  await sampleLeaderboard(first);

  for (const appearance of themes) {
    themeName = JSON.parse(appearance).theme;
    minima[themeName] = {};
    await first.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, appearance] as const);

    // Leaderboard: tabs, the "You" row, provisional marks, pagination.
    await first.goto("/leaderboard?speed=blitz&page=1");
    await heading(first, "Leaderboard").waitFor();
    expect(await first.locator("html").getAttribute("data-theme")).toBe(themeName);
    const rows = first.locator("tbody tr");
    await rows.filter({ hasText: secondName }).locator("img").waitFor();
    expect(await rows.count()).toBe(25);
    expect(await rows.filter({ hasText: firstName }).textContent()).toMatch(/You.*\d+\? provisional/);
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
    await first.goto(`/players/${secondName}`);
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
    await first.goto(`/players/${firstName}`);
    await heading(first, firstName).waitFor();
    await first.getByRole("heading", { name: "Avatar", exact: true }).waitFor();
    await first.locator(".profile-games img").waitFor();
    if (themeName === "classic") await shoot(first, "profile-classic-dark", "dark");
    const fileInput = first.getByLabel("Choose an image");
    await fileInput.setInputFiles({ name: "avatar.svg", mimeType: "image/svg+xml", buffer: svg });
    await first.getByRole("alert").filter({ hasText: "Use a PNG, JPEG, WebP or GIF image." }).waitFor();
    await keyFocus(first, fileInput);
    await audit(first, "avatar-error");
    await fileInput.setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: rainbowPng() });
    await first.getByRole("img", { name: "Preview of your new avatar" }).waitFor();
    await keyFocus(first, button(first, "Upload"));
    await audit(first, "avatar-preview");
  }

  // Every non-text indicator and the focus ring were actually sampled.
  const table: Record<string, Record<string, string>> = {};
  for (const [theme, schemes] of Object.entries(minima)) {
    for (const [scheme, values] of Object.entries(schemes)) {
      for (const kind of ["focus", "chart line", "tab underline", "pressed fill", "row marker", "avatar letter", "file text"]) {
        expect(Number.isFinite(values[kind]), `Missing contrast sample for ${kind} (${theme} ${scheme})`).toBe(true);
      }
      table[`${theme} ${scheme}`] = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.toFixed(2)]));
    }
  }
  console.table(table);
  await testInfo.attach("contrast-minima.json", { body: JSON.stringify(table, null, 2), contentType: "application/json" });
  expect(failures.size, [...failures.values()].join("\n")).toBe(0);
});
