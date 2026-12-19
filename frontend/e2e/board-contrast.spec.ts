import type { Page } from "@playwright/test";
import { BoardAudit, summarise, type Sample } from "./support/board-contrast";
import { appearanceKey, appearances } from "./support/contrast";
import { expect, test } from "./support/fixtures";
import { button, square } from "./support/game";

// Board indicators in every theme, light and dark: coordinates 4.5:1 on both square colours
// (also on last-move squares), and selection, legal-move dots, capture rings, check, last move
// and the keyboard focus ring 3:1 against the square under them (WCAG 1.4.11).
// Practice, multiplayer and watch boards share `.practice-layout`; computer games add
// `.computer-game` and replays sit inside `.replay`, so those two are emulated by adding the class.

const layouts = [
  { where: "practice", viewport: { width: 1440, height: 900 } },
  { where: "computer", viewport: { width: 1440, height: 900 }, className: "computer-game" },
  { where: "replay", viewport: { width: 1440, height: 900 }, className: "replay" },
  { where: "phone", viewport: { width: 390, height: 844 } },
];

async function load(page: Page, fen: string) {
  await page.locator("details").evaluate(node => { (node as HTMLDetailsElement).open = true; });
  await page.getByLabel("FEN position").fill(fen);
  await button(page, "Load position").click();
  await page.waitForFunction(() =>
    !document.querySelector('[aria-label="Chessboard"]')?.getAttribute("aria-busy")?.includes("true"));
}

async function select(page: Page, from: string, destination: string) {
  await square(page, from).click();
  await expect(square(page, destination)).toHaveAttribute("aria-label", /legal destination/);
}

/** Selection and legal-move dots on both square colours (after 1. Nf3: e7 is dark, d7 light). */
async function selections(page: Page, audit: BoardAudit, kind = "") {
  for (const [from, dots] of [["e7", ["e6", "e5"]], ["d7", ["d6", "d5"]]] as const) {
    await select(page, from, dots[0]);
    if (!kind) await audit.indicator("selected", from, "edge", audit.cls(from, "selected"));
    for (const dot of dots) await audit.indicator(`move dot${kind}`, dot, "dot", audit.marker(dot, ".move-dot"));
    await square(page, from).click();
  }
}

async function auditBoard(page: Page, where: string, className?: string) {
  const audit = new BoardAudit(page, where);
  await page.goto("/practice");
  await page.getByRole("heading", { name: "White to move", exact: true }).waitFor();
  if (className) await page.locator(".practice-layout").evaluate((el, c) => el.classList.add(c), className);
  await page.evaluate(() => document.fonts.ready.then(() => {}));

  await square(page, "g1").click();
  await square(page, "f3").click();
  await page.getByRole("heading", { name: "Black to move", exact: true }).waitFor();
  await audit.coordinates("coordinates");
  for (const name of ["g1", "f3"]) await audit.indicator("last move", name, "edge", audit.cls(name, "last"));
  // Coordinates on last-move squares of both colours: mark every labelled square as the last move.
  const labelled = page.locator(".chessboard .square:has(.rank, .file)");
  await labelled.evaluateAll(els => els.forEach(el => el.classList.add("last")));
  await audit.coordinates("coordinates on last move");
  await labelled.evaluateAll(els => els.forEach(el => el.classList.toggle("last", ["g1", "f3"].includes((el as HTMLElement).dataset.square!))));

  for (const name of ["d1", "e1"]) {
    const focus = async (on: boolean) => {
      if (!on) return page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press("Shift");
      await square(page, name).focus();
      expect(await square(page, name).evaluate(el => el.matches(":focus-visible")), `${name} focus-visible`).toBe(true);
    };
    await focus(true);
    await audit.indicator("focus ring", name, "edge", focus);
    await focus(false);
  }

  await selections(page, audit);

  await load(page, "4k3/8/8/3pp3/3Q4/8/8/4K3 w - - 0 1");
  await select(page, "d4", "d5");
  for (const ring of ["d5", "e5"]) await audit.indicator("capture ring", ring, "ring", audit.marker(ring, ".capture-ring"));

  for (const [fen, king] of [["4k3/8/8/8/8/8/4r3/4K3 w - - 0 1", "e1"], ["4k3/4R3/8/8/8/8/8/4K3 b - - 0 1", "e8"]] as const) {
    await load(page, fen);
    await expect(square(page, king)).toHaveClass(/checked/);
    await audit.indicator("check", king, "edge", audit.cls(king, "checked"));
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

for (const appearance of appearances) {
  const theme = JSON.parse(appearance).theme as string;
  test(`board indicator contrast: ${theme}`, async ({ page }, testInfo) => {
    await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), [appearanceKey, appearance]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const samples: Sample[] = [];
    for (const { where, viewport, className } of layouts) {
      await page.setViewportSize(viewport);
      samples.push(...await auditBoard(page, where, className));
    }
    await page.setViewportSize(layouts[0]!.viewport);
    samples.push(...await auditMotion(page));

    // Every indicator was sampled on both square colours, in both schemes.
    const kinds = [...new Set(samples.map(s => s.kind))];
    for (const kind of kinds) for (const scheme of ["light", "dark"]) for (const color of ["light", "dark"]) {
      expect(samples.some(s => s.kind === kind && s.scheme === scheme && s.square.endsWith(`(${color})`)),
        `${theme}: no ${kind} sample on a ${color} square in ${scheme}`).toBe(true);
    }
    const { failures, minima } = summarise(samples);
    console.log(theme);
    console.table(minima);
    await testInfo.attach(`board-contrast-${theme}.json`, { body: JSON.stringify(samples, null, 2), contentType: "application/json" });
    expect(failures, `${theme}:\n${failures.join("\n")}`).toEqual([]);
  });
}
