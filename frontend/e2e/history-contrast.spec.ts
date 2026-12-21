import type { Route } from "@playwright/test";
import { expect, register, test } from "./support/fixtures";
import { appearanceKey, appearances, type Check, ContrastAudit } from "./support/contrast";
import { button as buttonOn } from "./support/game";

// WCAG contrast audit of /history, import and replay (rules in support/contrast.ts): pieces, captured pieces,
// square indicators, coordinates, borders and keyboard focus, at 320px and 1440px in light and
// dark, in every theme (APPEARANCE checks one). Each theme gets a fresh account, so the empty
// history and the loading state are real.
test.use({ trace: "off" });

test("history, import and replay contrast", async ({ base, newContext }, testInfo) => {
  const rules = { roots: ["main"], inactive: ':disabled, .history-pagination [aria-disabled="true"]', scrollers: "ol, .history-table-wrap" };
  const audit = new ContrastAudit(rules, testInfo, { screenshots: true });

  for (const appearance of appearances) {
    audit.theme = JSON.parse(appearance).theme;
    const context = await newContext({
      role: audit.theme, reducedMotion: "reduce",
      storageState: { cookies: [], origins: [{ origin: base, localStorage: [{ name: appearanceKey, value: appearance }] }] },
    });
    const page = await context.newPage();
    const button = (name: string) => buttonOn(page, name);
    /** Coordinates on the highlighted squares are grouped apart; the board shows a selected move and both last-move squares. */
    const highlighting = (squares: string[]) => (checks: Check[]) => {
      const labels = checks.filter(c => c.kind === "coordinate").map(c => c.label);
      expect(labels.length, "Expected eight ranks and eight files").toBe(16);
      for (const square of squares) expect(labels.includes(square), `No coordinate on ${square}`).toBe(true);
      expect(checks.some(c => c.kind === "selection"), "No selected move").toBe(true);
      expect(checks.filter(c => c.kind === "last move").length, "Expected two last-move outlines").toBe(2);
      for (const c of checks) if (c.kind === "coordinate" && squares.includes(c.label)) c.kind = "highlighted coordinate";
    };
    await register(context.request, base, "contrast");

    // Hold the real history requests open to measure the otherwise fleeting loading state.
    // React StrictMode (dev server) runs the page's effect twice once the page mounts
    // signed in, so there can be two requests; the page ignores the first one's answer.
    const history = /\/api\/v1\/history\?/;
    const held: Route[] = [];
    await page.route(history, route => { held.push(route); });
    await page.goto("/history");
    await page.getByRole("status").filter({ hasText: /Loading your games/ }).waitFor();
    await expect(page.locator("html")).toHaveAttribute("data-theme", audit.theme);
    await audit.run(page, "loading");
    for (const route of held) await route.continue();
    await page.unroute(history);
    await page.getByRole("heading", { name: "No games here yet" }).waitFor();
    const open = page.getByRole("link", { name: "Import PGN", exact: true });
    await open.focus();
    await page.keyboard.press("Tab");
    await audit.run(page, "empty", { hover: open });
    await open.click();

    const paste = page.getByLabel("Or paste PGN");
    await paste.focus();
    await page.keyboard.press("Shift+Tab");
    await audit.run(page, "file-focus", { hover: page.getByLabel("Choose a PGN file"), position: { x: 30, y: 30 } });
    await page.keyboard.press("Tab");
    await paste.fill("1. e4 e5 2. " + "W".repeat(32) + " *");
    await audit.run(page, "paste-focus");
    const submit = button("Import and replay");
    await submit.click();
    await page.getByRole("alert").filter({ hasText: "Move 2 (White)" }).waitFor();
    await audit.run(page, "invalid", { hover: paste });

    // Single pawn moves highlight both rank colors. The rooks do the same for files.
    await paste.fill('[' + "W".repeat(64) + ' "long tag"] [White "Ada"] [Black "Grace"]\n1. a3 h6 2. Nc3 Nf6 3. Rb1 Rg8 *');
    await submit.click();
    await page.getByRole("heading", { name: "Ada vs Grace" }).waitFor();
    await page.getByText("Game details", { exact: true }).click();
    await page.keyboard.press("Tab");
    await page.locator('[data-square="a1"]').focus();
    await audit.run(page, "details");
    await page.getByText("Game details", { exact: true }).click();
    await button("Next move").focus();
    await page.keyboard.press("Tab");
    await audit.run(page, "start");
    await button("Next move").click();
    await audit.run(page, "ranks", { hover: button("Next move"), inspect: highlighting(["a2", "a3"]) });
    await button("Go to move 3. Rb1").click();
    await page.keyboard.press("Tab");
    await button("Go to move 3... Rg8").focus();
    await audit.run(page, "files", { inspect: highlighting(["a1", "b1"]) });
    await button("Flip board").click();
    await button("Go to move 1... h6").click();
    await audit.run(page, "flipped-ranks", { inspect: highlighting(["h7", "h6"]) });
    await button("Last position").click();
    await audit.run(page, "flipped-files", { inspect: highlighting(["h8", "g8"]) });

    // Captures: each side's taken pieces sit on a tray beside its name, white pieces and black pieces.
    await page.goto("/history/import");
    await paste.fill('[White "Ada"] [Black "Grace"]\n1. e4 d5 2. exd5 Nf6 3. Nc3 Nxd5 *');
    await submit.click();
    await page.getByRole("heading", { name: "Ada vs Grace" }).waitFor();
    await button("Last position").click();
    await page.getByText("Captured 1 pawn", { exact: true }).first().waitFor({ state: "attached" });
    await audit.run(page, "captures", {
      inspect: checks => expect(checks.filter(c => c.kind === "captured piece").length, "Expected a white and a black captured pawn").toBe(2),
    });

    await page.getByRole("link", { name: "Back to your games" }).click();
    const replay = page.getByRole("link", { name: "Replay Ada versus Grace" }).first();
    await replay.waitFor();
    await page.keyboard.press("Tab");
    await replay.focus();
    await audit.run(page, "populated", { hover: replay });
    await page.goto("/history?page=2");
    await page.getByRole("heading", { name: "No games on this page" }).waitFor();
    await audit.run(page, "pager", { hover: button("Previous page") });
  }

  await audit.report(["piece", "captured piece", "last move", "board focus", "focus", "selection"]);
});
