// Design-token lint (DESIGN.md): every CSS font-size uses the type scale, raw hex colours live only in the theme
// files, and UI strings in .ts/.tsx carry no em dash. Node built-ins only; under 1 s.
// Usage: node scripts/check-design-tokens.mjs [srcDir]   (default: frontend/src next to this script)
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "../src"));

// font-size values that are fine anywhere: the scale itself, and keywords that defer to the parent.
const SCALE = /^(var\(--text-[a-z0-9]+\)|inherit|initial|unset|revert|1em|100%)$/;
// Documented exceptions, by file and exact selector. Keep this short; each needs a reason in DESIGN.md.
const FONT_SIZE_ALLOW = [
  // Board coordinates track the square size, so they scale with the board, not the type scale.
  { file: "board.css", selector: ".rank, .file", value: "clamp(9px, 1vw, 12px)" },
  { file: "history.css", selector: ".replay .rank, .replay .file", value: "9px" },
  // Avatar initials are sized to their circle (112, 72, 64px), not to text around them.
  { file: "styles.css", selector: ".avatar-xl", value: "3rem" },
  { file: "profile.css", selector: ".profile-page .avatar-xl", value: "2rem" },
  { file: "profile.css", selector: ".profile-page .avatar-xl", value: "1.75rem" },
  // The home title's 48px display step on phones (DESIGN.md type scale: display steps down 60 -> 48).
  { file: "styles.css", selector: ".home-intro h1", value: "3rem" },
];
// The palette lives in these files only; everything else uses the theme tokens.
const HEX_FILES = new Set(["styles.css", "themes.css"]);
// appearance.css may hold literal theme colours only inside theme swatch rules (they mirror themes.css).
const HEX_ALLOW = [{ file: "appearance.css", selector: /swatch/ }];

const problems = [];
const report = (file, index, text, message) => {
  const line = text.slice(0, index).split("\n").length;
  problems.push(`${relative(process.cwd(), file)}:${line}: ${message}`);
};

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

// Blank out a match but keep its newlines, so reported line numbers stay right.
const blank = match => match.replace(/[^\n]/g, " ");

/** Each declaration with the selector of the rule it sits in (handles @media nesting; comments removed). */
function declarations(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, blank);
  const out = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "{") { stack.push(text.slice(start, i).trim().replace(/\s+/g, " ")); start = i + 1; }
    else if (char === "}") { stack.pop(); start = i + 1; }
    else if (char === ";") start = i + 1;
    if (char === ":" && stack.length) {
      const property = text.slice(start, i).trim();
      if (!/^[a-z-]+$/.test(property)) continue;
      let end = i + 1;
      let depth = 0;
      while (end < text.length && !(depth === 0 && ";{}".includes(text[end]))) {
        if (text[end] === "(") depth++;
        if (text[end] === ")") depth--;
        end++;
      }
      if (text[end] === "{") continue; // a nested selector such as `a:hover {`, not a declaration
      out.push({ selector: stack.at(-1), property, value: text.slice(i + 1, end).trim(), index: start });
      start = end;
      i = end - 1;
    }
  }
  return out;
}

function checkCss(file) {
  const css = readFileSync(file, "utf8");
  const name = basename(file);
  for (const { selector, property, value, index } of declarations(css)) {
    if (property === "font-size" && !SCALE.test(value)
      && !FONT_SIZE_ALLOW.some(a => a.file === name && a.selector === selector && a.value === value)) {
      report(file, index, css, `font-size ${value} in "${selector}" is off the type scale; use var(--text-*)`);
    }
    const hex = value.match(/#[0-9a-fA-F]{3,8}\b/);
    if (hex && !property.startsWith("--") && !HEX_FILES.has(name)
      && !HEX_ALLOW.some(a => a.file === name && a.selector.test(selector))) {
      report(file, index, css, `raw colour ${hex[0]} in "${selector}"; use a theme token (themes.css)`);
    }
    // Custom properties outside the theme files may not define colours either.
    if (hex && property.startsWith("--") && !HEX_FILES.has(name)) {
      report(file, index, css, `raw colour ${hex[0]} in ${property}; theme colours belong in themes.css`);
    }
  }
}

/** Em dashes in code, with comments removed. A `//` after a colon is a URL (https://), not a comment. */
function checkScript(file) {
  const source = readFileSync(file, "utf8");
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (match, before) => before + blank(match.slice(before.length)));
  for (const match of code.matchAll(/\u2014/g)) {
    report(file, match.index, source, "em dash in a UI string; use a comma, colon or full stop (DESIGN.md copy rules)");
  }
}

for (const file of walk(root)) {
  if (/\.(test|spec)\.tsx?$/.test(file) || file.includes(`${join("src", "test")}`)) continue;
  if (file.endsWith(".css")) checkCss(file);
  else if (/\.tsx?$/.test(file)) checkScript(file);
}

if (problems.length) {
  for (const problem of problems) console.log(problem);
  console.error(`${problems.length} design-token problem(s)`);
  process.exit(1);
}
console.log("design tokens ok");
