import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, screenshot } from "./fixtures";

// WCAG contrast audit shared by the contrast specs: text 4.5:1, large text 3:1, non-text 3:1
// (icons, pieces, captured pieces, borders, indicators) and keyboard focus outlines 3:1.

/** Saved appearances to audit: every theme, or only the one in APPEARANCE (saved appearance JSON). */
export const appearances = process.env.APPEARANCE ? [process.env.APPEARANCE]
  : ["classic", "gilded", "nitro"].map(theme => JSON.stringify({ theme, pieces: "classic", effects: true }));
export const appearanceKey = "chess-room-appearance";

/** What a page audits. Plain data, because measure() runs in the page. */
export interface Rules {
  /** Containers whose descendants are audited, e.g. ["main"]. */
  roots: string[];
  /** Inactive controls, exempt from WCAG contrast. */
  inactive: string;
  /** Scrolling containers that must not clip a keyboard focus outline. */
  scrollers: string;
}

export interface Check { kind: string; label: string; ratio: number; minimum: number }

// Runs in the page, so it must stay self-contained. Chromium composites the backgrounds
// (including translucent overlays); ink is hidden for the capture, so each sample is the real
// background under the element, and the element's colour is composited on it.
async function measure({ png, rules }: { png: string; rules: Rules }): Promise<Check[]> {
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
  for (const el of document.querySelectorAll<HTMLElement>(rules.roots.map(root => `${root} *`).join(", "))) {
    const square = el.closest<HTMLElement>("[data-square]");
    if (el.closest(rules.inactive) || (square && el.matches("svg"))) continue;
    const chart = el.matches(".rating-chart svg");
    const text = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
    if (!text && !chart && el !== square && !el.matches("input, select, textarea, svg")) continue;
    const rect = el.getBoundingClientRect();
    // Ignore collapsed details and visually hidden labels.
    if (!el.checkVisibility({ visibilityProperty: true }) || rect.width < 2 || rect.height < 2) continue;
    // The file picker's real input is transparent over its button; the button (the input's label) is measured instead.
    if (el.matches(".file-picker-input")) continue;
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
      const label = square?.dataset.square ?? el.getAttribute("aria-label")
        ?? (el.textContent?.trim().slice(0, 24) || el.localName);
      checks.push({ kind, label, ratio, minimum });
    }
    function border(kind: string, color: string, edge = x) {
      check(kind, color, 3, edge - 1); // outside
      check(kind, color, 3, edge + 4); // control fill
    }

    if (el.matches(".material-piece svg")) {
      // A captured piece beside a player's name: its dark silhouette or dark contour against the tray under it,
      // the same rule as a piece on the board.
      const piece = el.querySelector("g")!;
      const style = getComputedStyle(piece);
      check("captured piece", piece.classList.contains("piece-white") ? style.stroke : style.fill, 3);
      continue;
    }
    const large = parseFloat(s.fontSize) >= (Number(s.fontWeight) >= 700 ? 56 / 3 : 24);
    if (el === square) {
      const piece = el.querySelector("svg g");
      if (piece) {
        // Each piece uses a dark silhouette or dark contour on both board colors.
        const style = getComputedStyle(piece);
        const dark = el.getAttribute("aria-label")!.includes("White") ? style.stroke : style.fill;
        check("piece", dark, 3);
      }
      if (el.matches(":focus-visible, .last")) {
        if (!parseFloat(s.outlineWidth)) throw Error("Missing square indicator");
        check(el.matches(":focus-visible") ? "board focus" : "last move", s.outlineColor, 3);
      }
      continue;
    }
    if (chart) {
      // The rating line (or, after one game, the latest-rating marker alone) against the chart's own fill;
      // both are hidden for the capture.
      const line = el.querySelector(".rating-chart-line");
      const marker = el.parentElement?.querySelector(".rating-chart-now");
      if (line) check("chart mark", getComputedStyle(line).stroke, 3);
      if (marker) check("chart mark", getComputedStyle(marker).backgroundColor, 3);
      continue;
    }
    if (square) check("coordinate", s.color, 4.5);
    else if (el.matches("svg")) check("icon", s.color, 3);
    else if (el.matches(".file-picker-control > label")) {
      check("file text", s.color, 4.5);
      border("file border", s.borderLeftColor);
      if (el.previousElementSibling?.matches(":focus-visible")) {
        // Keyboard focus is on the input; its ring is drawn on this button.
        if (s.outlineStyle === "none" || !parseFloat(s.outlineWidth)) throw Error("Missing keyboard outline on the file picker");
        check("focus", s.outlineColor, 3, x - parseFloat(s.outlineOffset) - parseFloat(s.outlineWidth) - 1);
      }
    } else if (el.matches(".file-picker-name")) check("filename", s.color, 4.5);
    else if (el.matches(".avatar")) check("avatar letter", s.color, 4.5);
    else check(large ? "heading" : "text", s.color, large ? 3 : 4.5);

    if (el.matches("select, textarea")) border("field border", s.borderLeftColor);
    if (el.matches('[aria-current="step"]')) {
      // A filled selection (the replay's current move) is its own indicator: the fill against the row around it.
      if (!parseFloat(s.borderLeftWidth)) check("selection", s.backgroundColor, 3, x - 1);
      else border("selection", s.borderLeftColor);
    }
    else if (el.matches('[aria-pressed="true"]:not(.profile-speeds *)')) {
      check("pressed fill", s.backgroundColor, 3, x - 1); // selected speed: filled, against the page
    } else if (el.matches("button, a") && !el.closest("li, .site-header") && parseFloat(s.borderLeftWidth)) {
      // Header quiet buttons keep DESIGN's quiet divider border; their text names them (WCAG 1.4.11).
      border("button border", s.borderLeftColor);
    }
    if (el.matches('.leaderboard-tab[aria-current="page"], .profile-speeds [aria-pressed="true"]')) {
      // Current speed tab (leaderboard link or profile chart button): the accent underline against the page just below it.
      check("tab underline", s.borderBottomColor, 3, center, rect.bottom + scrollY + 2);
    }
    if (el.matches(":is(a, button, input, textarea, select, summary):focus-visible")) {
      if (s.outlineStyle === "none" || !parseFloat(s.outlineWidth)) throw Error("Missing keyboard outline on " + el.localName);
      const extent = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth);
      const scroller = el.closest(rules.scrollers);
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        if (rect.top - extent < box.top || rect.bottom + extent > box.bottom ||
            rect.left - extent < box.left || rect.right + extent > box.right) {
          throw Error("Clipped keyboard focus on " + (el.getAttribute("aria-label") ?? el.textContent));
        }
      }
      check("focus", s.outlineColor, 3, extent < 0 ? center : x - extent - 1);
    }
  }
  return checks;
}

