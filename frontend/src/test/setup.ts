import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { format } from "node:util";
import { afterEach } from "vitest";

// Testing Library only sets this itself when the runner exposes globals (vitest `globals: true`); without it React
// warns that every act() call runs outside a test environment and stays silent about updates outside act().
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// React's act() warnings are still printed, and also fail the test, so a missed await cannot slip back in.
const actWarnings: string[] = [];
const consoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  const message = format(...args);
  if (/\bact\(/.test(message)) actWarnings.push(message.split("\n")[0] ?? message);
  consoleError(...args);
};

afterEach(() => {
  cleanup();
  const warnings = actWarnings.splice(0);
  if (warnings.length) throw new Error(`React act() warning:\n${warnings.join("\n")}`);
});
