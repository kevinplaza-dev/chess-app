import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // A small font subset would otherwise be inlined as a data: URL, which font-src 'self' blocks.
  build: { assetsInlineLimit: (file) => file.endsWith(".woff2") ? false : undefined },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.API_PROXY_TARGET ?? "http://127.0.0.1:8000",
        changeOrigin: false,
        ws: true,
      },
    },
  },
  test: {
    environment: "jsdom",
    // e2e/*.spec.ts are Playwright browser tests (npm run e2e), not Vitest files.
    exclude: [...configDefaults.exclude, "e2e/**"],
    setupFiles: ["./src/test/setup.ts"],
    restoreMocks: true,
    unstubGlobals: true,
    clearMocks: true,
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/test/**", "src/main.tsx", "src/vite-env.d.ts"],
      reporter: ["text", "html", "json-summary"],
      // About 1 point under the measured coverage (Phase 13: 99.8 / 96.4 / 97.8 / 98.4).
      thresholds: { lines: 98, branches: 95, functions: 96, statements: 97 },
    },
  },
});
