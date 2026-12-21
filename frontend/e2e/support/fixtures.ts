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

interface Account {
  username: string;
  email: string;
  /** The random password, for signing in through the UI. */
  password: string;
  /** Access token from the register response, for direct API calls. */
  token: string;
}

/** A signed-in browser context with one page. */
export interface Player {
  context: BrowserContext;
  page: Page;
  account: Account;
}

/**
 * Page errors, console errors and HTTP 5xx responses from every page of every context a
 * test opens. The fixture fails the test at teardown if any were recorded.
 */
class ErrorLog {
  readonly messages: string[] = [];

  watch(context: BrowserContext, role?: string): void {
    const prefix = role ? `${role}: ` : "";
    const attach = (page: Page) => {
      page.on("pageerror", error => this.messages.push(`${prefix}${error.message}`));
      page.on("console", message => {
        // Chromium logs every HTTP 4xx/5xx response as a console error; the response listener covers 5xx.
        if (message.type() !== "error" || message.text().startsWith("Failed to load resource: the server responded")) return;
        const where = message.location().url;
        this.messages.push(`${prefix}console: ${message.text()}${where ? ` (${where})` : ""}`);
      });
      page.on("response", response => {
        if (response.status() >= 500) this.messages.push(`${prefix}HTTP ${response.status()} ${response.url()}`);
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
  /** One registered player per role, e.g. `players({ white: "w", black: "b" })` (role → username prefix). */
  players: <R extends string>(prefixes: Record<R, string>, options?: BrowserContextOptions) => Promise<Record<R, Player>>;
  /** The suite's origin, e.g. http://127.0.0.1:5180. */
  base: string;
}

export const test = base.extend<Fixtures>({
  errors: async ({}, use) => {
    const log = new ErrorLog();
    await use(log);
    expect(log.messages, "page errors, console errors or HTTP 5xx responses").toEqual([]);
  },
  base: async ({ baseURL }, use) => {
    if (!baseURL) throw new Error("baseURL is not configured");
    await use(new URL(baseURL).origin);
  },
  context: async ({ context, errors }, use) => {
    errors.watch(context);
    await use(context);
  },
  newContext: async ({ browser, base, errors }, use) => {
    const opened: BrowserContext[] = [];
    await use(async ({ role, ...options } = {}) => {
      const context = await browser.newContext({ baseURL: base, ...options });
      errors.watch(context, role);
      opened.push(context);
      return context;
    });
    await Promise.all(opened.map(context => context.close()));
  },
  players: async ({ newContext, base }, use) => {
    await use(async (prefixes, options = {}) => Object.fromEntries(await Promise.all(
      Object.entries<string>(prefixes).map(async ([role, prefix]) => {
        const context = await newContext({ role, ...options });
        const [page, account] = await Promise.all([context.newPage(), register(context.request, base, prefix)]);
        return [role, { context, page, account }];
      }),
    )));
  },
});

/** A username that fits the server's 3–24 character [a-z0-9_] rule and never repeats. */
function uniqueName(prefix: string): string {
  const bytes = Math.max(3, Math.min(8, Math.floor((24 - prefix.length - 1) / 2)));
  return `${prefix}_${randomBytes(bytes).toString("hex")}`;
}

/**
 * Registers a disposable account through the API. Pass a BrowserContext's `request`
 * so the refresh cookie lands in that context and its pages are signed in; pass the
 * test's standalone `request` fixture for an account whose browser context stays signed out.
 */
export async function register(request: APIRequestContext, base: string, prefix: string): Promise<Account> {
  const csrf = await request.get(`${base}/api/v1/auth/csrf`, { maxRedirects: 0 }).catch(() => {
    throw new Error(`Could not reach the authentication service at ${base}. Is the e2e stack up?`);
  });
  expect(csrf.status(), "CSRF setup failed").toBe(200);
  const username = uniqueName(prefix);
  const email = `${username}@example.com`;
  const password = randomBytes(24).toString("base64url");
  const response = await request.post(`${base}/api/v1/auth/register`, {
    maxRedirects: 0,
    headers: { Origin: base, "X-CSRF-Token": (await csrf.json()).csrf_token },
    data: { username, email, password },
  });
  expect(response.status(), `Registration failed: ${await response.text()}`).toBe(201);
  return { username, email, password, token: (await response.json()).access_token };
}

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** `image` (an <img>) has decoded: a broken image still shows its alt text, so `waitFor()` alone passes. */
export async function expectImageLoaded(image: Locator, message: string): Promise<void> {
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth), { message }).toBeGreaterThan(0);
}

/** The page never scrolls sideways. */
export async function expectNoHorizontalOverflow(page: Page, message: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), message).toBe(true);
}

interface TabOptions { max?: number; bidirectional?: boolean }

/**
 * Presses Tab until `locator` has keyboard focus (`:focus-visible`), or fails.
 * By default it tabs backwards (Shift+Tab) when the current focus is after the target.
 */
export async function tabTo(page: Page, locator: Locator, { max = 60, bidirectional = true }: TabOptions = {}): Promise<void> {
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

/** Reaches `locator` by keyboard and presses Enter on it. */
export async function activate(page: Page, locator: Locator, options?: TabOptions): Promise<void> {
  await tabTo(page, locator, options);
  await page.keyboard.press("Enter");
}

/** Review screenshots are opt-in (E2E_SCREENSHOTS=1), saved in the test's folder under test-results/. */
export const reviewScreenshots = process.env.E2E_SCREENSHOTS === "1";

export async function screenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (reviewScreenshots) await page.screenshot({ fullPage: true, path: testInfo.outputPath(`${name}.png`) });
}

type Scheme = "light" | "dark";

/**
 * No horizontal overflow at each size, in each colour scheme (light, then dark, by default).
 * `each` adds a check per size. Leaves the page in the first scheme at the last size.
 */
export async function checkLayouts(
  page: Page,
  testInfo: TestInfo,
  stage: string,
  sizes: readonly (readonly [number, number])[],
  { schemes = ["light", "dark"], each }: { schemes?: readonly [Scheme, ...Scheme[]]; each?: (width: number, height: number) => Promise<void> } = {},
): Promise<void> {
  for (const scheme of schemes) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      await expectNoHorizontalOverflow(page, `${stage} overflows at ${width}×${height} in ${scheme}`);
      await each?.(width, height);
      await screenshot(page, testInfo, `${stage}-${scheme}-${width}x${height}`);
    }
  }
  await page.emulateMedia({ colorScheme: schemes[0] });
}
