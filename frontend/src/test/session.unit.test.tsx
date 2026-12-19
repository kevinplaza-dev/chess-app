import { render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "../auth/AuthProvider";
import { AuthSession, errorMessage } from "../auth/session";
import { userSchema } from "../types/api";
import { authResult, json, mockServer } from "./fixtures";
import { deferred } from "./unitFixtures";

const login = { email: "kevin@example.com", password: "a safe passphrase" };
const refreshCalls = (mock: ReturnType<typeof vi.fn<typeof fetch>>) =>
  mock.mock.calls.filter(([path]) => String(path).endsWith("/refresh")).length;

/** In-memory BroadcastChannel that delivers to the other instances with the same name. */
class Channel {
  static instances: Channel[] = [];
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  closed = false;
  constructor(public readonly name: string) { Channel.instances.push(this); }
  postMessage(data: unknown): void {
    for (const other of Channel.instances) {
      if (other !== this && !other.closed && other.name === this.name) other.onmessage?.(new MessageEvent("message", { data }));
    }
  }
  close(): void { this.closed = true; }
}

beforeEach(() => {
  Channel.instances = [];
  vi.stubGlobal("BroadcastChannel", undefined);
});

describe("AuthSession", () => {
  it("restores to anonymous on a 401 without showing an error", async () => {
    mockServer();
    const session = new AuthSession();
    expect(session.getSnapshot().status).toBe("loading");
    await session.restore();
    expect(session.getSnapshot()).toEqual({ status: "anonymous", user: null, error: null });
  });

  it("goes back to loading when retrying after an error", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const session = new AuthSession();
    await session.restore();
    expect(session.getSnapshot().status).toBe("error");
    const seen: string[] = [];
    session.subscribe(() => seen.push(session.getSnapshot().status));
    fetchMock.mockImplementation(async (input) => String(input).endsWith("/csrf") ? json({ csrf_token: "t" }) : json(authResult));
    await session.restore();
    expect(seen[0]).toBe("loading");
    expect(session.getSnapshot().status).toBe("authenticated");
  });

  it("notifies subscribers until they unsubscribe", async () => {
    mockServer();
    const session = new AuthSession();
    const listener = vi.fn();
    const unsubscribe = session.subscribe(listener);
    await session.login(login);
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    unsubscribe();
    await session.logout();
    expect(listener).not.toHaveBeenCalled();
  });

  it("registers through the register endpoint", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.register({ ...login, username: "kevin" });
    expect(fetchMock.mock.calls.map(([path]) => String(path))).toContain("/api/v1/auth/register");
    expect(session.getSnapshot().user?.username).toBe("kevin");
  });

  it("keeps the anonymous state when a login is rejected", async () => {
    mockServer({ rejectLogin: true });
    const session = new AuthSession();
    await session.restore();
    await expect(session.login(login)).rejects.toMatchObject({ status: 401, message: "Incorrect email or password." });
    expect(session.getSnapshot().status).toBe("anonymous");
  });

  it("refreshes a token that is about to expire before handing it out", async () => {
    let issued = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/csrf")) return json({ csrf_token: "t" });
      issued += 1;
      // The first token expires within the 15 s refresh margin.
      return json({ ...authResult, access_token: `token-${issued}`, expires_in: issued === 1 ? 10 : 300 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const session = new AuthSession();
    await session.login(login);
    await expect(session.accessTokenNow()).resolves.toBe("token-2");
    expect(refreshCalls(fetchMock)).toBe(1);
    await expect(session.accessTokenNow()).resolves.toBe("token-2");
    expect(refreshCalls(fetchMock)).toBe(1);
  });

  it("signs out locally when a needed refresh is refused", async () => {
    mockServer();
    const session = new AuthSession();
    await session.restore();
    await expect(session.accessTokenNow()).rejects.toMatchObject({ status: 401 });
    expect(session.getSnapshot().status).toBe("anonymous");
  });

  it("keeps the session when a refresh fails for another reason", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login(login);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await expect(session.accessTokenNow()).rejects.toMatchObject({ status: 0 });
    expect(session.getSnapshot().status).toBe("authenticated");
  });

  it("passes non-401 errors through without signing out", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login(login);
    fetchMock.mockImplementation(async () => json({ detail: "Not yours." }, 403));
    await expect(session.authorized("/games/x", userSchema)).rejects.toMatchObject({ status: 403, message: "Not yours." });
    expect(session.getSnapshot().status).toBe("authenticated");
    expect(refreshCalls(fetchMock)).toBe(0);
  });

  it("signs out when the retried request is still unauthorized", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login(login);
    fetchMock.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith("/csrf")) return json({ csrf_token: "t" });
      if (path.endsWith("/refresh")) return json(authResult);
      return json({ detail: "Revoked" }, 401);
    });
    await expect(session.authorized("/auth/me", userSchema)).rejects.toMatchObject({ status: 401 });
    expect(session.getSnapshot().status).toBe("anonymous");
    expect(refreshCalls(fetchMock)).toBe(1);
  });

  it("keeps the caller's options and headers while adding the bearer token", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login(login);
    await session.authorized("/games", userSchema, { method: "POST", body: "{}", headers: { "X-Request": "1" } });
    const init = fetchMock.mock.calls.at(-1)?.[1];
    const headers = new Headers(init?.headers);
    expect(init?.method).toBe("POST");
    expect(headers.get("X-Request")).toBe("1");
    expect(headers.get("Authorization")).toBe(`Bearer ${authResult.access_token}`);
  });

  it("reloads the signed-in user but ignores a different account", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login(login);
    fetchMock.mockImplementation(async () => json({ ...authResult.user, avatar_key: "v2" }));
    await session.reloadUser();
    expect(session.getSnapshot().user?.avatar_key).toBe("v2");
    fetchMock.mockImplementation(async () => json({ ...authResult.user, id: "99999999-9999-4999-8999-999999999999", username: "other" }));
    await session.reloadUser();
    expect(session.getSnapshot().user?.username).toBe("kevin");
  });

  it("does not reload after a logout overtakes it", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login(login);
    const reply = deferred<Response>();
    fetchMock.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith("/me")) return reply.promise;
      if (path.endsWith("/csrf")) return json({ csrf_token: "t" });
      return json({ message: "Signed out" });
    });
    const reload = session.reloadUser();
    await session.logout();
    reply.resolve(json(authResult.user));
    await expect(reload).rejects.toThrow("Your session changed");
    expect(session.getSnapshot().status).toBe("anonymous");
  });

  it("sends nothing on exit without a token and swallows a lost keepalive", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    session.deleteOnExit("/matchmaking/x", authResult.user.id);
    expect(fetchMock).not.toHaveBeenCalled();
    await session.login(login);
    fetchMock.mockRejectedValue(new TypeError("page closed"));
    expect(() => session.deleteOnExit("/matchmaking/x", authResult.user.id)).not.toThrow();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenLastCalledWith("/api/v1/matchmaking/x", expect.objectContaining({ keepalive: true }));
  });

  it("drops a refresh that finishes after a newer login", async () => {
    const pendingRefresh = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      if (path.endsWith("/csrf")) return json({ csrf_token: "t" });
      if (path.endsWith("/refresh")) return pendingRefresh.promise;
      return json({ ...authResult, user: { ...authResult.user, username: "newer" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    // Use the in-tab queue so the login is not blocked behind the refresh.
    const session = new AuthSession();
    const users: (string | undefined)[] = [];
    session.subscribe(() => users.push(session.getSnapshot().user?.username));
    const restoring = session.restore();
    await vi.waitFor(() => expect(refreshCalls(fetchMock)).toBe(1));
    const loggingIn = session.login(login);
    pendingRefresh.resolve(json(authResult));
    await restoring;
    await loggingIn;
    expect(session.getSnapshot().user?.username).toBe("newer");
    // The stale refresh never showed the old account, even briefly.
    expect(users).toEqual(["newer"]);
  });

  it("opens one channel for several consumers and closes it after the last", async () => {
    vi.stubGlobal("BroadcastChannel", Channel);
    mockServer();
    const session = new AuthSession();
    const stopA = session.start();
    const stopB = session.start();
    expect(Channel.instances).toHaveLength(1);
    expect(Channel.instances[0]?.name).toBe("chess-auth-events");
    stopA();
    expect(Channel.instances[0]?.closed).toBe(false);
    stopB();
    expect(Channel.instances[0]?.closed).toBe(true);
    await vi.waitFor(() => expect(session.getSnapshot().status).toBe("anonymous"));
  });

  it("ignores unrelated or malformed cross-tab messages", async () => {
    vi.stubGlobal("BroadcastChannel", Channel);
    const fetchMock = mockServer();
    const session = new AuthSession();
    const stop = session.start();
    await vi.waitFor(() => expect(session.getSnapshot().status).toBe("anonymous"));
    const before = refreshCalls(fetchMock);
    const sender = new Channel("chess-auth-events");
    for (const data of [null, "changed", { type: "other" }, { kind: "changed" }]) sender.postMessage(data);
    expect(refreshCalls(fetchMock)).toBe(before);
    expect(session.getSnapshot().status).toBe("anonymous");
    sender.postMessage({ type: "changed" });
    expect(session.getSnapshot().status).toBe("loading");
    await vi.waitFor(() => expect(refreshCalls(fetchMock)).toBe(before + 1));
    stop();
  });

  it("works without BroadcastChannel", async () => {
    mockServer();
    const session = new AuthSession();
    const stop = session.start();
    await vi.waitFor(() => expect(session.getSnapshot().status).toBe("anonymous"));
    expect(() => stop()).not.toThrow();
  });
});

describe("errorMessage", () => {
  it("uses an Error's message and a fallback for anything else", () => {
    expect(errorMessage(new Error("Boom"))).toBe("Boom");
    expect(errorMessage("Boom")).toBe("Something went wrong. Please try again.");
    expect(errorMessage(undefined)).toBe("Something went wrong. Please try again.");
  });
});

describe("AuthProvider", () => {
  it("refuses useAuth outside the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderHook(() => useAuth())).toThrow("useAuth must be used inside AuthProvider");
  });

  it("starts the session on mount, stops it on unmount and re-renders on changes", async () => {
    mockServer();
    const session = new AuthSession();
    const stop = vi.fn();
    const start = vi.spyOn(session, "start").mockImplementation(() => { void session.restore(); return stop; });
    function Probe() {
      const { status, user } = useAuth();
      return <p>{status}{user ? ` as ${user.username}` : ""}</p>;
    }
    const view = render(<AuthProvider session={session}><Probe /></AuthProvider>);
    expect(start).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("anonymous")).toBeInTheDocument();
    await session.login(login);
    expect(await screen.findByText("authenticated as kevin")).toBeInTheDocument();
    view.unmount();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
