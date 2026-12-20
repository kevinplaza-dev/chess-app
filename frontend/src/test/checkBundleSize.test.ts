import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// scripts/check-bundle-size.mjs runs in CI after `vite build`; random bytes barely compress, so size ≈ gzip size.
const dirs: string[] = [];
function check(chunks: Record<string, number>, entry = "index-a.js") {
  const dist = mkdtempSync(join(tmpdir(), "bundle-size-"));
  dirs.push(dist);
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "index.html"), `<script type="module" crossorigin src="/assets/${entry}"></script>`);
  for (const [name, size] of Object.entries(chunks)) writeFileSync(join(dist, "assets", name), randomBytes(size));
  return spawnSync(process.execPath, [resolve("scripts/check-bundle-size.mjs"), dist], { encoding: "utf8" });
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("check-bundle-size.mjs", () => {
  it("passes when the entry and lazy chunks are within budget", () => {
    const run = check({ "index-a.js": 130_000, "Piece-b.js": 24_000 });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^ok {3}entry index-a\.js/m);
  });
  it("fails when the entry chunk is over its budget", () => {
    const run = check({ "index-a.js": 141_000, "Piece-b.js": 1_000 });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/^OVER entry index-a\.js/m);
  });
  it("fails when a lazy chunk is over its budget even if the entry is small", () => {
    const run = check({ "index-a.js": 1_000, "Piece-b.js": 26_000 });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/^OVER chunk Piece-b\.js/m);
  });
  it("fails loudly when index.html names no entry script", () => {
    const run = check({ "index-a.js": 1_000 }, "");
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/no module entry script/);
  });
});
