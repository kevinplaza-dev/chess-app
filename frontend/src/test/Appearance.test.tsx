import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { START_FEN, type BoardState } from "../api/board";
import {
  applyAppearance, defaultAppearance, loadAppearance, motionAllowed, parseAppearance, saveAppearance, storageKey,
  type Appearance,
} from "../appearance/appearance";
import { AppearanceProvider } from "../appearance/AppearanceProvider";
import { Chessboard } from "../components/Chessboard";
import { Layout } from "../components/Layout";
import { Piece, pieceUrl } from "../components/Piece";
import { AppearancePage } from "../pages/AppearancePage";
import { startBoard } from "./fixtures";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ user: null, status: "anonymous", session: { logout: vi.fn() } }),
}));

const start: BoardState = {
  fen: START_FEN, board: startBoard,
  turn: "w", legal_moves: ["e2e3", "e2e4", "g1f3", "g1h3"], check: false, ending: null,
};
const afterE4: BoardState = {
  fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
  board: [..."RNBQKBNRPPPP.PPP............P...................pppppppprnbqkbnr"],
  turn: "b", legal_moves: ["e7e5"], check: false, ending: null,
};

function mockMotion(reduce: boolean) {
  const list = { matches: reduce, media: "(prefers-reduced-motion: reduce)", addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const matchMedia = vi.fn(() => list);
  vi.stubGlobal("matchMedia", matchMedia);
  return matchMedia;
}
function save(appearance: Partial<Appearance>) {
  localStorage.setItem(storageKey, JSON.stringify({ ...defaultAppearance, ...appearance }));
}
function stored(): Appearance { return JSON.parse(localStorage.getItem(storageKey) ?? "null") as Appearance; }

beforeEach(() => {
  localStorage.clear();
  const root = document.documentElement;
  delete root.dataset.theme; delete root.dataset.pieces; delete root.dataset.effects;
});

describe("parseAppearance", () => {
  it.each([null, "", "not json{", "42", "null", "\"gilded\""])("returns the defaults for %j", raw => {
    expect(parseAppearance(raw)).toEqual(defaultAppearance);
  });
  it("falls back field by field on unknown or missing values", () => {
    expect(parseAppearance(JSON.stringify({ theme: "nitro", pieces: "emoji", effects: "yes" })))
      .toEqual({ theme: "nitro", pieces: "classic", effects: true });
    expect(parseAppearance(JSON.stringify({ theme: "sepia", pieces: "warm" })))
      .toEqual({ theme: "classic", pieces: "warm", effects: true });
    expect(parseAppearance(JSON.stringify({ effects: false }))).toEqual({ ...defaultAppearance, effects: false });
  });
  it("round-trips a valid choice", () => {
    const choice: Appearance = { theme: "gilded", pieces: "staunton", effects: false };
    expect(parseAppearance(JSON.stringify(choice))).toEqual(choice);
  });
});

describe("load and save", () => {
  it("persists to localStorage", () => {
    expect(loadAppearance()).toEqual(defaultAppearance);
    saveAppearance({ theme: "nitro", pieces: "bold", effects: false });
    expect(stored()).toEqual({ theme: "nitro", pieces: "bold", effects: false });
    expect(loadAppearance()).toEqual({ theme: "nitro", pieces: "bold", effects: false });
  });
  it("survives storage that throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    expect(loadAppearance()).toEqual(defaultAppearance);
    expect(() => saveAppearance({ theme: "gilded", pieces: "warm", effects: true })).not.toThrow();
  });
});

