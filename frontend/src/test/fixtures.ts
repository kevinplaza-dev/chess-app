import { act, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { START_FEN } from "../api/board";
import type { AuthResponse } from "../types/api";

export const authResult: AuthResponse = {
  access_token: "access-token-from-test-server",
  token_type: "bearer",
  expires_in: 300,
  session_id: "22222222-2222-4222-8222-222222222222",
  user: {
    id: "11111111-1111-4111-8111-111111111111",
    username: "kevin",
    email: "kevin@example.com",
    avatar_key: null,
    created_at: "2026-10-28T12:00:00Z",
    ratings: ["bullet", "blitz", "rapid"].map((speed) => ({
      speed: speed as "bullet" | "blitz" | "rapid", rating: 1200, wins: 0, losses: 0, draws: 0,
    })),
  },
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A promise with its resolve/reject handles, for responses a test releases by hand. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

type Handler = (path: string, init?: RequestInit) => Response | Promise<Response>;

/** Stubs fetch with a handler that sees the path as a string. */
export function stubFetch(handler: Handler) {
  const mock = vi.fn<typeof fetch>(async (input, init) => handler(String(input), init));
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** Answers the CSRF token request, passing every other request to the handler. */
export const withCsrf = (handler: Handler): Handler =>
  (path, init) => path.endsWith("/csrf") ? json({ csrf_token: "test-csrf" }) : handler(path, init);

type Route = (path: string, init?: RequestInit) => Response | Promise<Response> | undefined;

/** Fake auth server: `signedIn` or `refresh` decides the restored session, `extra` answers anything else first. */
export function mockServer({ rejectLogin = false, signedIn = false, refresh, extra }: {
  rejectLogin?: boolean; signedIn?: boolean; refresh?: () => Response | Promise<Response>; extra?: Route;
} = {}) {
  return stubFetch(withCsrf(async (path, init) => {
    const answer = await extra?.(path, init);
    if (answer) return answer;
    if (path.endsWith("/refresh")) {
      if (refresh) return refresh();
      return signedIn ? json(authResult) : json({ detail: "Please sign in again." }, 401);
    }
    if (path.endsWith("/login") || path.endsWith("/register")) {
      if (rejectLogin) return json({ detail: "Incorrect email or password." }, 401);
      signedIn = true;
      return json(authResult, path.endsWith("/register") ? 201 : 200);
    }
    if (path.endsWith("/logout")) {
      signedIn = false;
      return json({ message: "Signed out" });
    }
    if (path.includes("/history?")) return json({ items: [], page: 1, has_more: false });
    return json(authResult.user);
  }));
}

/** The 64 squares of the start position, a8 to h1 order as the server sends them. */
export const startBoard = [..."RNBQKBNRPPPPPPPP................................pppppppprnbqkbnr"];

export const gameId = "d34b8367-7ab5-4e6f-b55a-613562b9c9f1";
export const gamePosition = { fen: START_FEN, board: startBoard, turn: "w" as const, legal_moves: ["e2e3", "e2e4"], check: false, ending: null };
export const move = (n: number) => ({ uci: "e2e4", san: `m${n}`, request_id: `0707b229-57fa-4085-8a9e-229a8d3839${String(n).padStart(2, "0")}` });
/** A rated game in progress, seen by White, as the game socket sends it. */
export const liveGame = {
  type: "state", id: gameId, version: 2, color: "w", result: "*", status: "active",
  opponent: "blackplayer", rated: true, ai_level: null, position: gamePosition, moves: [move(0), move(1)],
  activity_version: 0, termination: null, draw_offer: null, presence: { white: true, black: true },
  forfeit: null, rematch: null, watchable: false,
};

/**
 * WebSocket double: stub it with `vi.stubGlobal("WebSocket", FakeSocket)` and read `FakeSocket.instances`.
 * `close()` fires `onclose` like a real socket; `open()` / `receive()` / `drop()` drive the server side.
 * In a test, simulate a server or network close with `drop()`, never `close()`: `close()` runs outside act(), and
 * setup.ts fails any test that prints an act() warning.
 */
export class FakeSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static readonly instances: FakeSocket[] = [];
  readonly sent: string[] = [];
  readyState = FakeSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public readonly url: string) { FakeSocket.instances.push(this); }
  send(value: string): void { this.sent.push(value); }
  /** The page closing its own socket; often runs inside React's effect cleanup, where a nested act() would warn. */
  close(code = 1006): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }
  /** The server or network closing the socket. */
  drop(code = 1006): void { act(() => this.close(code)); }
  open(): void { act(() => this.onopen?.()); }
  /** Delivers a frame; strings go through as-is, anything else as JSON. */
  receive(data: unknown): void {
    act(() => this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) } as MessageEvent));
  }
  frames(): unknown[] { return this.sent.map(value => JSON.parse(value) as unknown); }
  static latest(): FakeSocket {
    const socket = FakeSocket.instances.at(-1);
    if (!socket) throw new Error("No socket was opened");
    return socket;
  }
  /** Waits for the page's first socket and opens it. */
  static async opened(): Promise<FakeSocket> {
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.latest();
    socket.open();
    return socket;
  }
}

