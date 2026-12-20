// Fails when a Markdown file links or embeds a relative path that does not exist (a renamed screenshot, a moved doc).
// Node built-ins only; URLs are not fetched. Usage from the repo root: node frontend/scripts/check-doc-links.mjs *.md docs/*.md
// shortcut: only inline [text](path) links and <img src="path">; add reference-style links if the docs start using them.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

let broken = 0;
for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, ""); // code fences are examples, not links
  for (const match of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<img[^>]+src="([^"]+)"/g)) {
    const target = match[1] ?? match[2];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = decodeURIComponent(target.split("#")[0]);
    if (!existsSync(resolve(dirname(file), path))) {
      broken++;
      console.log(`${file}: missing ${target}`);
    }
  }
}
if (broken) {
  console.error(`${broken} broken relative link(s)`);
  process.exit(1);
}
console.log("relative links ok");