/**
 * The page's layout as the audit sees it: scroll position, page size and every audited element's box in page
 * coordinates. Runs in the page. run() reads it before the capture and after the measurement, so a late layout
 * shift (data arriving, an image loading) fails loudly instead of sampling the wrong pixels.
 */
function layout(roots: string[]): string[] {
  const page = document.documentElement;
  const boxes = [`page ${page.scrollWidth}x${page.scrollHeight} scrolled ${scrollX},${scrollY}`];
  for (const el of document.querySelectorAll(roots.map(root => `${root} *`).join(", "))) {
    const r = el.getBoundingClientRect();
    const name = el.localName + (typeof el.className === "string" && el.className ? "." + el.className.split(" ")[0] : "");
    boxes.push(`${name} "${(el.textContent ?? "").trim().slice(0, 24)}" at ${Math.round(r.left + scrollX)},`
      + `${Math.round(r.top + scrollY)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return boxes;
}

/** The first difference between two layout() readings, or null when they match. */
function layoutChange(before: string[], after: string[]): string | null {
  if (before.length !== after.length) return `${before[0]} with ${before.length - 1} elements, now ${after[0]} with ${after.length - 1}`;
  const i = before.findIndex((box, index) => box !== after[index]);
  return i < 0 ? null : `${before[i]}, now ${after[i]}`;
}

interface AuditOptions {
  /** Hovered during the capture (else the mouse is parked at 0,0). */
  hover?: Locator;
  position?: { x: number; y: number };
  /** Extra assertions on one capture's checks; it may rename a check's kind to group it. */
  inspect?: (checks: Check[]) => void;
}

/** Audits page states at 320px and 1440px in light and dark, keeping the lowest ratio per kind. */
export class ContrastAudit {
  readonly failures = new Map<string, string>();
  readonly minima: Record<string, Record<string, number>> = {};
  /** The theme being audited, for reporting. */
  theme = "classic";

  /** `screenshots`: also save each capture as a review screenshot (E2E_SCREENSHOTS=1). */
  constructor(
    private readonly rules: Rules,
    private readonly testInfo: TestInfo,
    private readonly options: { screenshots?: boolean } = {},
  ) {}

  /** Measures `state`, then leaves the page at 1440×900 in light. */
  async run(page: Page, state: string, { hover, position, inspect }: AuditOptions = {}) {
    const { theme, rules } = this;
    const ink = rules.roots.map(root => `${root} *, ${root} ::file-selector-button`).join(", ");
    const art = rules.roots.map(root => `${root} svg *, ${root} .rating-chart-now`).join(", ");
    for (const [width, height] of [[320, 720], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        // A fixed offscreen skip link can otherwise land inside a full-page capture.
        await page.evaluate(() => window.scrollTo(0, 0));
        if (hover) await hover.hover(position ? { position } : {});
        else await page.mouse.move(0, 0);
        await page.evaluate(() => document.fonts.ready.then(() => {}));
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        if (scrollWidth > width) this.failures.set(`${theme} ${state} overflow`, `${theme} ${state}: ${scrollWidth}px wide at ${width}px`);
        if (this.options.screenshots) await screenshot(page, this.testInfo, `${theme}-${state}-${width}-${colorScheme}`);
        const before = await page.evaluate(layout, rules.roots);
        // scale "css": one image pixel per CSS pixel, whatever the context's deviceScaleFactor.
        const capture = await page.screenshot({
          fullPage: true, animations: "disabled", scale: "css",
          style: `${ink} { -webkit-text-fill-color: transparent !important } ${art} { visibility: hidden !important }`,
        });
        // measure() reads the boxes in a later round trip; its own error (e.g. "Outside screenshot") only counts
        // once the layout is known not to have moved since the capture.
        const measured = await page.evaluate(measure, { png: capture.toString("base64"), rules })
          .then(checks => ({ checks }), (error: unknown) => ({ error }));
        const change = layoutChange(before, await page.evaluate(layout, rules.roots));
        if (change) {
          throw Error(`Layout changed between capture and measurement (${theme} ${state} ${width}px ${colorScheme}): `
            + `${change}. Wait for the page's content before auditing it.`);
        }
        if ("error" in measured) throw measured.error;
        const { checks } = measured;
        expect(checks.length, `No visible content in ${state}`).toBeGreaterThan(0);
        inspect?.(checks);
        const stats = (this.minima[`${theme} ${colorScheme}`] ??= {});
        for (const { kind, label, ratio, minimum } of checks) {
          if (ratio >= (stats[kind] ?? Infinity)) continue;
          stats[kind] = ratio;
          if (!(ratio >= minimum)) this.failures.set(`${theme} ${colorScheme} ${kind}`,
            `${theme} ${colorScheme} ${state} ${width}px ${kind} "${label}": ${ratio.toFixed(3)} < ${minimum}`);
        }
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  /** Checks every `required` kind was sampled in each theme and scheme, attaches the minima, and fails on any failure. */
  async report(required: string[]) {
    const table: Record<string, Record<string, string>> = {};
    for (const [key, values] of Object.entries(this.minima)) {
      for (const kind of required) {
        expect(Number.isFinite(values[kind]), `Missing contrast sample for ${kind} (${key})`).toBe(true);
      }
      table[key] = Object.fromEntries(Object.entries(values).map(([kind, ratio]) => [kind, ratio.toFixed(3)]));
    }
    console.table(table);
    await this.testInfo.attach("contrast-minima.json", { body: JSON.stringify(table, null, 2), contentType: "application/json" });
    expect(this.failures.size, [...this.failures.values()].join("\n")).toBe(0);
  }
}
