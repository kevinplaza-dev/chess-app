import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { pieceSets } from "../appearance/appearance";

// Vite copies public/ into the build as is, so these files ship with every deployment.
const read = (path: string) => readFileSync(resolve(path), "utf8");

describe("third-party licences in the build", () => {
  it.each(pieceSets.filter(set => set.licenseUrl).map(set => set.id))("ships the %s piece-set notice", id => {
    const [notice] = readdirSync(`src/assets/pieces/${id}`).filter(name => name.endsWith(".txt"));
    expect(read(`public/licenses/pieces-${id}.txt`)).toBe(read(`src/assets/pieces/${id}/${notice}`));
  });
  it.each(["manrope", "phosphor"])("ships the %s licence", name => {
    expect(read(`public/licenses/${name}.txt`)).toMatch(/licen[cs]e/i);
  });
});
