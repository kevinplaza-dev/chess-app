import { defineConfig } from "@playwright/test";

// The browser suite registers accounts and plays games. Point it at the disposable
// e2e stack (`docker compose --profile e2e up -d --build --wait frontend_e2e`),
// never at a shared or deployed server.
const baseURL = new URL(process.env.E2E_BASE_URL ?? "http://127.0.0.1:5180").origin;
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname);
if (!loopback && process.env.E2E_ALLOW_REMOTE !== "1") {
  throw new Error(
    `E2E_BASE_URL=${baseURL} is not a loopback address. The suite creates accounts and games; `
      + "set E2E_ALLOW_REMOTE=1 only for a disposable server you own.",
  );
}

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  // The specs share one server and some check global state (the leaderboard, presence),
  // so they run one at a time. Flakes must be fixed, never retried away.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  // The social spec waits up to 35 s for presence alone; give each spec room.
  timeout: 300_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }], ["github"]]
    : [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL,
    // Same limits as the standalone Playwright library the old smoke scripts used.
    actionTimeout: 30_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
      },
    },
  ],
});
