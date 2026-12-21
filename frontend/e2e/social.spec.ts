import type { Page } from "@playwright/test";
import { activate, checkLayouts, expect, sleep, tabTo, test } from "./support/fixtures";
import { button, connected, createRoom, gamePath, move, square, text } from "./support/game";

// Three accounts (White, Black, spectator) and three private games: watch link, spectator,
// chat masking, draw decline, resignation, rematch, two-tab presence, keyboard chat/draw/resign,
// layouts at three sizes in light and dark.

// Any word on the server's mask list works; override it if the list changes.
const masked = process.env.SMOKE_MASKED_WORD ?? "fuck";
const sizes = [[320, 568], [375, 812], [1280, 800]] as const;

test("social play: watch links, chat, draws, rematch and presence", async ({ base, players }, testInfo) => {
  // 1. Three accounts; White creates a 3+2 private room; both connect and move.
  const all = await players({ white: "w", black: "b", spectator: "s" }, { reducedMotion: "reduce" });
  await all.white.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const [white, black, spectator] = [all.white.page, all.black.page, all.spectator.page];
  const names = { white: all.white.account.username, black: all.black.account.username };
  const blackContext = all.black.context;

  const chatLog = (page: Page) => page.getByRole("log", { name: "Chat messages" });
  const shows = (page: Page, name: string, piece: string) =>
    expect(square(page, name), `${piece} never appeared on ${name}`).toHaveAttribute("aria-label", new RegExp(`^${name}, ${piece}`));
  const layout = (page: Page, stage: string) => checkLayouts(page, testInfo, stage, sizes);

  async function sendChat(page: Page, message: string) {
    await page.getByLabel("Message", { exact: true }).fill(message);
    await button(page, "Send").click();
  }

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
  await expect(linkInput, "Watch link never filled in").not.toHaveValue("");
  const link = await linkInput.inputValue();
  expect(link.slice(0, link.indexOf("#"))).toBe(`${base}/watch/${gameId}`);
  expect(link.slice(link.indexOf("#"))).toMatch(/^#k=[A-Za-z0-9_-]{43}$/);
  await expect(linkInput).toHaveAttribute("readonly", "");
  await button(white, "Copy").click();
  await white.getByRole("status").filter({ hasText: /^(Link copied|Couldn’t copy\. Select the link and copy it\.)$/ }).waitFor();
  await button(white, "New link").waitFor();

  await spectator.goto(link);
  await spectator.getByRole("heading", { name: `Watching ${names.white} vs ${names.black}` }).waitFor();
  expect(await spectator.evaluate(() => location.hash)).toBe("");
  expect(new URL(spectator.url()).pathname).toBe(`/watch/${gameId}`);
  const watchSquares = spectator.getByRole("group", { name: "Chessboard" }).locator("[data-square]");
  await expect(watchSquares).toHaveCount(64);
  expect(new Set(await watchSquares.evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-disabled")))))
    .toEqual(new Set(["true"]));
  await expect(spectator.locator("#replay-help")).toHaveCount(1);
  for (const name of ["Offer draw", "Resign", "Send"]) await expect(button(spectator, name)).toHaveCount(0);
  await expect(chatLog(spectator)).toHaveCount(0);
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
  await expect(spectator.getByText("Good luck, have fun")).toHaveCount(0);

  // 4. Draw offer declined, re-enabled after both move, then White resigns.
  await button(white, "Offer draw").click();
  await text(white, "Draw offer sent").waitFor();
  await text(black, `${names.white} offers a draw`).waitFor();
  await button(black, "Decline draw").click();
  await text(white, "Draw declined").waitFor();
  const offer = button(white, "Offer draw");
  await expect(offer, "Offer draw stayed enabled after a decline").toBeDisabled();
  await move(white, black, "d2", "d4", "Black");
  expect(await offer.isDisabled(), "Offer draw re-enabled before both players moved").toBe(true);
  await move(black, white, "e5", "d4", "White");
  await expect(offer, "Offer draw stayed disabled after both players moved").toBeEnabled();
  await button(white, "Resign").click();
  await expect(button(white, "Keep playing"), "Keep playing is not focused").toBeFocused();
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
  await expect(black.getByRole("group", { name: "Chessboard" }).locator("[data-square]").first())
    .toHaveAttribute("data-square", "a8");
  await text(spectator, "Black wins by resignation").waitFor();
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
  await activate(white, button(white, "Send"));
  await chatLog(keyboardBlack).getByText(draft).waitFor();
  await expect(white.getByLabel("Message", { exact: true })).toHaveValue("");
  await tabTo(keyboardBlack, chatLog(keyboardBlack));
  await tabTo(keyboardBlack, keyboardBlack.getByLabel("Message", { exact: true }));
  await keyboardBlack.keyboard.type("Reply by keyboard");
  await activate(keyboardBlack, button(keyboardBlack, "Send"));
  await chatLog(white).getByText("Reply by keyboard").waitFor();

  await activate(white, button(white, "Offer draw"));
  await text(keyboardBlack, `${names.white} offers a draw`).waitFor();
  await activate(keyboardBlack, button(keyboardBlack, "Decline draw"));
  await text(white, "Draw declined").waitFor();
  await layout(white, "white-active");
  await layout(keyboardBlack, "black-active");

  await activate(white, button(white, "Resign"));
  await expect(button(white, "Keep playing"), "Keep playing is not focused").toBeFocused();
  await white.keyboard.press("Escape");
  await button(white, "Confirm resignation").waitFor({ state: "hidden" });
  await activate(white, button(white, "Resign"));
  await expect(button(white, "Keep playing"), "Keep playing is not focused").toBeFocused();
  await activate(white, button(white, "Confirm resignation"));
  for (const page of [white, keyboardBlack]) await text(page, "Black wins by resignation").waitFor();

  await layout(white, "white-ended");
  await layout(keyboardBlack, "black-ended");
  await layout(spectator, "watch-ended");
});
