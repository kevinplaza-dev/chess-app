import { expect, expectNoHorizontalOverflow, screenshot, test } from "./support/fixtures";

// Practice board (no account): responsive fit, clicks, drag, keyboard, flip, undo,
// promotion, castling, en passant, checkmate and dark mode.
test("practice board", async ({ page, errors }, testInfo) => {
  // Signed out: the app's session probe is answered 401 by design.
  errors.allowConsole(/status of 401 .*\(\S+\/api\/v1\/auth\/refresh\)$/);
  const square = (name: string) => page.locator(`[data-square="${name}"]`);
  const waitTurn = (color: string) => page.getByRole("heading", { name: `${color} to move`, exact: true }).waitFor();
  async function move(from: string, to: string) {
    await square(from).click();
    await square(to).click();
  }
  async function load(fen: string) {
    await page.locator("details").evaluate(node => { (node as HTMLDetailsElement).open = true; });
    await page.getByLabel("FEN position").fill(fen);
    await page.getByRole("button", { name: "Load position", exact: true }).click();
    await page.waitForFunction(() =>
      !document.querySelector('[aria-label="Chessboard"]')?.getAttribute("aria-busy")?.includes("true"));
  }
  const label = async (name: string) => (await square(name).getAttribute("aria-label")) ?? "";

  await page.goto("/practice");
  await waitTurn("White");
  for (const [width, height] of [[1470, 830], [1366, 657], [1280, 720], [1920, 1080]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    const bounds = await page.locator(".board-column").boundingBox();
    expect(Boolean(bounds && bounds.y >= 0 && bounds.y + bounds.height <= height),
      `Board and both player strips must fit ${width}x${height}: ${JSON.stringify(bounds)}`).toBe(true);
  }
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expectNoHorizontalOverflow(page, `Overflow at ${width}`);
    expect(await page.locator("[data-square]").count()).toBe(64);
  }
  await screenshot(page, testInfo, "board-desktop");

  await move("e2", "e4");
  await waitTurn("Black");
  expect(await label("e4")).toMatch(/White pawn/);
  await page.getByRole("button", { name: "Undo move" }).click();
  await waitTurn("White");

  // Real browser pointer capture and hit testing.
  const source = await square("e2").boundingBox();
  const target = await square("e4").boundingBox();
  if (!source || !target) throw new Error("Squares e2/e4 have no layout box");
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
  await waitTurn("Black");
  await page.getByRole("button", { name: "Flip board" }).click();
  expect(await page.locator("[data-square]").first().getAttribute("data-square")).toBe("h1");
  await page.getByRole("button", { name: "Reset board" }).click();
  await waitTurn("White");
  await page.getByRole("button", { name: "Flip board" }).click();
  await square("e2").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await waitTurn("Black");

  await load("4k3/P7/8/8/8/8/8/4K3 w - - 0 1");
  await move("a7", "a8");
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "knight", exact: true }).click();
  await page.getByRole("heading", { name: "Draw — insufficient material", exact: true }).waitFor();
  expect(await label("a8")).toMatch(/White knight/);
  await load("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  await move("e1", "g1");
  await waitTurn("Black");
  expect(await label("f1")).toMatch(/White rook/);
  await load("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
  await move("e5", "d6");
  await waitTurn("Black");
  expect(await label("d5")).toMatch(/empty/);

  await page.getByRole("button", { name: "Reset board" }).click();
  await waitTurn("White");
  await move("f2", "f3");
  await waitTurn("Black");
  await move("e7", "e5");
  await waitTurn("White");
  await move("g2", "g4");
  await waitTurn("Black");
  await move("d8", "h4");
  await page.getByRole("heading", { name: "Checkmate — Black wins", exact: true }).waitFor();
  expect(await label("e1")).toMatch(/in check/);

  await page.setViewportSize({ width: 390, height: 844 });
  await square("e1").scrollIntoViewIfNeeded();
  for (const locator of [
    page.getByRole("heading", { name: "Checkmate — Black wins" }),
    page.getByRole("button", { name: "Undo move" }),
  ]) {
    const bounds = await locator.boundingBox();
    expect(Boolean(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 844),
      "Mobile status and Undo stay visible").toBe(true);
  }
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await screenshot(page, testInfo, "board-mobile");
});
