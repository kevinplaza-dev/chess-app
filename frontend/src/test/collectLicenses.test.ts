import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// scripts/collect-licenses.mjs runs inside `npm run build`, so the licence file ships with every deployment.
const dirs: string[] = [];
type Pkg = { lock: Record<string, unknown>; files?: Record<string, string> };
function collect(packages: Record<string, Pkg>) {
  const root = mkdtempSync(join(tmpdir(), "collect-licenses-"));
  dirs.push(root);
  const lock: Record<string, unknown> = { "": { name: "app" } };
  for (const [path, { lock: meta, files }] of Object.entries(packages)) {
    lock[path] = meta;
    if (!files) continue;
    mkdirSync(join(root, path), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, path, name), text);
  }
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: lock }));
  mkdirSync(join(root, "dist", "licenses"), { recursive: true });
  writeFileSync(join(root, "dist", "licenses", "pieces-bold.txt"), "Author: neverRare\nLicence: CC BY 4.0\n");
  const run = spawnSync(process.execPath, [resolve("scripts/collect-licenses.mjs"), "dist"], { cwd: root, encoding: "utf8" });
  const out = join(root, "dist", "licenses", "THIRD_PARTY_LICENSES.txt");
  return { run, read: () => readFileSync(out, "utf8") };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const pkg = (name: string, license: string) => JSON.stringify({ name, version: "1.0.0", license });

describe("collect-licenses.mjs", () => {
  it("includes production packages' licence text and piece notices, but not dev packages", () => {
    const { run, read } = collect({
      "node_modules/react": { lock: { version: "1.0.0" }, files: { "package.json": pkg("react", "MIT"), LICENSE: "Copyright (c) Meta" } },
      "node_modules/a/node_modules/b": { lock: { version: "1.0.0" }, files: { "package.json": pkg("b", "ISC"), "LICENSE.md": "ISC text" } },
      "node_modules/vite": { lock: { version: "1.0.0", dev: true }, files: { "package.json": pkg("vite", "MIT"), LICENSE: "VITE TEXT" } },
      "node_modules/fsevents": { lock: { version: "1.0.0", devOptional: true, optional: true } },
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const text = read();
    expect(text).toMatch(/^react 1\.0\.0\nLicence: MIT\n\nCopyright \(c\) Meta$/m);
    expect(text).toContain("b 1.0.0\nLicence: ISC\n\nISC text");
    expect(text).toContain("Author: neverRare");
    expect(text).not.toContain("VITE TEXT");
  });
  it("fails when a production package ships no licence file", () => {
    const { run } = collect({ "node_modules/nolicence": { lock: { version: "1.0.0" }, files: { "package.json": pkg("nolicence", "MIT") } } });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/nolicence ships no licence file/);
  });
  it("fails when a production package is not installed", () => {
    const { run } = collect({ "node_modules/react": { lock: { version: "1.0.0" } } });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/node_modules\/react is missing/);
  });
});
