import type { Page } from "@playwright/test";
import { BoardAudit, summarise, type Sample } from "./support/board-contrast";
import { appearanceKey, appearances } from "./support/contrast";
import { expect, test } from "./support/fixtures";
import { button, square } from "./support/game";

// Board indicators in every theme, light and dark: coordinates 4.5:1 on both square colours
// (also on last-move, selected and checked squares), and selection, legal-move dots, capture rings,
// check, last move and the keyboard focus ring 3:1 against the square under them (WCAG 1.4.11),
// including their combinations (a selected king in check, focus on a selected or checked square,
// a dot or ring on a last-move square). Practice, multiplayer, computer and watch boards share the
// same board CSS; the replay board's own small-board rules are covered by history-contrast.spec.ts.

const layouts = [
  { where: "practice", viewport: { width: 1440, height: 900 } },
  { where: "phone", viewport: { width: 390, height: 844 } },
];

async function load(page: Page, fen: string) {
  await page.locator("details").evaluate(node => { (node as HTMLDetailsElement).open = true; });
  await page.getByLabel("FEN", { exact: true }).fill(fen);
  await button(page, "Load position").click();
  await page.waitForFunction(() =>
    !document.querySelector('[aria-label="Chessboard"]')?.getAttribute("aria-busy")?.includes("true"));
}

async function select(page: Page, from: string, destination: string) {
  await square(page, from).click();
  await expect(square(page, destination)).toHaveAttribute("aria-label", /legal destination/);
}

/** Keyboard focus ring on a square: `focus(false)` removes it, `focus(true)` restores it. */
function focus(page: Page, name: string) {
  return async (on: boolean) => {
    if (!on) return page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Shift");
    await square(page, name).focus();
    expect(await square(page, name).evaluate(el => el.matches(":focus-visible")), `${name} focus-visible`).toBe(true);
  };
}

async function focusRing(page: Page, audit: BoardAudit, kind: string, name: string) {
  await focus(page, name)(true);
  await audit.indicator(kind, name, "edge", focus(page, name));
  await focus(page, name)(false);
}

/** Coordinates with `classes` added to every labelled square (both colours); then the classes are restored. */
async function coordinatesWith(page: Page, audit: BoardAudit, kind: string, classes: string[]) {
  const labelled = page.locator(".chessboard .square:has(.rank, .file)");
  const before = await labelled.evaluateAll(els => els.map(el => el.className));
  await labelled.evaluateAll((els, c) => els.forEach(el => el.classList.add(...c)), classes);
  await audit.coordinates(kind);
  await labelled.evaluateAll((els, b) => els.forEach((el, i) => el.setAttribute("class", b[i]!)), before);
}

/** Selection, focus on it, and legal-move dots (also on last-move squares) on both square colours (after 1. Nf3: e7 is dark, d7 light). */
async function selections(page: Page, audit: BoardAudit) {
  for (const [from, dots] of [["e7", ["e6", "e5"]], ["d7", ["d6", "d5"]]] as const) {
    await select(page, from, dots[0]);
    await audit.indicator("selected", from, "edge", audit.cls(from, "selected"));
    await focusRing(page, audit, "focus ring on selected", from);
    for (const dot of dots) {
      await audit.indicator("move dot", dot, "dot", audit.marker(dot, ".move-dot"));
      await audit.cls(dot, "last")(true);
      await audit.indicator("move dot on last move", dot, "dot", audit.marker(dot, ".move-dot"));
      await audit.cls(dot, "last")(false);
    }
    await square(page, from).click();
  }
}

async function auditBoard(page: Page, where: string) {
  const audit = new BoardAudit(page, where);
  await page.goto("/practice");
  await page.getByRole("heading", { name: "White to move", exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => {}));

  await square(page, "g1").click();
  await square(page, "f3").click();
  await page.getByRole("heading", { name: "Black to move", exact: true }).waitFor();
  await audit.coordinates("coordinates");
  for (const name of ["g1", "f3"]) await audit.indicator("last move", name, "edge", audit.cls(name, "last"));
  await coordinatesWith(page, audit, "coordinates on last move", ["last"]);
  await coordinatesWith(page, audit, "coordinates on selected", ["selected"]);
  await coordinatesWith(page, audit, "coordinates on check", ["checked"]);
  await coordinatesWith(page, audit, "coordinates on selected king in check", ["selected", "checked"]);

  for (const name of ["d1", "e1"]) await focusRing(page, audit, "focus ring", name);

  await selections(page, audit);

  await load(page, "4k3/8/8/3pp3/3Q4/8/8/4K3 w - - 0 1");
  await select(page, "d4", "d5");
  for (const ring of ["d5", "e5"]) {
    await audit.indicator("capture ring", ring, "ring", audit.marker(ring, ".capture-ring"));
    await audit.cls(ring, "last")(true);
    await audit.indicator("capture ring on last move", ring, "ring", audit.marker(ring, ".capture-ring"));
    await audit.cls(ring, "last")(false);
  }

  // The king in check is e1 (dark) and then e8 (light); selecting it keeps the check showing.
  for (const [fen, king] of [["4k3/8/8/8/8/8/4r3/4K3 w - - 0 1", "e1"], ["4k3/4R3/8/8/8/8/8/4K3 b - - 0 1", "e8"]] as const) {
    await load(page, fen);
    await expect(square(page, king)).toHaveClass(/checked/);
    await audit.indicator("check", king, "edge", audit.cls(king, "checked"));
    await focusRing(page, audit, "focus ring on check", king);
    await square(page, king).click();
    await expect(square(page, king)).toHaveClass(/selected/);
    await audit.indicator("selected on king in check", king, "edge", audit.cls(king, "selected"));
    await audit.indicator("check on selected king", king, "edge", audit.cls(king, "checked"));
    await focusRing(page, audit, "focus ring on selected king in check", king);
    await square(page, king).click();
  }
  return audit.samples;
}

