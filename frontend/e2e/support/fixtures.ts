import { randomBytes } from "node:crypto";
import {
  test as base,
  expect,
  type APIRequestContext,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

export { expect };

export interface Account {
  username: string;
  /** Access token from the register response, for direct API calls. */
  token: string;
}

/**
 * Page errors and console errors from every page of every context a test opens.
 * The fixture fails the test at teardown if any were recorded, unless the console
 * message matches a pattern the test declared with `allowConsole`.
 */
export class ErrorLog {
  readonly messages: string[] = [];
  // The app ships no favicon.ico; Chromium's automatic request for it is not an app error.
  private readonly allowed: RegExp[] = [/status of 404 .*\(\S+\/favicon\.ico\)$/];

  /** Expected console errors, matched against "<text> (<source url>)". */
  allowConsole(...patterns: RegExp[]): void {
    this.allowed.push(...patterns);
  }

  watch(context: BrowserContext, role?: string): void {
    const prefix = role ? `${role}: ` : "";
    const attach = (page: Page) => {
      page.on("pageerror", error => this.messages.push(`${prefix}${error.message}`));
      page.on("console", message => {
        if (message.type() !== "error") return;
        const where = message.location().url;
        const line = `${message.text()}${where ? ` (${where})` : ""}`;
        if (this.allowed.some(pattern => pattern.test(line))) return;
        this.messages.push(`${prefix}console: ${line}`);
      });
    };
    context.pages().forEach(attach);
    context.on("page", attach);
  }
}

interface Fixtures {
  errors: ErrorLog;
  /** A new browser context (closed after the test) whose pages report errors to `errors`. */
  newContext: (options?: BrowserContextOptions & { role?: string }) => Promise<BrowserContext>;
  /** The suite's origin, e.g. http://127.0.0.1:5180. */
  base: string;
}

export const test = base.extend<Fixtures>({
  errors: async ({}, use) => {
    const log = new ErrorLog();
    await use(log);
    expect(log.messages, "page errors or console errors").toEqual([]);
  },
  base: async ({ baseURL }, use) => {
    if (!baseURL) throw new Error("baseURL is not configured");
    await use(new URL(baseURL).origin);
  },
  context: async ({ context, errors }, use) => {
    errors.watch(context);
    await use(context);
  },
  newContext: async ({ browser, baseURL, errors }, use) => {
    const opened: BrowserContext[] = [];
    await use(async ({ role, ...options } = {}) => {
      const context = await browser.newContext({ ...(baseURL ? { baseURL } : {}), ...options });
      errors.watch(context, role);
      opened.push(context);
      return context;
    });
    await Promise.all(opened.map(context => context.close()));
  },
});

/** A username that fits the server's 3–24 character [a-z0-9_] rule and never repeats. */
export function uniqueName(prefix: string): string {
  const bytes = Math.max(3, Math.min(8, Math.floor((24 - prefix.length - 1) / 2)));
  return `${prefix}_${randomBytes(bytes).toString("hex")}`;
}

/**
 * Registers a disposable account through the API. Pass a BrowserContext's `request`
 * so the refresh cookie lands in that context and its pages are signed in.
 */
export async function register(
  request: APIRequestContext,
  base: string,
  prefix: string,
  options: { username?: string; password?: string } = {},
): Promise<Account> {
  const csrf = await request.get(`${base}/api/v1/auth/csrf`, { maxRedirects: 0 }).catch(() => {
    throw new Error(`Could not reach the authentication service at ${base}. Is the e2e stack up?`);
  });
  expect(csrf.status(), "CSRF setup failed").toBe(200);
  const username = options.username ?? uniqueName(prefix);
  const response = await request.post(`${base}/api/v1/auth/register`, {
    maxRedirects: 0,
    headers: { Origin: base, "X-CSRF-Token": (await csrf.json()).csrf_token },
    data: {
      username,
      email: `${username}@example.com`,
      password: options.password ?? randomBytes(24).toString("base64url"),
    },
  });
  expect(response.status(), `Registration failed: ${await response.text()}`).toBe(201);
  return { username, token: (await response.json()).access_token };
}

/** Polls `check` every 200 ms until it is true, or fails with `message`. */
export async function until(check: () => Promise<boolean> | boolean, message: string, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(message);
}

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The page never scrolls sideways. */
export async function expectNoHorizontalOverflow(page: Page, message: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), message).toBe(true);
}

/**
 * Presses Tab until `locator` has keyboard focus (`:focus-visible`), or fails.
 * By default it tabs backwards (Shift+Tab) when the current focus is after the target.
 */
export async function tabTo(
  page: Page,
  locator: Locator,
  { max = 60, bidirectional = true }: { max?: number; bidirectional?: boolean } = {},
): Promise<void> {
  await locator.waitFor();
  const backwards = bidirectional && await locator.evaluate(el =>
    Boolean(document.activeElement && document.activeElement !== document.body
      && (el.compareDocumentPosition(document.activeElement) & Node.DOCUMENT_POSITION_FOLLOWING)));
  for (let i = 0; i < max; i++) {
    if (await locator.evaluate(el => el === document.activeElement && el.matches(":focus-visible"))) return;
    await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
  }
  throw new Error(`Unreachable by keyboard: ${locator}`);
}

/** Optional review screenshots (E2E_SCREENSHOTS=1), saved in the test's folder under test-results/. */
export const reviewScreenshots = process.env.E2E_SCREENSHOTS === "1";

export async function screenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
  options: Parameters<Page["screenshot"]>[0] = {},
): Promise<void> {
  await page.screenshot({ fullPage: true, ...options, path: testInfo.outputPath(`${name}.png`) });
}
