import { readFile } from "node:fs/promises";
import { expect, expectNoHorizontalOverflow, register, reviewScreenshots, screenshot, test } from "./support/fixtures";

const pgn = '[White "Ada"] [Black "Grace"] [Result "0-1"]\n1. f3 e5 2. g4 Qh4# 0-1';

// Imports, errors, persistence, replay controls, keyboard, flip, PGN download, widths and dark mode.
test("history import and replay", async ({ page, context, base, errors }, testInfo) => {
  // The invalid import (ply 3) is answered with HTTP 422 on purpose.
  errors.allowConsole(/status of 422 .*\(\S+\/api\/v1\/history\/import\)$/);
  await register(context.request, base, "history");
  await page.goto("/history");
  await page.getByRole("heading", { name: "No games here yet" }).waitFor();
  await page.getByRole("link", { name: "Import PGN", exact: true }).click();
  await page.getByLabel("Or paste PGN").fill("1. e4 e5 2. e4 *");
  await page.getByRole("button", { name: "Import and replay" }).click();
  await page.getByRole("alert").filter({ hasText: "ply 3" }).waitFor();
  await page.getByLabel("Choose a PGN file").setInputFiles({ name: "mate.pgn", mimeType: "text/plain", buffer: Buffer.from(pgn) });
  await page.waitForFunction(value => (document.querySelector("#pgn-text") as HTMLTextAreaElement | null)?.value === value, pgn);
  expect(await page.getByLabel("Or paste PGN").inputValue()).toBe(pgn);
  await page.getByRole("button", { name: "Import and replay" }).click();
  await page.waitForURL(/\/history\/import\/[0-9a-f-]{36}$/);
  await page.getByRole("heading", { name: "Ada vs Grace" }).waitFor();
  await page.getByRole("button", { name: "Next move", exact: true }).click();
  await page.getByRole("button", { name: "f3, White pawn", exact: true }).waitFor();
  await page.getByRole("button", { name: "Last position" }).click();
  await page.getByRole("button", { name: "h4, Black queen", exact: true }).waitFor();
  await page.getByRole("button", { name: "Back one move", exact: true }).click();
  await page.getByRole("button", { name: "d8, Black queen", exact: true }).waitFor();
  await page.getByRole("button", { name: "Go to move 2... Qh4#" }).click();
  await page.getByRole("button", { name: "Back one move", exact: true }).focus();
  await page.keyboard.press("Home");
  await page.getByRole("status").filter({ hasText: "Starting position" }).waitFor();
  // Keep using the keyboard when an endpoint disables the focused control.
  for (const [key, square] of [
    ["End", "h4, Black queen"],
    ["ArrowLeft", "d8, Black queen"],
    ["ArrowRight", "h4, Black queen"],
    ["ArrowLeft", "d8, Black queen"],
    ["ArrowLeft", "g2, White pawn"],
    ["ArrowLeft", "e7, Black pawn"],
    ["ArrowLeft", "f2, White pawn"],
    ["ArrowRight", "f3, White pawn"],
    ["End", "h4, Black queen"],
  ] as const) {
    await page.keyboard.press(key);
    await page.getByRole("button", { name: square, exact: true }).waitFor({ timeout: 3000 });
  }
  await page.getByRole("button", { name: "Flip board" }).click();
  expect(await page.locator(".chessboard button").first().getAttribute("data-square")).toBe("h1");

  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download PGN" }).click();
  const file = await downloaded;
  const text = await readFile(await file.path(), "utf8");
  expect(text.endsWith("1. f3 e5 2. g4 Qh4# 0-1\n"), "downloaded PGN ends with the moves").toBe(true);

  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844], [320, 720], [844, 390], [667, 375], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => { window.scrollTo(0, 0); });
    await expectNoHorizontalOverflow(page, `overflow at ${width}`);
    const controls = await page.getByRole("group", { name: "Replay controls" }).boundingBox();
    if (!controls) throw new Error(`missing replay controls at ${width}x${height}`);
    if (height >= 720) expect(controls.y + controls.height <= height, `replay controls below fold at ${width}`).toBe(true);
    const board = await page.getByRole("group", { name: "Chessboard" }).boundingBox();
    expect(Boolean(board && board.width >= 240), `unusable board at ${width}x${height}`).toBe(true);
    const buttons = await page.getByRole("group", { name: "Replay controls" }).getByRole("button").all();
    for (const button of buttons) {
      const box = await button.boundingBox();
      expect(Boolean(box && box.width >= 44 && box.height >= 42), `unusable control at ${width}x${height}`).toBe(true);
    }
    if (reviewScreenshots) await screenshot(page, testInfo, `replay-${width}`);
  }

  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("link", { name: "Back to your games" }).click();
  await page.getByRole("link", { name: "Replay Ada versus Grace" }).waitFor();
  await page.reload();
  await page.getByRole("link", { name: "Replay Ada versus Grace" }).waitFor();
  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole("link", { name: "Import PGN", exact: true }).click();
  await page.getByLabel("Or paste PGN").fill(`[WhiteElo "${"9".repeat(256)}"]\n${pgn}`);
  await page.getByRole("button", { name: "Import and replay" }).click();
  await page.getByRole("heading", { name: "Ada vs Grace" }).waitFor();
  await expectNoHorizontalOverflow(page, "256-character WhiteElo tag caused replay overflow at 320px");
});
