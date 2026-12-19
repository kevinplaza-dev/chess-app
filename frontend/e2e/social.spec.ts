import type { Page } from "@playwright/test";
import { expect, expectNoHorizontalOverflow, register, reviewScreenshots, screenshot, sleep, tabTo, test, until } from "./support/fixtures";
import { button, connected, gamePath, move, square, text } from "./support/game";

// Three accounts (White, Black, spectator) and three private games: watch link, spectator,
// chat masking, draw decline, resignation, rematch, two-tab presence, keyboard chat/draw/resign,
// layouts at three sizes in light and dark.

// Any word on the server's mask list works; override it if the list changes.
const masked = process.env.SMOKE_MASKED_WORD ?? "fuck";
const sizes = [[320, 568], [375, 812], [1280, 800]] as const;

test("social play: watch links, chat, draws, rematch and presence", async ({ base, newContext }, testInfo) => {
  const roles = ["white", "black", "spectator"] as const;
  const contexts = await Promise.all(roles.map(role => newContext({ role, reducedMotion: "reduce" })));
  const [whiteContext, blackContext, spectatorContext] = contexts;
  if (!whiteContext || !blackContext || !spectatorContext) throw new Error("contexts not created");
  await whiteContext.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const [white, black, spectator] = await Promise.all(contexts.map(context => context.newPage())) as [Page, Page, Page];

  const chatLog = (page: Page) => page.getByRole("log", { name: "Chat messages" });

  async function createRoom(page: Page, opponent: string) {
    await page.goto("/games");
    await page.getByLabel("Opponent’s username").fill(opponent);
    await page.getByLabel("Time control").selectOption("3+2");
    await button(page, "Create game").click();
    await page.waitForURL(url => gamePath.test(url.pathname));
    await connected(page);
    return page.url();
  }

  async function shows(page: Page, name: string, piece: string) {
    await until(async () => Boolean((await square(page, name).getAttribute("aria-label"))?.startsWith(`${name}, ${piece}`)),
      `${piece} never appeared on ${name}`);
  }

  async function focused(locator: ReturnType<typeof button>, message: string) {
    expect(await locator.evaluate(el => el === document.activeElement), message).toBe(true);
  }

  async function sendChat(page: Page, message: string) {
    await page.getByLabel("Message", { exact: true }).fill(message);
    await button(page, "Send").click();
  }

  async function layout(page: Page, stage: string) {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => document.fonts.ready.then(() => {}));
        await expectNoHorizontalOverflow(page, `${stage} overflows at ${width}×${height} in ${scheme}`);
        if (reviewScreenshots) await screenshot(page, testInfo, `${stage}-${scheme}-${width}x${height}`);
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1280, height: 800 });
  }

  // 1. Three accounts; White creates a 3+2 private room; both connect and move.
  const names = {
    white: (await register(whiteContext.request, base, "w")).username,
    black: (await register(blackContext.request, base, "b")).username,
    spectator: (await register(spectatorContext.request, base, "s")).username,
  };
  const firstGame = await createRoom(white, names.black);
  const gameId = new URL(firstGame).pathname.split("/").at(-1);
  await black.goto(firstGame);
  await connected(black);
  await text(white, `${names.black} is online`).waitFor();
  await text(black, `${names.white} is online`).waitFor();
  await move(white, black, "e2", "e4", "Black");
  await move(black, white, "e7", "e5", "White");

  // 2. White shares a watch link; the spectator opens it.
  await white.getByRole("heading", { name: "Spectators" }).scrollIntoViewIfNeeded();
  const created = white.waitForResponse(`${base}/api/v1/games/${gameId}/watch-link`);
  await button(white, "Create watch link").click();
  expect((await created).status()).toBe(201);
  const linkInput = white.getByLabel("Watch link", { exact: true });
  await until(async () => (await linkInput.inputValue()) !== "", "Watch link never filled in");
  const link = await linkInput.inputValue();
  expect(link.slice(0, link.indexOf("#"))).toBe(`${base}/watch/${gameId}`);
  expect(link.slice(link.indexOf("#"))).toMatch(/^#k=[A-Za-z0-9_-]{43}$/);
  expect(await linkInput.getAttribute("readonly")).toBe("");
  await button(white, "Copy").click();
  await white.getByRole("status").filter({ hasText: /^(Link copied|Copy blocked — select the link)$/ }).waitFor();
  await button(white, "New link").waitFor();

  await spectator.goto(link);
  await spectator.getByRole("heading", { name: `Watching ${names.white} vs ${names.black}` }).waitFor();
  expect(await spectator.evaluate(() => location.hash)).toBe("");
  expect(new URL(spectator.url()).pathname).toBe(`/watch/${gameId}`);
  const watchSquares = spectator.getByRole("group", { name: "Chessboard" }).locator("[data-square]");
  expect(await watchSquares.count()).toBe(64);
  expect(new Set(await watchSquares.evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-disabled")))))
    .toEqual(new Set(["true"]));
  expect(await spectator.locator("#replay-help").count()).toBe(1);
  for (const name of ["Offer draw", "Resign", "Send"]) expect(await button(spectator, name).count()).toBe(0);
  expect(await chatLog(spectator).count()).toBe(0);
  await shows(spectator, "e5", "Black pawn");
  await move(white, black, "g1", "f3", "Black");
  await move(black, white, "b8", "c6", "White");
  await shows(spectator, "c6", "Black knight");

  // 3. Chat both ways; the masked word never reaches either log.
  await sendChat(white, "Good luck, have fun");
  await chatLog(black).getByText("Good luck, have fun").waitFor();
  await sendChat(black, `Thanks ${masked} indeed`);
  for (const page of [white, black]) {
    const log = chatLog(page);
    await log.getByText(/Thanks .* indeed/).waitFor();
    const content = (await log.textContent()) ?? "";
    expect(content.toLowerCase().includes(masked.toLowerCase()), "Masked word reached the chat log").toBe(false);
  }
  expect(await spectator.getByText("Good luck, have fun").count()).toBe(0);

  // 4. Draw offer declined, re-enabled after both move, then White resigns.
  await button(white, "Offer draw").click();
  await text(white, "Draw offer sent").waitFor();
  await text(black, `${names.white} offers a draw`).waitFor();
  await button(black, "Decline draw").click();
  await text(white, "Draw declined").waitFor();
  const offer = button(white, "Offer draw");
  await until(() => offer.isDisabled(), "Offer draw stayed enabled after a decline");
  await move(white, black, "d2", "d4", "Black");
  expect(await offer.isDisabled(), "Offer draw re-enabled before both players moved").toBe(true);
  await move(black, white, "e5", "d4", "White");
  await until(() => offer.isEnabled(), "Offer draw stayed disabled after both players moved");
  await button(white, "Resign").click();
  await focused(button(white, "Keep playing"), "Keep playing is not focused");
  await button(white, "Confirm resignation").click();
  for (const page of [white, black, spectator]) await text(page, "Black wins by resignation").waitFor();

  // 5. Rematch with colours swapped; the spectator sees the game end.
  await button(black, "Offer rematch").click();
  await button(white, "Accept rematch").click();
  const firstPath = new URL(firstGame).pathname;
  const rematched = (url: URL) => url.pathname !== firstPath && gamePath.test(url.pathname);
  await Promise.all([white.waitForURL(rematched), black.waitForURL(rematched)]);
  expect(white.url()).toBe(black.url());
  const rematch = white.url();
  await Promise.all([connected(white), connected(black)]);
  await text(black, "You · White").waitFor();
  await text(white, "You · Black").waitFor();
  expect(await black.getByRole("group", { name: "Chessboard" }).locator("[data-square]").first()
    .getAttribute("data-square")).toBe("a8");
  await text(spectator, "Game over").waitFor();
  // Play the first moves so the 30-second first-move abort cannot end the room during the presence checks.
  await move(black, white, "e2", "e4", "Black");
  await move(white, black, "e7", "e5", "White");

  // 6. Presence: a second tab closing keeps Black online; closing the last tab shows Black offline.
  const online = text(white, `${names.black} is online`);
  await online.waitFor();
  const secondTab = await blackContext.newPage();
  await secondTab.goto(rematch);
  await connected(secondTab);
  await secondTab.close();
  for (let i = 0; i < 25; i++) {
    expect(await online.isVisible(), "Black shown offline while another tab is still open").toBe(true);
    await sleep(200);
  }
  await black.close();
  await text(white, `${names.black} is offline`).waitFor({ timeout: 35_000 });

  // 7. Keyboard-only chat, draw and resign in a fresh game; layouts and page errors.
  const keyboardBlack = await blackContext.newPage();
  const thirdGame = await createRoom(white, names.black);
  await keyboardBlack.goto(thirdGame);
  await connected(keyboardBlack);
  await move(white, keyboardBlack, "e2", "e4", "Black");
  await move(keyboardBlack, white, "e7", "e5", "White");

  const draft = "Typed with keys";
  await tabTo(white, white.getByLabel("Message", { exact: true }));
  await white.keyboard.type(draft);
  await text(white, `${200 - [...draft].length} characters left`).waitFor();
  await tabTo(white, button(white, "Send"));
  await white.keyboard.press("Enter");
  await chatLog(keyboardBlack).getByText(draft).waitFor();
  expect(await white.getByLabel("Message", { exact: true }).inputValue()).toBe("");
  await tabTo(keyboardBlack, chatLog(keyboardBlack));
  await tabTo(keyboardBlack, keyboardBlack.getByLabel("Message", { exact: true }));
  await keyboardBlack.keyboard.type("Reply by keyboard");
  await tabTo(keyboardBlack, button(keyboardBlack, "Send"));
  await keyboardBlack.keyboard.press("Enter");
  await chatLog(white).getByText("Reply by keyboard").waitFor();

  await tabTo(white, button(white, "Offer draw"));
  await white.keyboard.press("Enter");
  await text(keyboardBlack, `${names.white} offers a draw`).waitFor();
  await tabTo(keyboardBlack, button(keyboardBlack, "Decline draw"));
  await keyboardBlack.keyboard.press("Enter");
  await text(white, "Draw declined").waitFor();
  await layout(white, "white-active");
  await layout(keyboardBlack, "black-active");

  await tabTo(white, button(white, "Resign"));
  await white.keyboard.press("Enter");
  await focused(button(white, "Keep playing"), "Keep playing is not focused");
  await white.keyboard.press("Escape");
  await button(white, "Confirm resignation").waitFor({ state: "hidden" });
  await tabTo(white, button(white, "Resign"));
  await white.keyboard.press("Enter");
  await focused(button(white, "Keep playing"), "Keep playing is not focused");
  await tabTo(white, button(white, "Confirm resignation"));
  await white.keyboard.press("Enter");
  for (const page of [white, keyboardBlack]) await text(page, "Black wins by resignation").waitFor();

  await layout(white, "white-ended");
  await layout(keyboardBlack, "black-ended");
  await layout(spectator, "watch-ended");
});
