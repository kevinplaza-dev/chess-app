// Outcome music: one short clip when a game you played ends.
// Win sounds triumphant, a draw honourable and a loss reflective. It plays once and never loops.
//
// The clips are local files. Your own clips go in frontend/public/audio/
// (gitignored, see docs/OUTCOME_MUSIC.md); when one is missing we fall back to
// the short original placeholder tones in public/audio/placeholder/.
// Playback uses Web Audio so the fades and volume also work on iPhone, where
// an <audio> element's volume is read-only.
import { useCallback, useEffect, useState } from "react";

export type Outcome = "win" | "draw" | "loss";

/**
 * Which part of your own file to play, in seconds. By default the whole song, start to end.
 * To play an excerpt instead, set e.g. `start: 62, end: 84` (no need to trim the file).
 */
export const outcomeClips: Record<Outcome, { src: string; start: number; end: number }> = {
  win: { src: "/audio/outcome-win.mp3", start: 0, end: Infinity },
  draw: { src: "/audio/outcome-draw.mp3", start: 0, end: Infinity },
  loss: { src: "/audio/outcome-loss.mp3", start: 0, end: Infinity },
};
const placeholder = (outcome: Outcome) => `/audio/placeholder/outcome-${outcome}.mp3`;

export const FADE_IN = 1;
export const FADE_OUT = 2;
const STOP_FADE = 0.3; // Short fade when leaving the page, so the cut does not click.

/** The result from this player's side, from the server's game state. Null while playing or when aborted. */
export function outcomeFor(state: {
  result: string; color: "w" | "b"; status?: string | null | undefined; termination?: string | null | undefined;
}): Outcome | null {
  if (state.status === "aborted" || state.termination === "aborted" || state.result === "*") return null;
  if (state.result === "1/2-1/2") return "draw";
  if (state.result !== "1-0" && state.result !== "0-1") return null;
  return (state.result === "1-0") === (state.color === "w") ? "win" : "loss";
}

// ---- Preferences (saved on this device, like the appearance settings) ----

export type MusicPrefs = { enabled: boolean; volume: number };
export const defaultMusicPrefs: MusicPrefs = { enabled: true, volume: 60 };
export const musicStorageKey = "chess-room-audio";

export function parseMusicPrefs(raw: string | null): MusicPrefs {
  try {
    const saved: unknown = JSON.parse(raw ?? "null");
    if (typeof saved !== "object" || saved === null) return defaultMusicPrefs;
    const { enabled, volume } = saved as Record<string, unknown>;
    return {
      enabled: typeof enabled === "boolean" ? enabled : defaultMusicPrefs.enabled,
      volume: typeof volume === "number" && Number.isFinite(volume)
        ? Math.round(Math.min(100, Math.max(0, volume))) : defaultMusicPrefs.volume,
    };
  } catch {
    return defaultMusicPrefs;
  }
}

export function loadMusicPrefs(): MusicPrefs {
  try { return parseMusicPrefs(localStorage.getItem(musicStorageKey)); }
  catch { return defaultMusicPrefs; } // Storage can be blocked (private mode, policies).
}

export function saveMusicPrefs(prefs: MusicPrefs): void {
  try { localStorage.setItem(musicStorageKey, JSON.stringify(prefs)); }
  catch { /* The choice still applies for this visit. */ }
}

/** Saved music preferences, kept in step with other tabs. */
export function useMusicPrefs(): [MusicPrefs, (change: Partial<MusicPrefs>) => void] {
  const [prefs, setPrefs] = useState(loadMusicPrefs);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === musicStorageKey) setPrefs(parseMusicPrefs(event.newValue)); };
    addEventListener("storage", sync);
    return () => removeEventListener("storage", sync);
  }, []);
  const update = useCallback((change: Partial<MusicPrefs>) => {
    setPrefs(current => {
      const next = { ...current, ...change };
      saveMusicPrefs(next);
      return next;
    });
  }, []);
  return [prefs, update];
}

// ---- Playback ----

let context: AudioContext | null = null;
let stopCurrent: (() => void) | null = null;
const played = new Set<string>();
const clips = new Map<Outcome, Promise<{ buffer: AudioBuffer; start: number; end: number } | null>>();

