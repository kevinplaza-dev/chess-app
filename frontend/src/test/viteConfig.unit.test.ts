// @vitest-environment node
import { expect, it } from "vitest";
import viteConfig from "../../vite.config";

it("never inlines fonts as data: URLs, which font-src 'self' blocks", () => {
  const limit = viteConfig.build?.assetsInlineLimit;
  if (typeof limit !== "function") throw new Error("assetsInlineLimit must decide per file");
  expect(limit("/app/node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-ext-wght-normal.woff2", Buffer.alloc(3000))).toBe(false);
  expect(limit("/app/src/assets/pieces/bold/wK.svg", Buffer.alloc(3000))).toBeUndefined();
});
