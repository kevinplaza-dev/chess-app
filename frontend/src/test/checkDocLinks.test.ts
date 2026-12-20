import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// scripts/check-doc-links.mjs runs in CI over the repo's Markdown files.
const dirs: string[] = [];
function check(markdown: string) {
  const dir = mkdtempSync(join(tmpdir(), "doc-links-"));
  dirs.push(dir);
  writeFileSync(join(dir, "present.png"), "");
  writeFileSync(join(dir, "doc.md"), markdown);
  return spawnSync(process.execPath, [resolve("scripts/check-doc-links.mjs"), join(dir, "doc.md")], { encoding: "utf8" });
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("check-doc-links.mjs", () => {
  it("passes existing files, URLs, anchors and links inside code fences", () => {
    const run = check('![a](present.png "t")\n<img src="present.png">\n[w](https://example.com)\n[s](#top)\n```\n[x](gone.md)\n```\n');
    expect(run.stdout).toContain("relative links ok");
    expect(run.status).toBe(0);
  });
  it("fails on a missing image, a missing <img src> and a missing linked doc", () => {
    const run = check('![a](images/gone.png)\n<img alt="b" src="gone.svg">\n[c](docs/GONE.md#part)\n');
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("missing images/gone.png");
    expect(run.stdout).toContain("missing gone.svg");
    expect(run.stdout).toContain("missing docs/GONE.md#part");
  });
});
