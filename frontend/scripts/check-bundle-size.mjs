// Fails when a JS chunk outgrows its gzip budget, so the Phase 15 lazy-loading win cannot silently regress.
// Node built-ins only. Run after `vite build`: node scripts/check-bundle-size.mjs [distDir]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

// Measured at 9a8d59e: entry 425,273 B raw / 131,195 B gzip; largest lazy chunk Piece 105,091 B / 21,614 B gzip.
const ENTRY_GZIP_BUDGET = 140_000; // bytes, the module script named in index.html (loaded on every page)
const CHUNK_GZIP_BUDGET = 25_000; // bytes, every other (lazy) JS chunk

const dist = process.argv[2] ?? "dist";
const html = readFileSync(join(dist, "index.html"), "utf8");
const entry = html.match(/<script type="module"[^>]*src="\/assets\/([^"]+\.js)"/)?.[1];
if (!entry) throw new Error(`no module entry script in ${join(dist, "index.html")}`);

let failed = false;
for (const file of readdirSync(join(dist, "assets")).filter((f) => f.endsWith(".js")).sort()) {
  const bytes = readFileSync(join(dist, "assets", file));
  const gzip = gzipSync(bytes).length;
  const budget = file === entry ? ENTRY_GZIP_BUDGET : CHUNK_GZIP_BUDGET;
  const over = gzip > budget;
  failed ||= over;
  console.log(`${over ? "OVER" : "ok  "} ${file === entry ? "entry" : "chunk"} ${file}: ${bytes.length} B raw, ${gzip} B gzip (budget ${budget})`);
}
if (failed) {
  console.error("JS bundle budget exceeded. Find the import that grew it; do not just raise the budget.");
  process.exit(1);
}