/** In-memory BroadcastChannel that delivers synchronously to the other open instances with the same name. */
export class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  closed = false;
  constructor(public readonly name: string) { FakeBroadcastChannel.instances.push(this); }
  postMessage(data: unknown): void {
    for (const other of FakeBroadcastChannel.instances) {
      if (other !== this && !other.closed && other.name === this.name) other.onmessage?.(new MessageEvent("message", { data }));
    }
  }
  close(): void { this.closed = true; }
}

// ---- Web Audio fake: records gain automation and source start/stop calls ----

type AudioCall = [string, ...number[]];
class FakeParam {
  value = 0;
  readonly calls: AudioCall[] = [];
  setValueAtTime(value: number, time: number) { this.calls.push(["set", value, time]); }
  linearRampToValueAtTime(value: number, time: number) { this.calls.push(["ramp", value, time]); }
  cancelScheduledValues(time: number) { this.calls.push(["cancel", time]); }
}
class HoldParam extends FakeParam {
  cancelAndHoldAtTime(time: number) { this.calls.push(["hold", time]); }
}
class FakeSource {
  buffer: { duration: number; url: string } | null = null;
  loop = false;
  started: number[] | null = null;
  stoppedAt: number | null = null;
  stopCalls = 0;
  throwOnStop = false;
  onended: (() => void) | null = null;
  connect<T>(node: T): T { return node; }
  start(...args: number[]) { this.started = args; }
  stop(time: number) {
    this.stopCalls += 1;
    this.stoppedAt = time;
    if (this.throwOnStop) throw new DOMException("already stopped", "InvalidStateError");
  }
}

/** What the fake context does (`state`, `unlocks`, `hold`, decodable `durations` by URL) and what it scheduled. */
export const audio = {
  state: "running" as "running" | "suspended",
  unlocks: true,
  hold: false,
  durations: {} as Record<string, number>,
  gains: [] as FakeParam[],
  sources: [] as FakeSource[],
  disconnects: [] as ReturnType<typeof vi.fn>[],
};

export class FakeAudioContext {
  state = audio.state;
  currentTime = 10;
  destination = {};
  resume() { if (audio.unlocks) this.state = "running"; return Promise.resolve(); }
  decodeAudioData(data: ArrayBuffer) {
    const url = new TextDecoder().decode(data);
    const duration = audio.durations[url];
    return duration ? Promise.resolve({ duration, url }) : Promise.reject(new Error("not audio"));
  }
  createGain() {
    const gain = audio.hold ? new HoldParam() : new FakeParam();
    const disconnect = vi.fn();
    audio.gains.push(gain);
    audio.disconnects.push(disconnect);
    return { gain, connect: <T,>(node: T) => node, disconnect };
  }
  createBufferSource() { const source = new FakeSource(); audio.sources.push(source); return source; }
}

/** Resets the fake (running, only the 6 s placeholder clips decodable) and installs it as AudioContext. */
export function installAudio(): void {
  for (const list of [audio.gains, audio.sources, audio.disconnects]) list.length = 0;
  Object.assign(audio, {
    state: "running", unlocks: true, hold: false,
    durations: { "/audio/placeholder/outcome-win.mp3": 6, "/audio/placeholder/outcome-draw.mp3": 6, "/audio/placeholder/outcome-loss.mp3": 6 },
  });
  vi.stubGlobal("AudioContext", FakeAudioContext);
}

/** jsdom has no <dialog> modal support: make showModal/close toggle the open attribute. */
export function installDialogPolyfill(): void {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
}

/** Pointer events for drag tests (jsdom lacks PointerEvent and pointer capture). */
export function installPointerPolyfill(): void {
  window.PointerEvent = MouseEvent as typeof PointerEvent;
  HTMLElement.prototype.setPointerCapture = vi.fn();
}

/** localStorage whose reads and writes throw, as in some private modes. */
export function blockStorage(): void {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "QuotaExceededError"); });
}