/** With motion allowed, Nitro's dots pulse: measure them frozen at the pulse's peak (50%). */
async function auditMotion(page: Page) {
  const audit = new BoardAudit(page, "motion");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/practice");
  await square(page, "g1").click();
  await square(page, "f3").click();
  await page.getByRole("heading", { name: "Black to move", exact: true }).waitFor();
  const freeze = () => page.evaluate(() => document.getAnimations().forEach(animation => {
    animation.pause();
    const name = (animation as CSSAnimation).animationName;
    const period = Number((animation.effect?.getTiming().duration ?? 0));
    animation.currentTime = name === "fx-pulse" ? period / 2 : 0;
  }));
  for (const [from, dots] of [["e7", ["e6", "e5"]], ["d7", ["d6", "d5"]]] as const) {
    await select(page, from, dots[0]);
    await freeze();
    for (const dot of dots) await audit.indicator("move dot at pulse peak", dot, "dot", audit.marker(dot, ".move-dot"));
    await square(page, from).click();
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  return audit.samples;
}

/**
 * Windows High Contrast (forced colours) drops box shadows and author backgrounds, so the board
 * must show selection, check, dots, rings, last move and focus another way. The palette is the
 * browser's own; 3:1 against the emulated system colours is the visibility check.
 */
async function auditForcedColors(page: Page) {
  const audit = new BoardAudit(page, "forced colours");
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/practice");
  await square(page, "g1").click();
  await square(page, "f3").click();
  await page.getByRole("heading", { name: "Black to move", exact: true }).waitFor();
  for (const name of ["g1", "f3"]) await audit.indicator("last move", name, "edge", audit.cls(name, "last"));
  for (const name of ["d1", "e1"]) await focusRing(page, audit, "focus ring", name);
  for (const [from, dots] of [["e7", ["e6", "e5"]], ["d7", ["d6", "d5"]]] as const) {
    await select(page, from, dots[0]);
    await audit.indicator("selected", from, "edge", audit.cls(from, "selected"));
    await focusRing(page, audit, "focus ring on selected", from);
    for (const dot of dots) await audit.indicator("move dot", dot, "dot", audit.marker(dot, ".move-dot"));
    await square(page, from).click();
  }
  await load(page, "4k3/8/8/3pp3/3Q4/8/8/4K3 w - - 0 1");
  await select(page, "d4", "d5");
  for (const ring of ["d5", "e5"]) await audit.indicator("capture ring", ring, "ring", audit.marker(ring, ".capture-ring"));
  for (const [fen, king] of [["4k3/8/8/8/8/8/4r3/4K3 w - - 0 1", "e1"], ["4k3/4R3/8/8/8/8/8/4K3 b - - 0 1", "e8"]] as const) {
    await load(page, fen);
    await audit.indicator("check", king, "edge", audit.cls(king, "checked"));
    await square(page, king).click();
    await audit.indicator("selected on king in check", king, "edge", audit.cls(king, "selected"));
    await audit.indicator("check on selected king", king, "edge", audit.cls(king, "checked"));
    await square(page, king).click();
  }
  await page.emulateMedia({ forcedColors: "none" });
  return audit.samples;
}

for (const appearance of appearances) {
  const theme = JSON.parse(appearance).theme as string;
  test(`board indicator contrast: ${theme}`, async ({ page }, testInfo) => {
    await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), [appearanceKey, appearance]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const samples: Sample[] = [];
    for (const { where, viewport } of layouts) {
      await page.setViewportSize(viewport);
      samples.push(...await auditBoard(page, where));
    }
    await page.setViewportSize(layouts[0]!.viewport);
    samples.push(...await auditMotion(page));
    samples.push(...await auditForcedColors(page));

    // Every indicator was sampled on both square colours, in both schemes.
    const kinds = [...new Set(samples.map(s => s.kind))];
    for (const kind of kinds) for (const scheme of ["light", "dark"]) for (const color of ["light", "dark"]) {
      expect(samples.some(s => s.kind === kind && s.scheme === scheme && s.square.endsWith(`(${color})`)),
        `${theme}: no ${kind} sample on a ${color} square in ${scheme}`).toBe(true);
    }
    const { failures, minima } = summarise(samples);
    await testInfo.attach(`board-contrast-${theme}.json`, { body: JSON.stringify({ minima, samples }, null, 2), contentType: "application/json" });
    expect(failures, `${theme}:\n${failures.join("\n")}`).toEqual([]);
  });
}
