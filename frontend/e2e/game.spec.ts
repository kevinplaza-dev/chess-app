import { expect, expectNoHorizontalOverflow, test } from "./support/fixtures";
import { connected, createRoom, move } from "./support/game";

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
  for (const [width, height] of [[1280, 720], [390, 844], [320, 720]] as const) {
    await white.setViewportSize({ width, height });
    await expectNoHorizontalOverflow(white, `overflow at ${width}x${height}`);
  }
});
