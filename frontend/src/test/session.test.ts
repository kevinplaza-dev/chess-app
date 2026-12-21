import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthSession } from "../auth/session";
import { userSchema } from "../types/api";
import { authResult, deferred, FakeBroadcastChannel, json, mockServer, stubFetch, withCsrf } from "./fixtures";

beforeEach(() => { vi.stubGlobal("BroadcastChannel", undefined); });
afterEach(() => { vi.useRealTimers(); });

describe("authentication session", () => {
  it("shares one refresh request among simultaneous callers", async () => {
    const fetchMock = stubFetch(withCsrf(() => json(authResult)));
    const session = new AuthSession();
    await Promise.all([session.restore(), session.restore(), session.restore()]);
    expect(fetchMock.mock.calls.filter(([path]) => String(path).endsWith("/refresh"))).toHaveLength(1);
    expect(session.getSnapshot().status).toBe("authenticated");
  });

  it("keeps tokens out of browser storage", async () => {
    mockServer();
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const session = new AuthSession();
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    expect(storage).not.toHaveBeenCalled();
    expect(session.getSnapshot()).not.toHaveProperty("access_token");
  });

  it("sends an authenticated keepalive DELETE immediately for the expected account", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    fetchMock.mockClear();
    const path = "/matchmaking/11111111-1111-4111-8111-111111111111";
    session.deleteOnExit(path, "other-account");
    expect(fetchMock).not.toHaveBeenCalled();
    session.deleteOnExit(path, authResult.user.id);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`/api/v1${path}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { Authorization: `Bearer ${authResult.access_token}` },
      keepalive: true,
    });
  });

  it("refreshes once and retries an API request after an expired access token", async () => {
    let attempts = 0;
    const fetchMock = stubFetch(withCsrf(path => {
      if (path.endsWith("/me")) {
        attempts += 1;
        return attempts === 1 ? json({ detail: "Expired" }, 401) : json(authResult.user);
      }
      return json({ ...authResult, access_token: path.endsWith("/refresh") ? "new-token" : "old-token" });
    }));
    const session = new AuthSession();
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    expect((await session.authorized("/auth/me", userSchema)).username).toBe("kevin");
    expect(attempts).toBe(2);
    const requests = fetchMock.mock.calls.filter(([path]) => String(path).endsWith("/me"));
    expect(new Headers(requests[1]?.[1]?.headers).get("Authorization")).toBe("Bearer new-token");
  });

  it("distinguishes a network failure from an anonymous session, after a minute of trying", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const session = new AuthSession();
    const restoring = session.restore();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(session.getSnapshot()).toMatchObject({ status: "loading", waking: true });
    await vi.advanceTimersByTimeAsync(10_000);
    await restoring;
    expect(fetchMock.mock.calls.length).toBeLessThan(20);
    expect(session.getSnapshot().status).toBe("error");
    expect(session.getSnapshot().error).toContain("Could not reach the server");
  });

  it.each([
    ["signed out", () => json({ detail: "Sign in again." }, 401), "anonymous"],
    ["signed in", () => json(authResult), "authenticated"],
  ])("waits out a server that is still starting, then finds the visitor %s", async (_name, answer, status) => {
    vi.useFakeTimers();
    let attempts = 0;
    stubFetch(withCsrf(() => {
      attempts += 1;
      return attempts <= 2 ? new Response("<html>Bad Gateway</html>", { status: attempts === 1 ? 502 : 504 }) : answer();
    }));
    const session = new AuthSession();
    const seen: string[] = [];
    session.subscribe(() => seen.push(session.getSnapshot().status));
    const restoring = session.restore();
    await vi.advanceTimersByTimeAsync(500);
    expect(session.getSnapshot()).toEqual({ status: "loading", user: null, error: null, waking: true });
    await vi.advanceTimersByTimeAsync(5_000);
    await restoring;
    expect(session.getSnapshot().status).toBe(status);
    expect(session.getSnapshot().waking).toBeUndefined();
    expect(seen).not.toContain("error");
  });

  it("stops waiting for a starting server once the visitor signs in", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(withCsrf(() => json({ detail: "Starting" }, 503)));
    const session = new AuthSession();
    const restoring = session.restore();
    await vi.advanceTimersByTimeAsync(500);
    fetchMock.mockImplementation(async (input) => json(String(input).endsWith("/csrf") ? { csrf_token: "t" } : authResult));
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    await restoring;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(session.getSnapshot().status).toBe("authenticated");
  });

  it("does not report successful logout when the server cannot be reached", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await expect(session.logout()).rejects.toThrow("Could not reach the server");
    expect(session.getSnapshot().status).toBe("authenticated");
  });

  it("rejects malformed successful responses", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => json({ unexpected: true })));
    const session = new AuthSession();
    await session.restore();
    expect(session.getSnapshot().status).toBe("error");
  });

  it("rejects a successful private response that arrives after logout", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    const delayed = deferred<Response>();
    fetchMock.mockImplementation(async (input) => {
      if (String(input).endsWith("/me")) return delayed.promise;
      if (String(input).endsWith("/csrf")) return json({ csrf_token: "test-csrf" });
      return json({ message: "Signed out" });
    });
    const privateRequest = session.authorized("/auth/me", userSchema);
    await session.logout();
    delayed.resolve(json(authResult.user));
    await expect(privateRequest).rejects.toThrow("Your session changed");
    expect(session.getSnapshot().status).toBe("anonymous");
  });

  it("does not refresh an old account's failed request after a new login", async () => {
    const fetchMock = mockServer();
    const session = new AuthSession();
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    const delayed = deferred<Response>();
    fetchMock.mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith("/csrf")) return json({ csrf_token: "test-csrf" });
      if (path.endsWith("/me")) return delayed.promise;
      return json({ ...authResult, user: { ...authResult.user, username: "second_player" } });
    });
    const oldRequest = session.authorized("/auth/me", userSchema);
    await session.login({ email: "second@example.com", password: "another passphrase" });
    delayed.resolve(json({ detail: "Expired" }, 401));
    await expect(oldRequest).rejects.toThrow("Your session changed");
    expect(session.getSnapshot().user?.username).toBe("second_player");
    expect(fetchMock.mock.calls.filter(([path]) => String(path).endsWith("/refresh"))).toHaveLength(0);
  });

  it("reuses an already refreshed token when a second 401 arrives late", async () => {
    const second = deferred<Response>();
    const fetchMock = stubFetch(withCsrf((path, options) => {
      if (path.endsWith("/login")) return json({ ...authResult, access_token: "old-token" });
      if (path.endsWith("/refresh")) return json({ ...authResult, access_token: "new-token" });
      if (new Headers(options?.headers).get("Authorization") === "Bearer new-token") {
        return json(authResult.user);
      }
      return path.endsWith("/second") ? second.promise : json({ detail: "Expired" }, 401);
    }));
    const session = new AuthSession();
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    const firstRequest = session.authorized("/first", userSchema);
    const secondRequest = session.authorized("/second", userSchema);
    await firstRequest;
    second.resolve(json({ detail: "Expired" }, 401));
    await secondRequest;
    expect(fetchMock.mock.calls.filter(([path]) => String(path).endsWith("/refresh"))).toHaveLength(1);
  });

  it("fails locally instead of sending an empty token after another request signed the user out", async () => {
    const delayed = deferred<Response>();
    const fetchMock = stubFetch(withCsrf(path => {
      if (path.endsWith("/login")) return json(authResult);
      if (path.endsWith("/second")) return delayed.promise;
      return json({ detail: "Expired" }, 401);
    }));
    const session = new AuthSession();
    await session.login({ email: "kevin@example.com", password: "a safe passphrase" });
    const second = session.authorized("/second", userSchema);
    // The first request's 401 and failed refresh clear the token while the second is still in flight.
    await expect(session.authorized("/first", userSchema)).rejects.toMatchObject({ status: 401 });
    expect(session.getSnapshot().status).toBe("anonymous");
    delayed.resolve(json({ detail: "Expired" }, 401));
    await expect(second).rejects.toMatchObject({ status: 401, message: "Sign in again." });
    const authHeaders = fetchMock.mock.calls.map(([, options]) => new Headers(options?.headers).get("Authorization"));
    expect(authHeaders).not.toContain("Bearer ");
    expect(fetchMock.mock.calls.filter(([path]) => String(path).endsWith("/second"))).toHaveLength(1);
  });

  it("synchronizes login and logout between tabs without broadcasting tokens", async () => {
    const posted = vi.spyOn(FakeBroadcastChannel.prototype, "postMessage");
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    mockServer();
    const first = new AuthSession();
    const second = new AuthSession();
    const stopFirst = first.start();
    const stopSecond = second.start();
    try {
      await vi.waitFor(() => expect(second.getSnapshot().status).toBe("anonymous"));
      await first.login({ email: "kevin@example.com", password: "a safe passphrase" });
      await vi.waitFor(() => expect(second.getSnapshot().status).toBe("authenticated"));
      await first.logout();
      await vi.waitFor(() => expect(second.getSnapshot().status).toBe("anonymous"));
      expect(posted.mock.calls).toEqual([[{ type: "changed" }], [{ type: "changed" }]]);
    } finally {
      stopFirst();
      stopSecond();
    }
  });
});
