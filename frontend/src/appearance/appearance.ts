// Appearance preferences: theme, piece set and animated effects.
// They live in localStorage on this device and are applied as data attributes
// on <html>, so every stylesheet can react with plain attribute selectors.

export const themes = [
  { id: "classic", name: "Classic", description: "Forest green. The original." },
  { id: "gilded", name: "Gilded", description: "Warm ivory and polished gold." },
  { id: "nitro", name: "Nitro", description: "Neon violet with animated edges." },
] as const;

export type ThemeId = (typeof themes)[number]["id"];

export type PieceSet = {
  id: string;
  name: string;
  author: string;
  license: string;
  licenseUrl: string | null;
  sourceUrl: string | null;
};

export const pieceSets = [
  { id: "classic", name: "Classic", author: "Chess Room original", license: "Follows your theme", licenseUrl: null, sourceUrl: null },
  { id: "staunton", name: "Staunton", author: "Maurizio Monge", license: "MIT",
    licenseUrl: "https://github.com/maurimo/chess-art/blob/master/LICENSE", sourceUrl: "https://github.com/maurimo/chess-art" },
  { id: "outline", name: "Outline", author: "Alexis Luengas", license: "Apache 2.0",
    licenseUrl: "https://www.apache.org/licenses/LICENSE-2.0", sourceUrl: "https://github.com/LexLuengas/chessnut-pieces" },
  { id: "bold", name: "Bold", author: "neverRare", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/", sourceUrl: "https://github.com/lichess-org/lila/tree/master/public/piece/kiwen-suwi" },
  { id: "warm", name: "Warm", author: "RhosGFX", license: "CC0",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/", sourceUrl: "https://github.com/lichess-org/lila/tree/master/public/piece/rhosgfx" },
] as const satisfies readonly PieceSet[];

export type PieceSetId = (typeof pieceSets)[number]["id"];

export type Appearance = { theme: ThemeId; pieces: PieceSetId; effects: boolean };

export const defaultAppearance: Appearance = { theme: "classic", pieces: "classic", effects: true };
export const storageKey = "chess-room-appearance";

function isTheme(value: unknown): value is ThemeId {
  return themes.some(theme => theme.id === value);
}
function isPieceSet(value: unknown): value is PieceSetId {
  return pieceSets.some(set => set.id === value);
}

/** Reads saved preferences, falling back field by field on anything unknown. */
export function parseAppearance(raw: string | null): Appearance {
  if (!raw) return defaultAppearance;
  try {
    const saved: unknown = JSON.parse(raw);
    if (typeof saved !== "object" || saved === null) return defaultAppearance;
    const { theme, pieces, effects } = saved as Record<string, unknown>;
    return {
      theme: isTheme(theme) ? theme : defaultAppearance.theme,
      pieces: isPieceSet(pieces) ? pieces : defaultAppearance.pieces,
      effects: typeof effects === "boolean" ? effects : defaultAppearance.effects,
    };
  } catch {
    return defaultAppearance;
  }
}

export function loadAppearance(): Appearance {
  try { return parseAppearance(localStorage.getItem(storageKey)); }
  catch { return defaultAppearance; } // Storage can be blocked (private mode, policies).
}

export function saveAppearance(appearance: Appearance): void {
  try { localStorage.setItem(storageKey, JSON.stringify(appearance)); }
  catch { /* The choice still applies for this visit. */ }
}

const browserColors: Record<ThemeId, { light: string; dark: string }> = {
  classic: { light: "#f4f6f2", dark: "#151b17" },
  gilded: { light: "#f8f4ea", dark: "#15110a" },
  nitro: { light: "#0e0c1a", dark: "#0e0c1a" },
};

export function applyAppearance(appearance: Appearance, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = appearance.theme;
  root.dataset.pieces = appearance.pieces;
  root.dataset.effects = appearance.effects ? "on" : "off";
  // Keep the browser chrome (mobile address bar) in step with the page.
  const colors = browserColors[appearance.theme];
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = meta.media.includes("dark") ? colors.dark : colors.light;
  }
}

/** True when animated effects should actually run right now. */
export function motionAllowed(appearance: Appearance): boolean {
  if (!appearance.effects) return false;
  return !(typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
}
