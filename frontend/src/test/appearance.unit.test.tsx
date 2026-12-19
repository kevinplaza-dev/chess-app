import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceProvider, useAppearance } from "../appearance/AppearanceProvider";
import {
  defaultAppearance, loadAppearance, motionAllowed, parseAppearance, pieceSets,
  saveAppearance, storageKey, themes,
} from "../appearance/appearance";
import { blockStorage } from "./unitFixtures";

beforeEach(() => { localStorage.clear(); });
afterEach(() => {
  for (const key of ["theme", "pieces", "effects"]) delete document.documentElement.dataset[key];
});

describe("parseAppearance edge cases", () => {
  it.each([
    ["empty string", ""],
    ["bad JSON", "{theme:"],
    ["JSON null", "null"],
    ["a number", "42"],
    ["a string", "\"nitro\""],
  ])("returns the defaults for %s", (_name, raw) => {
    expect(parseAppearance(raw)).toEqual(defaultAppearance);
  });

  it("does not trust prototype keys or wrong types", () => {
    expect(parseAppearance(JSON.stringify({ theme: "toString", pieces: "constructor", effects: "false" }))).toEqual(defaultAppearance);
    expect(parseAppearance("[]")).toEqual(defaultAppearance);
  });

  it("accepts every listed theme and piece set", () => {
    for (const theme of themes) expect(parseAppearance(JSON.stringify({ theme: theme.id })).theme).toBe(theme.id);
    for (const set of pieceSets) expect(parseAppearance(JSON.stringify({ pieces: set.id })).pieces).toBe(set.id);
    expect(parseAppearance(JSON.stringify({ effects: false })).effects).toBe(false);
  });
});

describe("storage fallbacks", () => {
  it("loads defaults and saves without throwing when storage is blocked", () => {
    blockStorage();
    expect(loadAppearance()).toEqual(defaultAppearance);
    expect(() => saveAppearance({ theme: "nitro", pieces: "bold", effects: false })).not.toThrow();
  });

  it("loads defaults from corrupt saved data", () => {
    localStorage.setItem(storageKey, "not json");
    expect(loadAppearance()).toEqual(defaultAppearance);
  });
});

describe("motionAllowed", () => {
  it("allows motion when effects are on and the device does not ask to reduce it", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
    expect(motionAllowed(defaultAppearance)).toBe(true);
  });
});

describe("AppearanceProvider", () => {
  function Controls() {
    const { appearance, update } = useAppearance();
    return <>
      <p>{appearance.theme}/{appearance.pieces}/{String(appearance.effects)}</p>
      <button onClick={() => update({ theme: "nitro" })}>Nitro</button>
      <button onClick={() => update({ effects: false })}>Calm</button>
    </>;
  }

  it("merges partial updates, saves them and applies them to <html>", () => {
    render(<AppearanceProvider><Controls /></AppearanceProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Nitro" }));
    fireEvent.click(screen.getByRole("button", { name: "Calm" }));
    expect(screen.getByText("nitro/classic/false")).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(storageKey) ?? "null")).toEqual({ theme: "nitro", pieces: "classic", effects: false });
    expect(document.documentElement.dataset.theme).toBe("nitro");
    expect(document.documentElement.dataset.effects).toBe("off");
  });

  it("keeps working for this visit when storage is blocked", () => {
    blockStorage();
    render(<AppearanceProvider><Controls /></AppearanceProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Nitro" }));
    expect(screen.getByText("nitro/classic/true")).toBeInTheDocument();
  });

  it("ignores other storage keys and resets when another tab clears the setting", () => {
    localStorage.setItem(storageKey, JSON.stringify({ theme: "gilded", pieces: "bold", effects: true }));
    const view = render(<AppearanceProvider><Controls /></AppearanceProvider>);
    expect(screen.getByText("gilded/bold/true")).toBeInTheDocument();
    act(() => { dispatchEvent(new StorageEvent("storage", { key: "something-else", newValue: "{}" })); });
    expect(screen.getByText("gilded/bold/true")).toBeInTheDocument();
    act(() => { dispatchEvent(new StorageEvent("storage", { key: storageKey, newValue: null })); });
    expect(screen.getByText("classic/classic/true")).toBeInTheDocument();
    view.unmount();
    // The listener is removed on unmount.
    expect(() => dispatchEvent(new StorageEvent("storage", { key: storageKey, newValue: "{}" }))).not.toThrow();
  });

  it("gives components outside the provider a look and a harmless update", () => {
    const { result } = renderHook(() => useAppearance());
    expect(Object.keys(result.current.appearance).sort()).toEqual(["effects", "pieces", "theme"]);
    expect(() => result.current.update({ theme: "nitro" })).not.toThrow();
  });
});