describe("applyAppearance", () => {
  it("sets data attributes on <html> and updates both theme-color metas", () => {
    const light = document.createElement("meta");
    light.name = "theme-color"; light.media = "(prefers-color-scheme: light)"; light.content = "#000000";
    const dark = document.createElement("meta");
    dark.name = "theme-color"; dark.media = "(prefers-color-scheme: dark)"; dark.content = "#000000";
    document.head.append(light, dark);
    try {
      applyAppearance({ theme: "gilded", pieces: "outline", effects: false });
      const { dataset } = document.documentElement;
      expect([dataset.theme, dataset.pieces, dataset.effects]).toEqual(["gilded", "outline", "off"]);
      expect([light.content, dark.content]).toEqual(["#f8f4ea", "#15110a"]);
      applyAppearance({ theme: "nitro", pieces: "classic", effects: true });
      expect(document.documentElement.dataset.effects).toBe("on");
      expect([light.content, dark.content]).toEqual(["#0e0c1a", "#0e0c1a"]);
    } finally { light.remove(); dark.remove(); }
  });
  it("can target another root element", () => {
    const root = document.createElement("div");
    applyAppearance({ theme: "nitro", pieces: "warm", effects: true }, root);
    expect(root.dataset.theme).toBe("nitro");
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});

describe("motionAllowed", () => {
  it("is off when effects are off", () => {
    const query = mockMotion(false);
    expect(motionAllowed({ ...defaultAppearance, effects: false })).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
  it("follows prefers-reduced-motion", () => {
    mockMotion(true);
    expect(motionAllowed(defaultAppearance)).toBe(false);
    mockMotion(false);
    expect(motionAllowed(defaultAppearance)).toBe(true);
  });
  it("is allowed when matchMedia is unavailable", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(motionAllowed(defaultAppearance)).toBe(true);
  });
});

function renderPage() {
  return render(<MemoryRouter><AppearanceProvider><AppearancePage /></AppearanceProvider></MemoryRouter>);
}

describe("AppearancePage", () => {
  it("offers three themes and five piece sets with accessible names", () => {
    mockMotion(false);
    renderPage();
    const themes = within(screen.getByRole("group", { name: "Theme" })).getAllByRole("radio");
    expect(themes).toHaveLength(3);
    for (const name of ["Classic", "Gilded", "Nitro"])
      expect(screen.getByRole("radio", { name, description: /\./ })).toBeInTheDocument();
    const pieces = within(screen.getByRole("group", { name: "Pieces" })).getAllByRole("radio");
    expect(pieces).toHaveLength(5);
    for (const name of ["Classic pieces", "Staunton pieces", "Outline pieces", "Bold pieces", "Warm pieces"])
      expect(screen.getByRole("radio", { name })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Staunton pieces" })).toHaveAccessibleDescription("Maurizio Monge · MIT");
    expect(within(screen.getByRole("group", { name: "Theme" })).getByRole("radio", { name: "Classic" })).toBeChecked();
    expect(document.documentElement.dataset.theme).toBe("classic");
  });
  it("previews each theme on its own board slice and each piece set on board squares", () => {
    mockMotion(false);
    save({ theme: "nitro", pieces: "warm" });
    const { container } = renderPage();
    // Every theme card draws its board in that theme, whatever theme the page uses.
    const boards = [...container.querySelectorAll(".theme-option .mini-board")];
    expect(boards.map(board => board.getAttribute("data-theme-preview"))).toEqual(["classic", "gilded", "nitro"]);
    for (const board of boards) {
      expect(board).toHaveAttribute("aria-hidden", "true");
      expect(board.querySelectorAll(".mini-square")).toHaveLength(32);
      expect(board.querySelectorAll(".is-selected")).toHaveLength(1);
      expect(board.querySelectorAll(".mini-dot")).toHaveLength(6);
      // Pieces of both colours, drawn in the chosen set.
      expect(board.querySelectorAll("img.piece-art")).toHaveLength(6);
      const sources = [...board.querySelectorAll("img")].map(img => img.getAttribute("src"));
      expect(sources).toContain(pieceUrl("warm", "n"));
      expect(sources).toContain(pieceUrl("warm", "B"));
    }
    // Each piece row shows its own set: king, queen, knight and pawn on alternating squares.
    const staunton = screen.getByRole("radio", { name: "Staunton pieces" }).closest("label")!;
    const squares = staunton.querySelectorAll(".piece-sample > span");
    expect([...squares].map(square => square.className)).toEqual(["is-light", "is-dark", "is-light", "is-dark"]);
    expect([...staunton.querySelectorAll("img")].map(img => img.getAttribute("src")))
      .toEqual(["K", "q", "N", "p"].map(piece => pieceUrl("staunton", piece)));
  });
  it("keeps the Classic preview tokens equal to the Classic theme in styles.css", () => {
    const tokens = (css: string) => Object.fromEntries([...css.matchAll(/(--(?:board|piece)-[\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2]]));
    const root = tokens(/:root \{([\s\S]*?)\n\}/.exec(readFileSync(resolve("src/styles.css"), "utf8"))![1]!);
    const preview = tokens(/\[data-theme-preview="classic"\] \{([\s\S]*?)\}/.exec(readFileSync(resolve("src/themes.css"), "utf8"))![1]!);
    expect(Object.keys(preview).length).toBeGreaterThan(10);
    for (const [name, value] of Object.entries(preview)) expect([name, root[name]]).toEqual([name, value]);
  });
  it.each([["Gilded", "gilded"], ["Nitro", "nitro"]] as const)("applies and saves the %s theme", async (label, id) => {
    mockMotion(false);
    renderPage();
    await userEvent.click(screen.getByRole("radio", { name: label }));
    expect(screen.getByRole("radio", { name: label })).toBeChecked();
    expect(document.documentElement.dataset.theme).toBe(id);
    expect(stored().theme).toBe(id);
  });
  it("applies a piece set and turns effects off with the switch", async () => {
    mockMotion(false);
    renderPage();
    await userEvent.click(screen.getByRole("radio", { name: "Staunton pieces" }));
    expect(document.documentElement.dataset.pieces).toBe("staunton");
    expect(stored().pieces).toBe("staunton");
    const effects = screen.getByRole("switch", { name: /Animated effects/ });
    expect(effects).toBeChecked();
    expect(document.documentElement.dataset.effects).toBe("on");
    await userEvent.click(effects);
    expect(effects).not.toBeChecked();
    expect(document.documentElement.dataset.effects).toBe("off");
    expect(stored()).toEqual({ theme: "classic", pieces: "staunton", effects: false });
  });
  it("starts from the saved choice", () => {
    mockMotion(false);
    save({ theme: "nitro", pieces: "warm", effects: false });
    renderPage();
    expect(screen.getByRole("radio", { name: "Nitro" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Warm pieces" })).toBeChecked();
    expect(screen.getByRole("switch", { name: /Animated effects/ })).not.toBeChecked();
    expect(document.documentElement.dataset.pieces).toBe("warm");
  });
  it("explains when the device asks for reduced motion", async () => {
    mockMotion(true);
    renderPage();
    expect(screen.getByRole("status")).toHaveTextContent(/reduced motion/);
    await userEvent.click(screen.getByRole("switch", { name: /Animated effects/ }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
  it("names each switch once and reads its explanation as the description", () => {
    mockMotion(false);
    renderPage();
    expect(screen.getByRole("switch", { name: "Animated effects" })).toHaveAccessibleDescription(/Sliding pieces/);
    expect(screen.getByRole("switch", { name: "Outcome music" })).toHaveAccessibleDescription(/Music plays once/);
  });
  it("hides the reduced-motion note otherwise", () => {
    mockMotion(false);
    renderPage();
    expect(screen.queryByText(/reduced motion/)).not.toBeInTheDocument();
  });
  it("links each third-party licence", () => {
    mockMotion(false);
    renderPage();
    const links: [string, string][] = [
      ["MIT", "https://github.com/maurimo/chess-art/blob/master/LICENSE"],
      ["Apache 2.0", "https://www.apache.org/licenses/LICENSE-2.0"],
      ["CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"],
      ["CC0", "https://creativecommons.org/publicdomain/zero/1.0/"],
    ];
    for (const [name, href] of links) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("rel", "noreferrer");
    }
    expect(screen.getByRole("link", { name: "Try a move on the practice board" })).toHaveAttribute("href", "/practice");
  });
  it("links each piece set's shipped notice instead of a repository file", () => {
    mockMotion(false);
    renderPage();
    const notices: [string, string][] = [["Staunton", "staunton"], ["Outline", "outline"], ["Bold", "bold"], ["Warm", "warm"]];
    for (const [name, id] of notices) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("href", `/licenses/pieces-${id}.txt`);
      expect(link).toHaveClass("text-link");
    }
    expect(screen.queryByText(/THIRD_PARTY_NOTICES/)).not.toBeInTheDocument();
  });
});

describe("Piece", () => {
  it("draws classic pieces with theme colour variables", () => {
    const { container } = render(<><Piece piece="K" set="classic" /><Piece piece="q" set="classic" /></>);
    const [white, black] = [...container.querySelectorAll("svg g")] as SVGGElement[];
    expect(container.querySelector("img")).toBeNull();
    expect(white).toHaveClass("piece-white");
    expect(white?.style.fill).toBe("var(--piece-white-fill)");
    expect(white?.style.stroke).toBe("var(--piece-white-stroke)");
    expect(black).toHaveClass("piece-black");
    expect(black?.style.fill).toBe("var(--piece-black-fill)");
    expect(black?.style.stroke).toBe("var(--piece-black-stroke)");
  });
  it("uses image art for other sets", () => {
    const { container } = render(<><Piece piece="N" set="staunton" /><Piece piece="b" set="warm" /></>);
    const [knight, bishop] = [...container.querySelectorAll("img.piece-art")];
    expect(knight?.getAttribute("src")).toBe(pieceUrl("staunton", "N"));
    expect(bishop?.getAttribute("src")).toBe(pieceUrl("warm", "b"));
    expect(knight).toHaveAttribute("alt", "");
    expect(container.querySelector("svg")).toBeNull();
  });
  it("follows the provider's piece set on a board", () => {
    save({ pieces: "outline" });
    const { container } = render(<AppearanceProvider>
      <Chessboard state={start} flipped={false} busy={false} lastMove={null} onMove={vi.fn()} />
    </AppearanceProvider>);
    expect(container.querySelectorAll(".piece img.piece-art")).toHaveLength(32);
    expect(container.querySelector(".piece svg")).toBeNull();
    expect(screen.getByRole("button", { name: "e1, White king" }).querySelector("img")?.getAttribute("src")).toBe(pieceUrl("outline", "K"));
  });
});

describe("AppearanceProvider", () => {
  it("follows changes saved in another tab", () => {
    mockMotion(false);
    renderPage();
    const value = JSON.stringify({ theme: "gilded", pieces: "bold", effects: false });
    act(() => { dispatchEvent(new StorageEvent("storage", { key: storageKey, newValue: value })); });
    expect(document.documentElement.dataset.theme).toBe("gilded");
    expect(screen.getByRole("radio", { name: "Gilded" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Bold pieces" })).toBeChecked();
    act(() => { dispatchEvent(new StorageEvent("storage", { key: "something-else", newValue: "{}" })); });
    expect(document.documentElement.dataset.theme).toBe("gilded");
    act(() => { dispatchEvent(new StorageEvent("storage", { key: storageKey, newValue: null })); });
    expect(document.documentElement.dataset.theme).toBe("classic");
  });
});

describe("Chessboard slide", () => {
  function play({ readOnly = false } = {}) {
    const animate = vi.fn();
    HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
    const board = (state: BoardState, lastMove: string | null) => <AppearanceProvider>
      <Chessboard state={state} flipped={false} busy={false} lastMove={lastMove} onMove={vi.fn()} readOnly={readOnly} />
    </AppearanceProvider>;
    const view = render(board(start, null));
    view.rerender(board(afterE4, "e2e4"));
    return { animate, view };
  }
  afterEach(() => { Reflect.deleteProperty(HTMLElement.prototype, "animate"); });

  it("slides the moved piece when effects are allowed", () => {
    mockMotion(false);
    const { animate } = play();
    expect(animate).toHaveBeenCalledTimes(1);
    const piece = animate.mock.contexts[0] as HTMLElement;
    expect(piece).toHaveClass("piece");
    expect(piece.closest("[data-square]")).toHaveAttribute("data-square", "e4");
    const [frames, options] = animate.mock.calls[0] as [Keyframe[], KeyframeAnimationOptions];
    expect(frames.at(-1)).toEqual({ transform: "none" });
    expect(options.duration).toBeGreaterThan(0);
  });
  it("does not slide the same move twice", () => {
    mockMotion(false);
    const { animate, view } = play();
    view.rerender(<AppearanceProvider>
      <Chessboard state={afterE4} flipped={true} busy={false} lastMove="e2e4" onMove={vi.fn()} />
    </AppearanceProvider>);
    expect(animate).toHaveBeenCalledTimes(1);
  });
  it("does not slide in read-only replays", () => {
    mockMotion(false);
    expect(play({ readOnly: true }).animate).not.toHaveBeenCalled();
  });
  it("does not slide when effects are off", () => {
    mockMotion(false);
    save({ effects: false });
    expect(play().animate).not.toHaveBeenCalled();
  });
  it("does not slide when the device asks for reduced motion", () => {
    mockMotion(true);
    expect(play().animate).not.toHaveBeenCalled();
  });
});

describe("Layout", () => {
  it("links to the Appearance page and marks it current there", () => {
    mockMotion(false);
    render(<MemoryRouter initialEntries={["/appearance"]}><AppearanceProvider><Routes>
      <Route element={<Layout />}><Route path="/appearance" element={<AppearancePage />} /><Route path="/" element={<h1>Home</h1>} /></Route>
    </Routes></AppearanceProvider></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "Account" });
    const link = within(nav).getByRole("link", { name: "Appearance" });
    expect(link).toHaveAttribute("href", "/appearance");
    expect(link).toHaveAttribute("aria-current", "page");
    expect(document.title).toBe("Appearance | Chess Room");
  });
  it("does not mark Appearance current elsewhere", () => {
    render(<MemoryRouter initialEntries={["/"]}><Routes>
      <Route element={<Layout />}><Route path="/" element={<h1>Home</h1>} /></Route>
    </Routes></MemoryRouter>);
    expect(screen.getByRole("link", { name: "Appearance" })).not.toHaveAttribute("aria-current");
  });
});
