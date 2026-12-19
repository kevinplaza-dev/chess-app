import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultMusicPrefs, loadMusicPrefs, musicStorageKey, outcomeClips, outcomeFor, parseMusicPrefs, playOutcomeMusic,
  primeOutcomeAudio, resetOutcomeMusic, saveMusicPrefs, useMusicPrefs,
} from "../audio/outcomeMusic";
import { audio, blockStorage, FakeAudioContext, installAudio } from "./fixtures";

const { sources, gains, disconnects } = audio;

const fetchMock = vi.fn((url: string) => Promise.resolve(
  audio.durations[url] ? new Response(url, { status: 200 }) : new Response("missing", { status: 404 })));

beforeEach(() => {
  resetOutcomeMusic();
  localStorage.clear();
  installAudio();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { resetOutcomeMusic(); vi.useRealTimers(); });

describe("outcomeFor edge cases", () => {
  it("has no outcome for an unknown result string", () => {
    expect(outcomeFor({ result: "2-0", color: "w" })).toBeNull();
  });
  it("ignores status and termination when they are missing or null", () => {
    expect(outcomeFor({ result: "0-1", color: "b", status: null, termination: null })).toBe("win");
    expect(outcomeFor({ result: "1/2-1/2", color: "w", status: "finished" })).toBe("draw");
  });
});

describe("music preferences edge cases", () => {
  it.each([
    [{ volume: 150 }, 100], [{ volume: -5 }, 0], [{ volume: 33.6 }, 34],
    [{ volume: Number.NaN }, 60], [{ volume: "80" }, 60], [{}, 60],
  ])("reads %j as volume %i", (saved, volume) => {
    // NaN is not valid JSON, so it is saved as null.
    expect(parseMusicPrefs(JSON.stringify(saved)).volume).toBe(volume);
  });

  it.each([null, "", "{oops", "true", "[1]"])("returns the defaults for %j", (raw) => {
    expect(parseMusicPrefs(raw)).toEqual(defaultMusicPrefs);
  });

  it("falls back to the defaults when storage is blocked", () => {
    blockStorage();
    expect(loadMusicPrefs()).toEqual(defaultMusicPrefs);
    expect(() => saveMusicPrefs({ enabled: false, volume: 10 })).not.toThrow();
  });

  it("keeps the hook in step with other tabs and saves its own changes", () => {
    const { result, unmount } = renderHook(() => useMusicPrefs());
    expect(result.current[0]).toEqual(defaultMusicPrefs);
    act(() => { result.current[1]({ volume: 25 }); });
    expect(result.current[0]).toEqual({ enabled: true, volume: 25 });
    expect(JSON.parse(localStorage.getItem(musicStorageKey) ?? "null")).toEqual({ enabled: true, volume: 25 });
    act(() => { dispatchEvent(new StorageEvent("storage", { key: "other", newValue: "{\"enabled\":false}" })); });
    expect(result.current[0].enabled).toBe(true);
    act(() => { dispatchEvent(new StorageEvent("storage", { key: musicStorageKey, newValue: "{\"enabled\":false,\"volume\":5}" })); });
    expect(result.current[0]).toEqual({ enabled: false, volume: 5 });
    unmount();
  });
});

describe("primeOutcomeAudio", () => {
  it("resumes a suspended context inside the gesture, once per state", () => {
    audio.state = "suspended";
    const resume = vi.spyOn(FakeAudioContext.prototype, "resume");
    primeOutcomeAudio();
    expect(resume).toHaveBeenCalledTimes(1);
    primeOutcomeAudio();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("does nothing without Web Audio", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(() => primeOutcomeAudio()).not.toThrow();
    expect(() => playOutcomeMusic("win", 50)()).not.toThrow();
  });
});

describe("playOutcomeMusic edge cases", () => {
  it("falls back to the placeholder when your file is missing (404)", async () => {
    playOutcomeMusic("loss", 50);
    await vi.waitFor(() => expect(sources).toHaveLength(1));
    expect(sources[0]?.buffer?.url).toBe("/audio/placeholder/outcome-loss.mp3");
  });

  it("plays nothing when neither file can be decoded, and tries again next time", async () => {
    audio.durations = {};
    playOutcomeMusic("draw", 50);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(sources).toHaveLength(0);
    audio.durations = { "/audio/placeholder/outcome-draw.mp3": 4 };
    playOutcomeMusic("draw", 50);
    await vi.waitFor(() => expect(sources).toHaveLength(1));
  });

  it("survives a network error while loading", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    playOutcomeMusic("win", 50);
    await vi.waitFor(() => expect(sources).toHaveLength(1));
    expect(sources[0]?.buffer?.url).toBe("/audio/placeholder/outcome-win.mp3");
  });

  it("falls back when an excerpt starts past the end of your file", async () => {
    const original = { ...outcomeClips.win };
    audio.durations[original.src] = 30;
    outcomeClips.win.start = 40;
    try {
      playOutcomeMusic("win", 50);
      await vi.waitFor(() => expect(sources).toHaveLength(1));
      expect(sources[0]?.buffer?.url).toBe("/audio/placeholder/outcome-win.mp3");
    } finally { Object.assign(outcomeClips.win, original); }
  });

  it("splits a very short clip's fades so they never overlap", async () => {
    audio.durations["/audio/placeholder/outcome-win.mp3"] = 1;
    playOutcomeMusic("win", 100);
    await vi.waitFor(() => expect(sources).toHaveLength(1));
    // currentTime is 10; the clip is 1 s long, so the fade-in peaks at its midpoint.
    expect(gains[0]?.calls).toEqual([["set", 0, 10], ["ramp", 1, 10.5], ["set", 1, 10.5], ["ramp", 0, 11]]);
  });

  it("stops the previous clip when a new one starts", async () => {
    playOutcomeMusic("win", 50, "game-1");
    await vi.waitFor(() => expect(sources).toHaveLength(1));
    playOutcomeMusic("loss", 50, "game-2");
    expect(sources[0]?.stopCalls).toBe(1);
    await vi.waitFor(() => expect(sources).toHaveLength(2));
  });

  it("does not start a clip that was stopped while loading", async () => {
    const stop = playOutcomeMusic("win", 50);
    stop();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sources).toHaveLength(0);
  });

  it("holds the current level with cancelAndHoldAtTime where available and tolerates an ended source", async () => {
    audio.hold = true;
    const stop = playOutcomeMusic("win", 50);
    await vi.waitFor(() => expect(sources).toHaveLength(1));
    const source = sources[0];
    if (!source) throw new Error("no source");
    source.throwOnStop = true;
    expect(() => stop()).not.toThrow();
    expect(gains[0]?.calls.slice(-2)).toEqual([["hold", 10], ["ramp", 0, 10.3]]);
  });

  it("disconnects when the clip ends and lets a later stop be a no-op", async () => {
    const stop = playOutcomeMusic("win", 50);
    await vi.waitFor(() => expect(sources).toHaveLength(1));
    sources[0]?.onended?.();
    expect(disconnects[0]).toHaveBeenCalled();
    expect(() => stop()).not.toThrow();
  });

  it("gives up after 500 ms when the browser never unlocks audio", async () => {
    vi.useFakeTimers();
    class Locked extends FakeAudioContext {
      override state: "running" | "suspended" = "suspended";
      override resume() { return new Promise<void>(() => undefined); }
    }
    vi.stubGlobal("AudioContext", Locked);
    playOutcomeMusic("win", 50);
    await vi.advanceTimersByTimeAsync(600);
    expect(fetchMock).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(sources).toHaveLength(0);
  });
});
