import { expect, expectNoHorizontalOverflow, register, reviewScreenshots, screenshot, tabTo, test } from "./support/fixtures";

// One account plays the computer twice (Easy as White on desktop/light, Hard as Black on
// phone/dark): keyboard-only setup and moves, untimed replies, reload and responsive layouts.
test.use({ reducedMotion: "reduce" });

test("computer games by keyboard", async ({ page, context, base }, testInfo) => {
  const board = page.getByRole("group", { name: "Chessboard" });
  const moves = page.getByRole("list", { name: "Move history" }).getByRole("listitem");
  // Forward-only Tab, at most 24 presses: the setup controls must be early in tab order.
  const tab = (target: Parameters<typeof tabTo>[1]) => tabTo(page, target, { max: 24, bidirectional: false });

  async function layout(stage: string, scheme: string) {
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const { width, height } = page.viewportSize()!;
    await expectNoHorizontalOverflow(page, `${stage} overflows at ${width}×${height} in ${scheme}`);
    if (stage === "game") {
      const bounds = await board.boundingBox();
      expect(Boolean(bounds && bounds.width >= 240 && Math.abs(bounds.width - bounds.height) < 2),
        `Unusable board at ${width}×${height}`).toBe(true);
    }
    if (reviewScreenshots) await screenshot(page, testInfo, `${stage}-${scheme}-${width}x${height}`);
  }

  async function start(white: boolean, scheme: string) {
    await page.goto("/play");
    await page.getByRole("button", { name: "Find opponent" }).waitFor();
    await tab(page.getByRole("link", { name: /play computer/i }));
    await page.keyboard.press("Enter");
    await page.waitForURL(`${base}/games`);
    const difficulty = page.getByRole("combobox", { name: "Difficulty" });
    const color = page.getByRole("combobox", { name: "Play as" });
    // macOS Chromium ignores Home/End on a closed native <select>, so set values directly after the focus check.
    await tab(difficulty);
    await difficulty.selectOption(white ? "1" : "3");
    expect(await difficulty.inputValue()).toBe(white ? "1" : "3");
    expect(await difficulty.evaluate(el => el === document.activeElement), "Difficulty lost focus").toBe(true);
    await tab(color);
    await color.selectOption(white ? "w" : "b");
    expect(await color.inputValue()).toBe(white ? "w" : "b");
    expect(await color.evaluate(el => el === document.activeElement), "Play as lost focus").toBe(true);
    await tab(page.getByRole("button", { name: "Play computer", exact: true }));
    await layout("setup", scheme);
    const created = page.waitForResponse(`${base}/api/v1/games/computer`);
    await page.keyboard.press("Enter");
    const response = await created;
    expect(response.status()).toBe(201);
    expect(response.request().postDataJSON()).toEqual({ level: white ? 1 : 3, color: white ? "w" : "b" });
    await page.waitForURL(`${base}/games/${(await response.json()).id}`);
  }

  async function humanTurn(white: boolean, plies: number) {
    const side = white ? "White" : "Black";
    await page.getByText("Connected", { exact: true }).waitFor();
    if (plies) await moves.nth(plies - 1).waitFor();
    await page.getByRole("heading", { name: `${side} to move` }).waitFor();
    await page.getByText(`You · ${side}`, { exact: true }).waitFor();
    await page.getByText("Computer", { exact: true }).waitFor();
    await page.getByText(white ? "Easy" : "Hard", { exact: true }).waitFor();
    await page.getByText(/Unrated.*(no clock|untimed)/i).waitFor();
    expect(await page.getByRole("timer").count()).toBe(0);
    expect(await moves.count()).toBe(plies);
    expect(await board.locator("[data-square]").first().getAttribute("data-square")).toBe(white ? "a8" : "h1");
    expect(await board.locator('[aria-disabled="true"]').count()).toBe(0);
  }

  async function pawnMove(white: boolean) {
    // The board has one tab stop. Follow its actual rank, including on the flipped board.
    await tab(board.locator('[tabindex="0"]'));
    const focused = board.locator(":focus");
    const square = (await focused.getAttribute("data-square"))!;
    const fileSteps = "e".charCodeAt(0) - square.charCodeAt(0);
    const rankSteps = (white ? 2 : 7) - Number(square[1]);
    for (let i = 0; i < Math.abs(fileSteps); i++) {
      await page.keyboard.press((fileSteps > 0) === white ? "ArrowRight" : "ArrowLeft");
    }
    for (let i = 0; i < Math.abs(rankSteps); i++) {
      await page.keyboard.press((rankSteps > 0) === white ? "ArrowUp" : "ArrowDown");
    }
    expect(await focused.getAttribute("data-square")).toBe(white ? "e2" : "e7");
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    expect(await focused.getAttribute("aria-label")).toBe(`${white ? "e4" : "e5"}, empty, legal destination`);
    await page.keyboard.press("Enter");
  }

  async function snapshot() {
    const squares = await board.locator("[data-square]").evaluateAll(nodes => nodes.map(n => n.ariaLabel));
    expect(squares.length).toBe(64);
    return { squares, moves: await moves.allTextContents() };
  }

  await register(context.request, base, "cpu");
  for (const white of [true, false]) {
    const scheme = white ? "light" : "dark";
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize(white ? { width: 1440, height: 900 } : { width: 320, height: 568 });
    await start(white, scheme);
    await humanTurn(white, white ? 0 : 1);
    await pawnMove(white);
    await humanTurn(white, white ? 2 : 3);
    const played = await snapshot();
    expect(played.moves[white ? 0 : 1]).toBe(white ? "White: e4" : "Black: e5");
    expect(played.moves.at(-1)).toMatch(white ? /^Black: \S+/ : /^White: \S+/);
    await page.reload();
    await humanTurn(white, played.moves.length);
    expect(await snapshot()).toEqual(played);
    for (const [width, height] of [[1440, 900], [390, 844], [320, 568], [844, 390]] as const) {
      await page.setViewportSize({ width, height });
      await layout("game", scheme);
    }
  }
});
