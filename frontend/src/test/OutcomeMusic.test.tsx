import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { START_FEN } from "../api/board";
import {
  defaultMusicPrefs, loadMusicPrefs, musicStorageKey, outcomeClips, outcomeFor, parseMusicPrefs,
  playOutcomeMusic, resetOutcomeMusic, saveMusicPrefs,
} from "../audio/outcomeMusic";
import { AppearancePage } from "../pages/AppearancePage";
import { GamePage } from "../pages/GamePage";
import { FakeSocket, startBoard } from "./fixtures";

const auth = vi.hoisted(() => ({
  user: { id: "a470bb38-cf2d-428f-a238-8aa8fc16aaca", username: "black" },
  status: "authenticated",
  session: { authorized: () => Promise.resolve({ token: "access-token" }) },
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));

// ---- A small Web Audio fake that records what was scheduled ----

type Call = [string, ...number[]];
class FakeParam {
  value = 0;
  calls: Call[] = [];
  setValueAtTime(value: number, time: number) { this.calls.push(["set", value, time]); }
  linearRampToValueAtTime(value: number, time: number) { this.calls.push(["ramp", value, time]); }
  cancelScheduledValues(time: number) { this.calls.push(["cancel", time]); }
}
class FakeSource {
  buffer: { duration: number; url: string } | null = null;
  loop = false;
  started: number[] | null = null;
  stoppedAt: number | null = null;
  onended: (() => void) | null = null;
  connect<T>(node: T): T { return node; }
  start(...args: number[]) { this.started = args; }
  stop(time: number) { this.stoppedAt = time; }
}
let gains: FakeParam[] = [];
let sources: FakeSource[] = [];
let contextState: "running" | "suspended" = "running";
let resumeUnlocks = true;
let durations: Record<string, number> = {};

class FakeAudioContext {
  state = contextState;
  currentTime = 10;
  destination = {};
  resume() { if (resumeUnlocks) this.state = "running"; return Promise.resolve(); }
  decodeAudioData(data: ArrayBuffer) {
    const url = new TextDecoder().decode(data);
    const duration = durations[url];
    return duration ? Promise.resolve({ duration, url }) : Promise.reject(new Error("not audio"));
  }
  createGain() {
    const gain = new FakeParam(); gains.push(gain);
    return { gain, connect: <T,>(node: T) => node, disconnect: vi.fn() };
  }
  createBufferSource() { const source = new FakeSource(); sources.push(source); return source; }
}

beforeEach(() => {
  resetOutcomeMusic();
  localStorage.clear();
  gains = []; sources = []; contextState = "running"; resumeUnlocks = true;
  // Placeholders exist; your own clips are missing unless a test adds them.
  durations = { "/audio/placeholder/outcome-win.mp3": 6, "/audio/placeholder/outcome-draw.mp3": 6, "/audio/placeholder/outcome-loss.mp3": 6 };
  vi.stubGlobal("AudioContext", FakeAudioContext);
  // The fake server echoes the URL as the body; a missing file returns the SPA page, like Vite and nginx do.
  vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(
    new Response(durations[url] ? url : "<!doctype html>", { status: 200 }))));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const playedUrls = () => sources.map(source => source.buffer?.url);

describe("outcomeFor", () => {
  it("reads the server result from the player's side", () => {
    expect(outcomeFor({ result: "1-0", color: "w" })).toBe("win");
    expect(outcomeFor({ result: "1-0", color: "b" })).toBe("loss");
    expect(outcomeFor({ result: "0-1", color: "b", termination: "resignation" })).toBe("win");
    expect(outcomeFor({ result: "0-1", color: "w", termination: "timeout" })).toBe("loss");
    expect(outcomeFor({ result: "1/2-1/2", color: "b", termination: "stalemate" })).toBe("draw");
  });
  it("has no outcome while playing or for aborted games", () => {
    expect(outcomeFor({ result: "*", color: "w" })).toBeNull();
    expect(outcomeFor({ result: "*", color: "w", status: "aborted" })).toBeNull();
    expect(outcomeFor({ result: "1/2-1/2", color: "w", termination: "aborted" })).toBeNull();
    expect(outcomeFor({ result: "1-0", color: "w", status: "aborted" })).toBeNull();
  });
});

describe("music preferences", () => {
  it("defaults to on at 60% and falls back field by field", () => {
    expect(parseMusicPrefs(null)).toEqual(defaultMusicPrefs);
    expect(parseMusicPrefs("not json")).toEqual(defaultMusicPrefs);
    expect(parseMusicPrefs(JSON.stringify({ enabled: "no", volume: 30 }))).toEqual({ enabled: true, volume: 30 });
    expect(parseMusicPrefs(JSON.stringify({ enabled: false, volume: 900 }))).toEqual({ enabled: false, volume: 100 });
    expect(parseMusicPrefs(JSON.stringify({ volume: -4 }))).toEqual({ enabled: true, volume: 0 });
  });
  it("persists across visits", () => {
    saveMusicPrefs({ enabled: false, volume: 35 });
    expect(JSON.parse(localStorage.getItem(musicStorageKey) ?? "null")).toEqual({ enabled: false, volume: 35 });
    expect(loadMusicPrefs()).toEqual({ enabled: false, volume: 35 });
  });
  it("saves the switch and volume from the Appearance page", async () => {
    render(<MemoryRouter><AppearancePage /></MemoryRouter>);
    const slider = screen.getByRole("slider", { name: /Music volume/ });
    expect(slider).toHaveValue("60");
    fireEvent.change(slider, { target: { value: "55" } });
    expect(loadMusicPrefs()).toEqual({ enabled: true, volume: 55 });
    await userEvent.click(screen.getByRole("switch", { name: /Outcome music/ }));
    expect(loadMusicPrefs()).toEqual({ enabled: false, volume: 55 });
    expect(slider).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview win" })).toBeDisabled();
  });
  it("previews a clip from the settings and stops it", async () => {
    render(<MemoryRouter><AppearancePage /></MemoryRouter>);
    await userEvent.click(screen.getByRole("button", { name: "Preview loss" }));
    await waitFor(() => expect(playedUrls()).toEqual(["/audio/placeholder/outcome-loss.mp3"]));
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(sources[0]?.stoppedAt).toBeCloseTo(10.3);
  });
});

describe("playOutcomeMusic", () => {
  it("fades in over 1 s and out over the last 2 s, once, without looping", async () => {
    playOutcomeMusic("win", 50);
    await waitFor(() => expect(sources).toHaveLength(1));
    const [source] = sources;
    expect(source?.buffer?.url).toBe("/audio/placeholder/outcome-win.mp3");
    expect(source?.loop).toBe(false);
    expect(source?.started).toEqual([10, 0, 6]);
    expect(gains[0]?.calls).toEqual([["set", 0, 10], ["ramp", 0.5, 11], ["set", 0.5, 14], ["ramp", 0, 16]]);
  });

  it("plays your whole song, start to end, by default", async () => {
    durations["/audio/outcome-win.mp3"] = 214;
    playOutcomeMusic("win", 100);
    await waitFor(() => expect(sources).toHaveLength(1));
    expect(playedUrls()).toEqual(["/audio/outcome-win.mp3"]);
    expect(sources[0]?.started).toEqual([10, 0, 214]);
    expect(gains[0]?.calls).toEqual([["set", 0, 10], ["ramp", 1, 11], ["set", 1, 222], ["ramp", 0, 224]]);
  });

  it("plays a configured excerpt of your own song", async () => {
    durations["/audio/outcome-draw.mp3"] = 240;
    const saved = { ...outcomeClips.draw };
    outcomeClips.draw.start = 62; outcomeClips.draw.end = 84;
    try {
      playOutcomeMusic("draw", 100);
      await waitFor(() => expect(sources).toHaveLength(1));
      expect(playedUrls()).toEqual(["/audio/outcome-draw.mp3"]);
      expect(sources[0]?.started).toEqual([10, 62, 22]);
      expect(gains[0]?.calls.at(-1)).toEqual(["ramp", 0, 32]);
    } finally { Object.assign(outcomeClips.draw, saved); }
  });

  it("plays at most once per game and stops with a short fade", async () => {
    const stop = playOutcomeMusic("loss", 80, "game-1");
    playOutcomeMusic("loss", 80, "game-1");
    await waitFor(() => expect(sources).toHaveLength(1));
    stop();
    expect(sources[0]?.stoppedAt).toBeCloseTo(10.3);
    expect(gains[0]?.calls.slice(-3)).toEqual([["cancel", 10], ["set", 0, 10], ["ramp", 0, 10.3]]);
    playOutcomeMusic("loss", 80, "game-1");
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(sources).toHaveLength(1);
  });

  it("retries a clip that failed to load and ignores an excerpt that ends before it starts", async () => {
    delete durations["/audio/placeholder/outcome-win.mp3"];
    playOutcomeMusic("win", 60);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(sources).toHaveLength(0);
    durations["/audio/placeholder/outcome-win.mp3"] = 6;
    durations["/audio/outcome-win.mp3"] = 120;
    const saved = { ...outcomeClips.win };
    outcomeClips.win.start = 50; outcomeClips.win.end = 40;
    try {
      playOutcomeMusic("win", 60);
      await waitFor(() => expect(playedUrls()).toEqual(["/audio/placeholder/outcome-win.mp3"]));
    } finally { Object.assign(outcomeClips.win, saved); }
  });

  it("stays silent when the browser keeps audio locked or volume is zero", async () => {
    contextState = "suspended"; resumeUnlocks = false;
    vi.useFakeTimers();
    playOutcomeMusic("win", 60);
    await vi.advanceTimersByTimeAsync(1000);
    playOutcomeMusic("draw", 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sources).toHaveLength(0);
  });
});

// ---- In the game room ----

const gameId = "d34b8367-7ab5-4e6f-b55a-613562b9c9f1";
const position = { fen: START_FEN, board: startBoard, turn: "w" as const, legal_moves: ["e2e4"], check: false, ending: null };
const live = { type: "state", id: gameId, version: 1, color: "b", result: "*", position, moves: [], opponent: "white" };
const won = { ...live, version: 2, result: "0-1", status: "finished", termination: "resignation",
  position: { ...position, legal_moves: [] } };

async function openRoom() {
  FakeSocket.instances.length = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
  const view = render(<MemoryRouter initialEntries={[`/games/${gameId}`]}><Routes>
    <Route path="games/:id" element={<GamePage />} />
  </Routes></MemoryRouter>);
  await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
  const ws = FakeSocket.instances[0];
  if (!ws) throw new Error("Socket missing");
  act(() => ws.onopen?.());
  return { ws, view };
}

describe("outcome music in a game", () => {
  it("plays the win clip once when the game ends, despite repeated frames and reconnects", async () => {
    const { ws, view } = await openRoom();
    ws.receive(live);
    ws.receive(won);
    await waitFor(() => expect(sources).toHaveLength(1));
    expect(playedUrls()).toEqual(["/audio/placeholder/outcome-win.mp3"]);
    // Music never holds up what comes next: rematch, replay and leaving stay available while it plays.
    expect(screen.getByRole("link", { name: "Replay this game and download PGN" })).toBeVisible();
    ws.receive({ ...won, version: 2, activity_version: 1, rematch: { offer_from: null, game_id: null } });
    expect(screen.getByRole("button", { name: "Offer rematch" })).toBeEnabled();
    ws.receive(won); // Repeated event
    ws.receive({ ...won, version: 3 }); // Activity after the end (chat, rematch offer)
    act(() => ws.onclose?.({ code: 1006 } as CloseEvent)); // Reconnect
    view.rerender(<MemoryRouter initialEntries={[`/games/${gameId}`]}><Routes>
      <Route path="games/:id" element={<GamePage />} />
    </Routes></MemoryRouter>);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(sources).toHaveLength(1);
    // Leaving the outcome screen stops the music.
    view.unmount();
    expect(sources[0]?.stoppedAt).toBeCloseTo(10.3);
  });

  it("plays the loss and draw clips from the player's side", async () => {
    const { ws } = await openRoom();
    ws.receive(live);
    ws.receive({ ...won, result: "1-0", termination: "checkmate" });
    await waitFor(() => expect(playedUrls()).toEqual(["/audio/placeholder/outcome-loss.mp3"]));
  });

  it("is silent for aborted games, old results and when turned off", async () => {
    let room = await openRoom();
    room.ws.receive(live);
    room.ws.receive({ ...live, version: 2, status: "aborted", termination: "aborted" });
    room.view.unmount();
    resetOutcomeMusic();
    room = await openRoom();
    room.ws.receive(won); // Opening a game that had already ended
    room.view.unmount();
    resetOutcomeMusic();
    saveMusicPrefs({ enabled: false, volume: 60 });
    room = await openRoom();
    room.ws.receive(live);
    room.ws.receive(won);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(sources).toHaveLength(0);
  });
});
