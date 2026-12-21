// Design-token lint (DESIGN.md): every CSS font size (font-size and the font shorthand) uses the type scale, raw
// colours (hex, rgb(), hsl(), oklch()) live only in the theme files, and UI strings in .ts/.tsx carry no em dash
// (literal, \u2014 escape or &mdash;). Node built-ins plus the typescript devDependency; under 1 s.
// Usage: node scripts/check-design-tokens.mjs [srcDir]   (default: frontend/src next to this script)
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "../src"));

// font-size values that are fine anywhere: the scale itself, and keywords that defer to the parent.
const SCALE = /^(var\(--text-[a-z0-9]+\)|inherit|initial|unset|revert|1em|100%)$/;
// Documented exceptions, by path under src and exact selector. Keep this short; each needs a reason in DESIGN.md.
const FONT_SIZE_ALLOW = [
  // Board coordinates track the square size, so they scale with the board, not the type scale.
  { file: "board.css", selector: ".rank, .file", value: "clamp(11px, 1vw, 12px)" },
  { file: "history.css", selector: ".replay .rank, .replay .file", value: "9px" },
  // Avatar initials are sized to their circle (112, 72, 64px), not to text around them.
  { file: "styles.css", selector: ".avatar-xl", value: "3rem" },
  { file: "profile.css", selector: ".profile-page .avatar-xl", value: "2rem" },
  { file: "profile.css", selector: ".profile-page .avatar-xl", value: "1.75rem" },
  // The home title's 48px display step on phones (DESIGN.md type scale: display steps down 60 -> 48).
  { file: "styles.css", selector: ".home-intro h1", value: "3rem" },
];
// The palette lives in these files only; everything else uses the theme tokens.
const COLOUR_FILES = new Set(["styles.css", "themes.css"]);
const COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\([^)]*\)/g;
// Black with alpha is a shade (shadows, pressed states), not a palette colour: rgb(0 0 0 / .12), rgba(0, 0, 0, .2).
const SHADE = /^rgba?\(\s*0[\s,]+0[\s,]+0\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/;
// Literal lengths inside the font shorthand (the size; a line-height after "/" is not matched). var() sizes pass.
const FONT_SIZE_IN_SHORTHAND = /(?:^|\s)([\d.]+(?:px|rem|em|%))(?=\/|\s|$)/g;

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
      // Point at the property itself, not at the newline and indentation before it.
      const index = start + (text.slice(start, i).length - text.slice(start, i).trimStart().length);
      out.push({ selector: stack.at(-1), property, value: text.slice(i + 1, end).trim(), index });
      start = end;
      i = end - 1;
    }
  }
  return out;
}

function checkCss(file) {
  const css = readFileSync(file, "utf8");
  const name = relative(root, file).split(sep).join("/");
  for (const { selector, property, value, index } of declarations(css)) {
    const allowed = size => SCALE.test(size)
      || FONT_SIZE_ALLOW.some(a => a.file === name && a.selector === selector && a.value === size);
    if (property === "font-size" && !allowed(value)) {
      report(file, index, css, `font-size ${value} in "${selector}" is off the type scale; use var(--text-*)`);
    }
    const shorthandSizes = property === "font" ? [...value.matchAll(FONT_SIZE_IN_SHORTHAND)].map(m => m[1]) : [];
    for (const shorthandSize of shorthandSizes.filter(size => !allowed(size))) {
      report(file, index, css, `font size ${shorthandSize} in "${selector}" (font shorthand) is off the type scale; use var(--text-*)`);
    }
    if (COLOUR_FILES.has(name)) continue;
    // url(#id) points at an SVG element; it is not a colour.
    const colours = value.replace(/url\([^)]*\)/g, "").match(COLOUR)?.filter(c => !SHADE.test(c)) ?? [];
    for (const colour of colours) {
      report(file, index, css, property.startsWith("--")
        ? `raw colour ${colour} in ${property}; theme colours belong in themes.css`
        : `raw colour ${colour} in "${selector}"; use a theme token (themes.css)`);
    }
  }
}

// Token kinds that hold UI text. Comments are trivia, so the scanner never returns them.
const TEXT_KINDS = new Set([
  ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail, ts.SyntaxKind.JsxText,
]);
const EM_DASH = /\u2014|\\u2014|\\u\{2014\}|&mdash;|&#8212;|&#x2014;/i;

/** Em dashes in string literals, template text and JSX text (AST walk, so `//` inside a string is just text). */
function checkScript(file) {
  const source = readFileSync(file, "utf8");
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const visit = node => {
    if (TEXT_KINDS.has(node.kind)) {
      const raw = source.slice(node.getStart(tree), node.end);
      if (EM_DASH.test(raw) || EM_DASH.test(node.text ?? "")) {
        report(file, node.getStart(tree), source, "em dash in a UI string; use a comma, colon or full stop (DESIGN.md copy rules)");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}

for (const file of walk(root)) {
  if (/\.(test|spec)\.tsx?$/.test(file) || relative(root, file).split(sep)[0] === "test") continue;
  if (file.endsWith(".css")) checkCss(file);
  else if (/\.tsx?$/.test(file)) checkScript(file);
}

if (problems.length) {
  for (const problem of problems) console.log(problem);
  console.error(`${problems.length} design-token problem(s)`);
  process.exit(1);
}
console.log("design tokens ok");
