import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// scripts/check-design-tokens.mjs runs in CI (npm run lint:design) over frontend/src.
const dirs: string[] = [];
function check(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "design-tokens-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return spawnSync(process.execPath, [resolve("scripts/check-design-tokens.mjs"), dir], { encoding: "utf8", cwd: dir });
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("check-design-tokens.mjs", () => {
  it("passes the scale, keywords, allowlisted exceptions, theme files and em dashes in comments", () => {
    const run = check({
      "a.css": "/* .x { font-size: 13px; color: #fff } */\n.a { font-size: var(--text-sm); }\n.b { font: inherit; font-size: inherit; }\n"
        + "@media (max-width: 9px) { .c:hover { font-size: var(--text-xs); } }",
      "board.css": ".rank, .file { position: absolute; font-size: clamp(9px, 1vw, 12px); }",
      "styles.css": ":root { --accent: #2f6f4e; }\n.avatar-xl { font-size: 3rem; }",
      "themes.css": "[data-theme=\"nitro\"] { --accent: #ff00aa; }",
      "appearance.css": ".theme-swatch.is-nitro { background: #120d26; }",
      "pages/A.tsx": "// Win \u2014 loss\nconst a = \"https://example.com\"; /* \u2014 */\nexport const B = () => <p>{/* \u2014 */}Win, loss</p>;",
      "test/A.test.tsx": "expect(\"\u2014\").toBe(\"\u2014\");",
    });
    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("design tokens ok");
    expect(run.status).toBe(0);
  });

  it("fails on off-scale sizes, raw hex outside the theme files and em dashes in strings and JSX text", () => {
    const run = check({
      "board.css": ".position-tools { margin-top: 24px; font-size: .85rem; }",
      "leaderboard.css": "@media (max-width: 9px) {\n  .t:hover { font-size: 14px; color: #abc; }\n}",
      "profile.css": ".avatar-xl { font-size: 3rem; }\n.x { --ink: #000000; }",
      "pages/A.tsx": "export const A = () => <p>Win \u2014 loss</p>;\nconst s = \"draw \u2014 agreed\";",
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("board.css:1: font-size .85rem in \".position-tools\"");
    expect(run.stdout).toContain("leaderboard.css:2: font-size 14px in \".t:hover\"");
    expect(run.stdout).toContain("leaderboard.css:2: raw colour #abc");
    // The avatar exception is per file: styles.css only.
    expect(run.stdout).toContain("profile.css:1: font-size 3rem in \".avatar-xl\"");
    expect(run.stdout).toContain("profile.css:2: raw colour #000000 in --ink");
    expect(run.stdout).toContain("pages/A.tsx:1: em dash");
    expect(run.stdout).toContain("pages/A.tsx:2: em dash");
    expect(run.stderr).toContain("7 design-token problem(s)");
  });
});