function audioContext(): AudioContext | null {
  if (!context && typeof AudioContext === "function") context = new AudioContext();
  return context;
}

/**
 * Unlocks audio inside a click or key press. Browsers only allow sound after the
 * person has interacted with the page; Safari needs the unlock to happen in the gesture itself.
 */
export function primeOutcomeAudio(): void {
  const ctx = audioContext();
  if (ctx?.state === "suspended") ctx.resume().catch(() => undefined);
}

async function decode(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
  try {
    const response = await fetch(url);
    // A missing file can come back as the app's index.html, so decoding is the real check.
    return response.ok ? await ctx.decodeAudioData(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

function loadClip(ctx: AudioContext, outcome: Outcome) {
  let clip = clips.get(outcome);
  if (!clip) {
    clip = (async () => {
      const own = outcomeClips[outcome];
      const buffer = await decode(ctx, own.src);
      if (buffer && own.start >= 0 && own.start < Math.min(own.end, buffer.duration)) return { buffer, start: own.start, end: Math.min(own.end, buffer.duration) };
      const fallback = await decode(ctx, placeholder(outcome));
      return fallback ? { buffer: fallback, start: 0, end: fallback.duration } : null;
    })();
    clips.set(outcome, clip);
    // Don't remember a failure (offline, server restart): try again next time.
    void clip.then(result => { if (!result) clips.delete(outcome); });
  }
  return clip;
}

/**
 * Plays the outcome music once with a 1 s fade-in and a 2 s fade-out, never looping.
 * With a game id it plays at most once per game, however often it is called.
 * Returns a function that stops it with a short fade.
 */
export function playOutcomeMusic(outcome: Outcome, volume: number, gameId?: string): () => void {
  if (volume <= 0) return () => undefined;
  if (gameId) {
    if (played.has(gameId)) return () => undefined;
    played.add(gameId);
  }
  stopCurrent?.();
  let stopped = false;
  let fadeOut: () => void = () => undefined;
  const stop = () => {
    stopped = true;
    fadeOut();
    if (stopCurrent === stop) stopCurrent = null;
  };
  stopCurrent = stop;

  void (async () => {
    try {
      const ctx = audioContext();
      if (!ctx) return;
      // Never force sound: if the browser keeps audio locked, the music is simply skipped.
      if (ctx.state !== "running") {
        await Promise.race([ctx.resume().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 500))]);
      }
      const clip = await loadClip(ctx, outcome);
      if (stopped || !clip || ctx.state !== "running") return;

      const length = clip.end - clip.start;
      if (length <= 0) return;
      const level = volume / 100;
      const gain = ctx.createGain();
      const source = ctx.createBufferSource();
      source.buffer = clip.buffer;
      source.connect(gain).connect(ctx.destination);
      const t0 = ctx.currentTime;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(level, t0 + Math.min(FADE_IN, length / 2));
      gain.gain.setValueAtTime(level, t0 + Math.max(Math.min(FADE_IN, length / 2), length - FADE_OUT));
      gain.gain.linearRampToValueAtTime(0, t0 + length);
      source.onended = () => { gain.disconnect(); if (stopCurrent === stop) stopCurrent = null; };
      source.start(t0, clip.start, length);

      fadeOut = () => {
        const now = ctx.currentTime;
        // Hold the level reached so far (older Safari lacks cancelAndHoldAtTime and reports .value late).
        if (typeof gain.gain.cancelAndHoldAtTime === "function") gain.gain.cancelAndHoldAtTime(now);
        else { gain.gain.cancelScheduledValues(now); gain.gain.setValueAtTime(gain.gain.value, now); }
        gain.gain.linearRampToValueAtTime(0, now + STOP_FADE);
        try { source.stop(now + STOP_FADE); } catch { /* Already ended. */ }
      };
    } catch {
      // Audio is a nice-to-have: any failure just means no music.
    }
  })();
  return stop;
}

/** Test hook: forget played games, cached clips and the audio context. */
export function resetOutcomeMusic(): void {
  stopCurrent?.();
  played.clear();
  clips.clear();
  context = null;
}
