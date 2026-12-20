import { activate, checkLayouts, expect, register, tabTo, test } from "./support/fixtures";

// One account plays the computer twice (Easy as White on desktop/light, Hard as Black on
// phone/dark): keyboard-only setup and moves, untimed replies, reload and responsive layouts.
test.use({ reducedMotion: "reduce" });

test("computer games by keyboard", async ({ page, context, base }, testInfo) => {
  const board = page.getByRole("group", { name: "Chessboard" });
  const moves = page.getByRole("list", { name: "Move history" }).getByRole("listitem");
  // Forward-only Tab, at most 24 presses: the setup controls must be early in tab order.
  const keys = { max: 24, bidirectional: false };
  const tab = (target: Parameters<typeof tabTo>[1]) => tabTo(page, target, keys);
  async function usableBoard(width: number, height: number) {
    const bounds = await board.boundingBox();
    expect(Boolean(bounds && bounds.width >= 240 && Math.abs(bounds.width - bounds.height) < 2),
      `Unusable board at ${width}×${height}`).toBe(true);
  }

  async function start(white: boolean, scheme: "light" | "dark") {
    await page.goto("/play");
    await page.getByRole("button", { name: "Find opponent" }).waitFor();
    await activate(page, page.getByRole("link", { name: /play the computer/i }), keys);
    await page.waitForURL(`${base}/games`);
    const difficulty = page.getByRole("combobox", { name: "Difficulty" });
    const color = page.getByRole("combobox", { name: "Play as" });
    // macOS Chromium ignores Home/End on a closed native <select>, so set values directly after the focus check.
    await tab(difficulty);
    await difficulty.selectOption(white ? "1" : "3");
    await expect(difficulty).toHaveValue(white ? "1" : "3");
    await expect(difficulty, "Difficulty lost focus").toBeFocused();
    await tab(color);
    await color.selectOption(white ? "w" : "b");
    await expect(color).toHaveValue(white ? "w" : "b");
    await expect(color, "Play as lost focus").toBeFocused();
    await tab(page.getByRole("button", { name: "Start game", exact: true }));
    const { width, height } = page.viewportSize()!;
    await checkLayouts(page, testInfo, "setup", [[width, height]], { schemes: [scheme] });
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
    await expect(page.getByRole("timer")).toHaveCount(0);
    await expect(moves).toHaveCount(plies);
    await expect(board.locator("[data-square]").first()).toHaveAttribute("data-square", white ? "a8" : "h1");
    await expect(board.locator('[aria-disabled="true"]')).toHaveCount(0);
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
    await expect(focused).toHaveAttribute("data-square", white ? "e2" : "e7");
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(focused).toHaveAttribute("aria-label", `${white ? "e4" : "e5"}, empty, legal destination`);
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
    await checkLayouts(page, testInfo, "game", [[1440, 900], [390, 844], [320, 568], [844, 390]],
      { schemes: [scheme], each: usableBoard });
  }
});
