import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, expectNoHorizontalOverflow, register, test } from "./support/fixtures";
import { button, connected, createRoom, heading, move, text } from "./support/game";

// Two accounts in a timed private room: two clocks, moves, reload, offline reconnect, widths.
test("timed room between two accounts", async ({ players }) => {
  const { white: w, black: b } = await players({ white: "white", black: "black" });
  const [white, black] = [w.page, b.page];

  const room = await createRoom(white, b.account.username);
  await white.getByRole("timer", { name: "White time remaining" }).waitFor();
  await white.getByRole("timer", { name: "Black time remaining" }).waitFor();
  await black.goto(room);
  await connected(black);
  await white.getByText(b.account.username, { exact: true }).waitFor();
  await white.getByRole("timer", { name: "First move deadline" }).waitFor();

  await move(white, black, "e2", "e4", "Black");
  await move(black, white, "e7", "e5", "White");
  await white.getByRole("timer", { name: "First move deadline" }).waitFor({ state: "hidden" });
  await white.reload();
  await connected(white);
  await expect(white.getByRole("list", { name: "Move history" }).locator("li")).toHaveCount(2);

  await w.context.setOffline(true);
  await white.getByText("Reconnecting…", { exact: true }).waitFor({ timeout: 60_000 });
  await w.context.setOffline(false);
  await connected(white);
  await move(white, black, "g1", "f3", "Black");
  // The board leads: both player strips and their clocks stay inside common laptop viewports.
  for (const [width, height] of [[1470, 830], [1366, 657], [1280, 720], [1920, 1080]] as const) {
    await white.setViewportSize({ width, height });
    await white.evaluate(() => window.scrollTo(0, 0));
    const bounds = await white.locator(".board-column").boundingBox();
    expect(Boolean(bounds && bounds.y >= 0 && bounds.y + bounds.height <= height),
      `Board and both player strips must fit ${width}x${height}: ${JSON.stringify(bounds)}`).toBe(true);
  }
  // Portrait tablets stack: the board takes the page width instead of sharing it with the sidebar, giving up
  // only what it takes to keep the action row (Offer draw, Resign) in view under both strips at 768x1024.
  for (const [width, height, share] of [[768, 1024, 0.85], [820, 1180, 0.95], [1024, 1366, 0.95]] as const) {
    await white.setViewportSize({ width, height });
    await white.evaluate(() => window.scrollTo(0, 0));
    const page = await white.locator(".game-room").boundingBox();
    const board = await white.locator(".chessboard").boundingBox();
    const column = await white.locator(".board-column").boundingBox();
    const actions = await white.getByRole("group", { name: "Game actions" }).boundingBox();
    expect(board && page && board.width >= page.width * share,
      `Board should fill the page width at ${width}x${height}: ${JSON.stringify({ board, page })}`).toBe(true);
    expect(Boolean(column && column.y >= 0 && column.y + column.height <= height),
      `Board and both player strips must fit ${width}x${height}: ${JSON.stringify(column)}`).toBe(true);
    expect(Boolean(actions && actions.y + actions.height <= height),
      `Game actions must be in view at ${width}x${height}: ${JSON.stringify(actions)}`).toBe(true);
  }
  for (const [width, height] of [[1280, 720], [390, 844], [320, 720], [768, 1024]] as const) {
    await white.setViewportSize({ width, height });
    await expectNoHorizontalOverflow(white, `overflow at ${width}x${height}`);
  }
});

/** Opens `room` signed out, follows the page's Sign in link and signs in through the form. */
async function signInFromRoom(page: Page, room: string, email: string, password: string) {
  await page.goto(room);
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).click();
  await heading(page, "Sign in").waitFor();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await button(page, "Sign in").click();
  await page.waitForURL(room);
}

// The invited opponent opens the shared room link signed out, signs in and lands in that room.
test("a signed-out invitee lands in the room after signing in", async ({ players, newContext, request, base }) => {
  const { host } = await players({ host: "host" });
  const invitee = await register(request, base, "invitee");
  const room = await createRoom(host.page, invitee.username);
  const page = await (await newContext({ role: "invitee" })).newPage();
  await signInFromRoom(page, room, invitee.email, invitee.password);
  await connected(page);
  await text(page, "You · Black").waitFor();
  await host.page.getByText(invitee.username, { exact: true }).waitFor();
});

// Registering from a room link keeps the destination: the new account is not a player there,
// so it sees the room's unavailable state, not the homepage.
test("registering from a room link returns to that room", async ({ players, newContext, base }) => {
  const { host, invited } = await players({ host: "host", invited: "invited" });
  const room = await createRoom(host.page, invited.account.username);
  const page = await (await newContext({ role: "newcomer" })).newPage();
  await page.goto(room);
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("main").getByRole("link", { name: "Create account" }).click();
  await heading(page, "Create account").waitFor();
  const username = `new_${randomBytes(6).toString("hex")}`;
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Email address").fill(`${username}@example.com`);
  await page.getByLabel("Password", { exact: true }).fill("a long enough passphrase for e2e");
  await button(page, "Create account").click();
  await page.waitForURL(room);
  expect(new URL(page.url()).origin).toBe(base);
  await heading(page, "Game not found").waitFor();
  await expect(page.getByRole("main").getByRole("link", { name: "New game" })).toBeVisible();
});

// FIRST_MOVE_WINDOW is a fixed 30 s with no test hook, so this waits it out: White never moves,
// the sweeper aborts the room, and the invitee signing in afterwards sees the aborted copy.
test("an invitee signing in after the first-move window sees the aborted room", async ({ players, newContext, request, base }) => {
  test.slow();
  const { host } = await players({ host: "host" });
  const invitee = await register(request, base, "late");
  const room = await createRoom(host.page, invitee.username);
  await host.page.getByRole("heading", { name: "Game aborted. No result, no rating change" }).waitFor({ timeout: 45_000 });
  const page = await (await newContext({ role: "invitee" })).newPage();
  await signInFromRoom(page, room, invitee.email, invitee.password);
  await page.getByRole("heading", { name: "Game aborted. No result, no rating change" }).waitFor();
  await expect(button(page, "Resign")).toHaveCount(0);
});
