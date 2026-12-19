import type { Page } from "@playwright/test";
import { square } from "./game";

// Board indicator contrast, measured from rendered pixels: each indicator's pixels with it shown
// vs the same pixels with it removed (WCAG 1.4.11, against the adjacent square colour).
// Coordinates are text (4.5:1): their colour on the square pixel under them, with the text hidden.

export interface Sample { kind: string; square: string; scheme: string; ratio: number; minimum: number }
type Point = [x: number, y: number];
type Rgb = [number, number, number];

function luminance(rgb: number[]) {
  const linear = (c: number) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(rgb[0]!) + 0.7152 * linear(rgb[1]!) + 0.0722 * linear(rgb[2]!);
}
function contrast(a: number[], b: number[]) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Board pixels at `points` (relative to the board's box), with coordinate text and pieces hidden. */
async function pixels(page: Page, points: Point[]): Promise<Rgb[]> {
  // Bottom-aligned, so the phone's sticky toolbar never covers the top rank.
  await page.locator(".chessboard").evaluate(el => el.scrollIntoView({ block: "end" }));
  const shot = await page.locator(".chessboard").screenshot({
    scale: "css", animations: "allow",
    style: ".chessboard * { -webkit-text-fill-color: transparent !important } .chessboard svg, .chessboard img { visibility: hidden !important }",
  });
  return page.evaluate(async ({ png, points }) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true })!;
    canvas.drawImage(image, 0, 0);
    return points.map(([x, y]) => [...canvas.getImageData(Math.floor(x), Math.floor(y), 1, 1).data].slice(0, 3) as Rgb);
  }, { png: shot.toString("base64"), points });
}

/** A square's box relative to the board, and its colour. */
async function geometry(page: Page, name: string) {
  return square(page, name).evaluate(el => {
    const b = el.closest(".chessboard")!.getBoundingClientRect(), s = el.getBoundingClientRect();
    return { x: s.left - b.left, y: s.top - b.top, w: s.width, h: s.height, color: el.classList.contains("light") ? "light" : "dark" };
  });
}

/** Where each indicator is sampled: a line of pixels crossing its band (or its centre, for a dot). */
const profiles = {
  // Inset rings and outlines: down from the top edge at the square's horizontal centre, deep enough
  // for the double ring of a selected king in check and the focus ring just inside it.
  edge: (g: { x: number; y: number; w: number }): Point[] => Array.from({ length: 16 }, (_, i) => [g.x + g.w / 2, g.y + i + 0.5]),
  // Capture ring: in from the left edge at mid-height, past the 4% inset and the 5px border.
  ring: (g: { x: number; y: number; w: number; h: number }): Point[] =>
    Array.from({ length: Math.ceil(g.w * 0.04) + 9 }, (_, i) => [g.x + i + 0.5, g.y + g.h / 2]),
  // Dot: across its centre.
  dot: (g: { x: number; y: number; w: number; h: number }): Point[] =>
    Array.from({ length: 5 }, (_, i) => [g.x + g.w / 2 + i - 2, g.y + g.h / 2]),
};

export class BoardAudit {
  readonly samples: Sample[] = [];
  constructor(private readonly page: Page, private readonly where: string) {}

  private async schemes(run: (scheme: string) => Promise<void>) {
    for (const scheme of ["light", "dark"] as const) {
      await this.page.emulateMedia({ colorScheme: scheme });
      await this.page.mouse.move(0, 0);
      await run(scheme);
    }
    await this.page.emulateMedia({ colorScheme: "light" });
  }

  /**
   * `toggle(false)` removes the indicator, `toggle(true)` restores it. The ratio is the best part of
   * the indicator at least 2px thick (the lower of each pair of adjacent pixels along the profile).
   */
  async indicator(kind: string, name: string, profile: keyof typeof profiles, toggle: (on: boolean) => Promise<unknown>) {
    await this.schemes(async scheme => {
      const g = await geometry(this.page, name);
      const points = profiles[profile](g);
      const on = await pixels(this.page, points);
      await toggle(false);
      const off = await pixels(this.page, points);
      await toggle(true);
      const ratios = points.map((_, i) => contrast(on[i]!, off[i]!));
      const ratio = Math.max(...ratios.slice(1).map((r, i) => Math.min(r, ratios[i]!)));
      this.samples.push({ kind: `${this.where} ${kind}`, square: `${name} (${g.color})`, scheme, ratio, minimum: 3 });
    });
  }

  /** Toggles a class on a square (the board does not re-render while the audit runs). */
  cls(name: string, className: string) {
    return (on: boolean) => square(this.page, name).evaluate((el, [c, add]) => el.classList.toggle(c, add), [className, on] as const);
  }

  /** Hides a square's child marker (move dot or capture ring). */
  marker(name: string, selector: string) {
    return (on: boolean) => square(this.page, name).locator(selector)
      .evaluate((el, show) => { (el as HTMLElement).style.visibility = show ? "" : "hidden"; }, on);
  }

  /** Every rank and file label: its colour composited on the square pixel under its centre. */
  async coordinates(kind: string) {
    await this.schemes(async scheme => {
      const labels = await this.page.$$eval(".chessboard .rank, .chessboard .file", els => els.map(el => {
        const b = el.closest(".chessboard")!.getBoundingClientRect(), r = el.getBoundingClientRect();
        const s = el.closest<HTMLElement>(".square")!;
        return { x: r.left - b.left + r.width / 2, y: r.top - b.top + r.height / 2, color: getComputedStyle(el).color,
          square: `${s.dataset.square} (${s.classList.contains("light") ? "light" : "dark"})` };
      }));
      const under = await pixels(this.page, labels.map(l => [l.x, l.y]));
      labels.forEach((label, i) => {
        const [r, g, b, a = 1] = label.color.match(/[\d.]+/g)!.map(Number);
        const bg = under[i]!;
        const fg = [r!, g!, b!].map((v, j) => v * a + bg[j]! * (1 - a));
        this.samples.push({ kind: `${this.where} ${kind}`, square: label.square, scheme, ratio: contrast(fg, bg), minimum: 4.5 });
      });
    });
  }
}

/** One line per failing sample, and the lowest ratio per kind and scheme. */
export function summarise(samples: Sample[]) {
  const failures = samples.filter(s => !(s.ratio >= s.minimum))
    .map(s => `${s.kind} ${s.square} ${s.scheme}: ${s.ratio.toFixed(2)} < ${s.minimum}`);
  const minima: Record<string, Record<string, string>> = {};
  for (const s of samples) {
    const row = (minima[s.kind] ??= {});
    if (!(Number(row[s.scheme] ?? Infinity) <= s.ratio)) row[s.scheme] = s.ratio.toFixed(2);
  }
  return { failures, minima };
}
