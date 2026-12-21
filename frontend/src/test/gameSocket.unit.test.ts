import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { openGameSocket } from "../api/gameSocket";
import { deferred, FakeSocket } from "./fixtures";

type Options = Parameters<typeof openGameSocket>[0];

function open(overrides: Partial<Options> = {}) {
  const options = {
    path: "/games/abc/ws",
    auth: vi.fn<Options["auth"]>(async () => ({ token: "secret-token" })),
    onFrame: vi.fn<Options["onFrame"]>(() => true),
    onError: vi.fn<Options["onError"]>(),
    onRetry: vi.fn<Options["onRetry"]>(),
    ...overrides,
  };
  const stop = openGameSocket(options);
  return { ...options, stop };
}

/** Lets the async connect() reach `new WebSocket`. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  FakeSocket.instances.length = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => { vi.useRealTimers(); });

describe("openGameSocket", () => {
  it("connects under /api/v1 with credentials only in the first frame", async () => {
    const onSocket = vi.fn();
    const socket = open({ onSocket });
    await settle();
    const ws = FakeSocket.latest();
    expect(ws.url).toBe(`ws://${location.host}/api/v1/games/abc/ws`);
    expect(ws.url).not.toContain("secret");
    expect(onSocket).toHaveBeenCalledWith(ws);
    expect(ws.sent).toEqual([]);
    ws.open();
    expect(ws.frames()).toEqual([{ type: "auth", token: "secret-token" }]);
    socket.stop();
  });

  it("skips heartbeats and hands every other frame to onFrame", async () => {
    const socket = open();
    await settle();
    const ws = FakeSocket.latest();
    ws.open();
    ws.receive({ type: "heartbeat" });
    expect(socket.onFrame).not.toHaveBeenCalled();
    ws.receive({ type: "state", version: 1 });
    expect(socket.onFrame).toHaveBeenCalledExactlyOnceWith({ type: "state", version: 1 });
    socket.stop();
  });

  it.each([
    ["unparseable JSON", "{not json", undefined],
    ["a frame the page rejects", { type: "weird" }, () => { throw new Error("bad frame"); }],
  ])("reports %s and drops the connection", async (_name, frame, onFrame) => {
    const socket = open(onFrame ? { onFrame } : {});
    await settle();
    const ws = FakeSocket.latest();
    ws.receive(frame);
    expect(socket.onError).toHaveBeenCalledWith("Invalid server message");
    expect(ws.readyState).toBe(FakeSocket.CLOSED);
    expect(socket.onRetry).toHaveBeenCalledTimes(1);
    socket.stop();
  });

  it("reconnects with doubling backoff capped at 15 s, fetching fresh auth each time", async () => {
    const socket = open({ onFrame: () => false });
    await settle();
    const delays = [1000, 2000, 4000, 8000, 15000, 15000];
    for (const [attempt, delay] of delays.entries()) {
      FakeSocket.latest().drop(1011);
      expect(socket.onRetry).toHaveBeenCalledTimes(attempt + 1);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(FakeSocket.instances).toHaveLength(attempt + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSocket.instances).toHaveLength(attempt + 2);
    }
    expect(socket.auth).toHaveBeenCalledTimes(delays.length + 1);
    socket.stop();
  });

  it("adds random jitter (up to 500 ms) to the delay", async () => {
    vi.mocked(Math.random).mockReturnValue(0.5);
    const socket = open();
    await settle();
    FakeSocket.latest().drop(1006);
    await vi.advanceTimersByTimeAsync(1249);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(2);
    socket.stop();
  });

  it("resets the backoff once a frame confirms the connection", async () => {
    let confirm = false;
    const socket = open({ onFrame: () => confirm });
    await settle();
    FakeSocket.latest().drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    FakeSocket.latest().drop(1006);
    await vi.advanceTimersByTimeAsync(2000);
    confirm = true;
    FakeSocket.latest().receive({ type: "state" });
    FakeSocket.latest().drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances).toHaveLength(4);
    socket.stop();
  });

  it("reconnects at once when the browser is back online, and only once", async () => {
    const socket = open({ onFrame: () => false });
    await settle();
    for (const delay of [1000, 2000, 4000]) {
      FakeSocket.latest().drop(1006);
      await vi.advanceTimersByTimeAsync(delay);
    }
    FakeSocket.latest().drop(1006); // The next retry would wait 8 s.
    expect(FakeSocket.instances).toHaveLength(4);
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(FakeSocket.instances).toHaveLength(5);
    window.dispatchEvent(new Event("online")); // Nothing is waiting now.
    await vi.advanceTimersByTimeAsync(8000);
    expect(FakeSocket.instances).toHaveLength(5);
    socket.stop();
  });

  it("does not reconnect on `online` after stopping for good", async () => {
    const refused = open({ onClose: () => true });
    await settle();
    FakeSocket.latest().drop(1008);
    const left = open();
    await settle();
    FakeSocket.latest().drop(1006);
    left.stop();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    refused.stop();
  });

  it("stops for good when onClose says so, passing the close code", async () => {
    const onClose = vi.fn((code: number) => code === 4403);
    const socket = open({ onClose });
    await settle();
    FakeSocket.latest().drop(4403);
    expect(onClose).toHaveBeenCalledWith(4403);
    expect(socket.onRetry).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("reports a failed auth fetch and retries unless onConnectFailure stops it", async () => {
    const auth = vi.fn<Options["auth"]>()
      .mockRejectedValueOnce(new ApiError(0, "Could not reach the server."))
      .mockRejectedValueOnce(new ApiError(401, "Please sign in again."));
    const onConnectFailure = vi.fn((failure: unknown) => failure instanceof ApiError && failure.status === 401);
    const socket = open({ auth, onConnectFailure });
    await settle();
    expect(socket.onError).toHaveBeenCalledWith("Could not reach the server.");
    expect(socket.onRetry).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.onError).toHaveBeenLastCalledWith("Please sign in again.");
    expect(socket.onRetry).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("uses a generic message for non-Error failures", async () => {
    const socket = open({ auth: () => Promise.reject("nope") });
    await settle();
    expect(socket.onError).toHaveBeenCalledWith("Something went wrong. Try again.");
    socket.stop();
  });

  it("closes a socket that does not answer within 10 s, and one that goes quiet for 45 s", async () => {
    const socket = open();
    await settle();
    const first = FakeSocket.latest();
    await vi.advanceTimersByTimeAsync(9999);
    expect(first.readyState).toBe(FakeSocket.OPEN);
    await vi.advanceTimersByTimeAsync(1);
    expect(first.readyState).toBe(FakeSocket.CLOSED);

    await vi.advanceTimersByTimeAsync(1000);
    const second = FakeSocket.latest();
    expect(second).not.toBe(first);
    second.open();
    await vi.advanceTimersByTimeAsync(5000);
    second.receive({ type: "heartbeat" });
    await vi.advanceTimersByTimeAsync(44_999);
    expect(second.readyState).toBe(FakeSocket.OPEN);
    await vi.advanceTimersByTimeAsync(1);
    expect(second.readyState).toBe(FakeSocket.CLOSED);
    socket.stop();
  });

  it("closes on a socket error so the normal reconnect runs", async () => {
    const socket = open();
    await settle();
    FakeSocket.latest().onerror?.();
    expect(FakeSocket.latest().readyState).toBe(FakeSocket.CLOSED);
    expect(socket.onRetry).toHaveBeenCalledTimes(1);
    socket.stop();
  });

  it("ignores frames from a replaced socket", async () => {
    const socket = open();
    await settle();
    const old = FakeSocket.latest();
    const oldHandler = old.onmessage;
    old.drop(1006);
    await vi.advanceTimersByTimeAsync(1000);
    oldHandler?.({ data: JSON.stringify({ type: "state", stale: true }) } as MessageEvent);
    expect(socket.onFrame).not.toHaveBeenCalled();
    socket.stop();
  });

  it("stop closes the socket, cancels a pending retry and ignores late auth", async () => {
    const socket = open();
    await settle();
    const ws = FakeSocket.latest();
    socket.stop();
    expect(ws.readyState).toBe(FakeSocket.CLOSED);
    expect(socket.onRetry).not.toHaveBeenCalled();

    const pendingAuth = deferred<Record<string, unknown>>();
    const late = open({ auth: () => pendingAuth.promise });
    late.stop();
    pendingAuth.resolve({ token: "t" });
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    const failing = deferred<Record<string, unknown>>();
    const failed = open({ auth: () => failing.promise });
    failed.stop();
    failing.reject(new Error("late failure"));
    await settle();
    expect(failed.onError).not.toHaveBeenCalled();
  });

  it("does not reconnect after stop when a retry was already scheduled", async () => {
    const socket = open();
    await settle();
    FakeSocket.latest().drop(1006);
    socket.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("ignores frames that arrive after stop", async () => {
    const socket = open();
    await settle();
    const ws = FakeSocket.latest();
    const handler = ws.onmessage;
    socket.stop();
    handler?.({ data: JSON.stringify({ type: "state" }) } as MessageEvent);
    expect(socket.onFrame).not.toHaveBeenCalled();
  });
});
