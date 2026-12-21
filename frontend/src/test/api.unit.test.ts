import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { authenticate, signOut } from "../api/auth";
import { boardSchema, loadPosition, squareName, START_FEN, uciSchema } from "../api/board";
import { request } from "../api/client";
import { historySchema, replayPosition, replaySchema, resultLabel } from "../api/history";
import { getLeaderboard, leaderboardSchema } from "../api/leaderboard";
import {
  AVATAR_MAX_BYTES, AVATAR_SIZE_ERROR, AVATAR_TYPE_ERROR, avatarFileError, deleteAvatar, getProfile,
  getRatingHistory, speedLabel, SPEEDS, uploadAvatar,
} from "../api/players";
import { messageSchema } from "../types/api";
import { authResult, deferred, json, startBoard, stubFetch, withCsrf } from "./fixtures";

const lastInit = (mock: ReturnType<typeof vi.fn<typeof fetch>>, index = -1) => mock.mock.calls.at(index)?.[1];
const paths = (mock: ReturnType<typeof vi.fn<typeof fetch>>) => mock.mock.calls.map(([path]) => String(path));

afterEach(() => {
  Reflect.deleteProperty(navigator, "locks");
});

describe("request", () => {
  it("prefixes the API path, asks for JSON and sends same-origin cookies with a default timeout", async () => {
    const mock = stubFetch(() => json({ message: "ok" }));
    await expect(request("/ping", messageSchema)).resolves.toEqual({ message: "ok" });
    expect(paths(mock)).toEqual(["/api/v1/ping"]);
    const init = lastInit(mock);
    const headers = new Headers(init?.headers);
    expect(headers.get("Accept")).toBe("application/json");
    expect(headers.has("Content-Type")).toBe(false);
    expect(init?.credentials).toBe("same-origin");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps caller headers alongside its own", async () => {
    const mock = stubFetch(() => json({ message: "ok" }));
    await request("/ping", messageSchema, { headers: { "X-CSRF-Token": "abc", Accept: "text/html" } });
    const headers = new Headers(lastInit(mock)?.headers);
    expect(headers.get("X-CSRF-Token")).toBe("abc");
    expect(headers.get("Accept")).toBe("application/json");
  });

  it("turns a network failure into a friendly status-0 error", async () => {
    stubFetch(() => { throw new TypeError("Failed to fetch"); });
    await expect(request("/ping", messageSchema)).rejects.toMatchObject({
      name: "ApiError", status: 0, message: "Could not reach the server. Check your connection and try again.",
    });
  });

  it("treats an aborted request like a lost connection", async () => {
    const controller = new AbortController();
    stubFetch((_path, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const pending = expect(request("/slow", messageSchema, { signal: controller.signal })).rejects.toMatchObject({ name: "ApiError", status: 0 });
    controller.abort();
    await pending;
  });

  it("returns undefined for 204 No Content without reading a body", async () => {
    stubFetch(() => new Response(null, { status: 204 }));
    await expect(request("/thing", z.undefined(), { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("uses the server's string detail and keeps the status", async () => {
    stubFetch(() => json({ detail: "That game is already over." }, 409));
    await expect(request("/games/1/move", messageSchema)).rejects.toMatchObject({
      name: "ApiError", status: 409, message: "That game is already over.", fields: {},
    });
  });

  it.each([
    ["no detail", {}],
    ["a null body", null],
    ["a non-string detail", { detail: { nested: true } }],
  ])("falls back to a generic message for %s", async (_name, body) => {
    stubFetch(() => json(body, 400));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({
      name: "ApiError", status: 400, message: "Check the highlighted fields and try again.",
    });
  });

  it("maps every known body field of a 422 and skips malformed entries", async () => {
    stubFetch(() => json({ detail: [
      null, "text", { msg: "no loc" }, { loc: "body" },
      { loc: ["body", "username"] }, { loc: ["body", "password"] }, { loc: ["body", "email"] },
    ] }, 422));
    await expect(request("/auth/register", messageSchema)).rejects.toMatchObject({ name: "ApiError", status: 422, fields: {
      username: "Use 3–24 letters, numbers or underscores.",
      email: "Enter a valid email address.",
      password: expect.stringContaining("password's length") as string,
    } });
  });

  it("says when a username is refused rather than badly formed", async () => {
    stubFetch(() => json({ detail: [{ loc: ["body", "username"], type: "username_not_allowed" }] }, 422));
    await expect(request("/auth/register", messageSchema)).rejects.toMatchObject({
      status: 422, fields: { username: "That username isn't allowed. Choose a different one." },
    });
  });

  it("only reads field errors from 422 responses", async () => {
    stubFetch(() => json({ detail: [{ loc: ["body", "email"] }] }, 400));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({ name: "ApiError", fields: {} });
  });

  it.each(["0", "-3", "1.5", "soon", "86401"])("ignores an out-of-range Retry-After of %s", async (value) => {
    stubFetch(() => new Response(JSON.stringify({ detail: "Slow down." }), { status: 429, headers: { "Retry-After": value } }));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({ name: "ApiError", message: "Slow down." });
  });

  it.each([
    ["1", "Slow down. Try again in 1 second."],
    ["59", "Slow down. Try again in 59 seconds."],
    ["60", "Slow down. Try again in 1 minute."],
    ["61", "Slow down. Try again in 2 minutes."],
    ["900", "Slow down. Try again in 15 minutes."],
    ["3600", "Slow down. Try again in 1 hour."],
    ["3601", "Slow down. Try again in 2 hours."],
    ["86400", "Slow down. Try again in 24 hours."],
  ])("states a Retry-After of %s in readable units", async (value, message) => {
    stubFetch(() => new Response(JSON.stringify({ detail: "Slow down." }), { status: 429, headers: { "Retry-After": value } }));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({ message });
  });

  it("drops the server's vague retry advice when it adds an exact wait", async () => {
    stubFetch(() => new Response(JSON.stringify({ detail: "Too many attempts. Please try again later." }),
      { status: 429, headers: { "Retry-After": "900" } }));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({ message: "Too many attempts. Try again in 15 minutes." });
    stubFetch(() => new Response(JSON.stringify({ detail: "Too many attempts. Please try again later." }), { status: 429 }));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({ message: "Too many attempts. Please try again later." });
  });

  it("ignores Retry-After on statuses other than 429", async () => {
    stubFetch(() => new Response(JSON.stringify({ detail: "Busy." }), { status: 503, headers: { "Retry-After": "30" } }));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({ name: "ApiError", message: "Busy." });
  });

  it("reports a bad JSON body on an error status with that status", async () => {
    stubFetch(() => new Response("<html>gateway</html>", { status: 504 }));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({ name: "ApiError", status: 504, message: expect.not.stringContaining("gateway") as string });
  });

  it("rejects a successful body that fails the schema as a 502", async () => {
    stubFetch(() => json({ message: 42 }));
    await expect(request("/x", messageSchema)).rejects.toMatchObject({
      name: "ApiError", status: 502, message: "The server returned an invalid response.",
    });
  });
});

describe("authenticate and signOut", () => {
  it("fetches a CSRF token, then posts the credentials with it", async () => {
    const mock = stubFetch((path) => path.endsWith("/csrf") ? json({ csrf_token: "token-1" }) : json(authResult));
    const input = { email: "kevin@example.com", password: "a safe passphrase" };
    await expect(authenticate("login", input)).resolves.toEqual(authResult);
    expect(paths(mock)).toEqual(["/api/v1/auth/csrf", "/api/v1/auth/login"]);
    const init = lastInit(mock);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("token-1");
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it("sends no body for a refresh", async () => {
    const mock = stubFetch(withCsrf(() => json(authResult)));
    await authenticate("refresh");
    // The browser finishes it after a reload, so the rotated cookie is not lost (that would revoke the session).
    expect(lastInit(mock)?.keepalive).toBe(true);
    expect(lastInit(mock)?.body).toBeUndefined();
    expect(new Headers(lastInit(mock)?.headers).has("Content-Type")).toBe(false);
  });

  it("does not post when the CSRF token cannot be read", async () => {
    const mock = stubFetch(() => json({ detail: "Forbidden" }, 403));
    await expect(authenticate("login", { email: "a@b.co", password: "x" })).rejects.toMatchObject({ status: 403 });
    expect(paths(mock)).toEqual(["/api/v1/auth/csrf"]);
  });

  it("rejects an auth response with the wrong shape", async () => {
    stubFetch(withCsrf(() => json({ ...authResult, token_type: "mac" })));
    await expect(authenticate("refresh")).rejects.toMatchObject({ status: 502 });
  });

  it("signs out with a CSRF-protected POST", async () => {
    const mock = stubFetch((path) => path.endsWith("/csrf") ? json({ csrf_token: "t2" }) : json({ message: "Signed out" }));
    await expect(signOut()).resolves.toBeUndefined();
    expect(paths(mock)).toEqual(["/api/v1/auth/csrf", "/api/v1/auth/logout"]);
    expect(new Headers(lastInit(mock)?.headers).get("X-CSRF-Token")).toBe("t2");
  });

  it("serializes cookie-changing requests in this tab when Web Locks are unavailable", async () => {
    const firstLogin = deferred<Response>();
    let logins = 0;
    const mock = stubFetch(withCsrf(() => {
      logins += 1;
      return logins === 1 ? firstLogin.promise : json(authResult);
    }));
    const first = authenticate("login", { email: "a@b.co", password: "x" });
    const second = authenticate("refresh");
    await vi.waitFor(() => expect(logins).toBe(1));
    // The second request has not even read its CSRF token while the first holds the queue.
    expect(paths(mock).filter(path => path.endsWith("/csrf"))).toHaveLength(1);
    firstLogin.resolve(json({ detail: "Incorrect email or password." }, 401));
    await expect(first).rejects.toMatchObject({ status: 401 });
    // A failure does not jam the queue.
    await expect(second).resolves.toEqual(authResult);
    expect(paths(mock)).toEqual(["/api/v1/auth/csrf", "/api/v1/auth/login", "/api/v1/auth/csrf", "/api/v1/auth/refresh"]);
  });

  it("uses a cross-tab Web Lock when the browser has one", async () => {
    const lock = vi.fn((_name: string, run: () => Promise<unknown>) => run());
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request: lock } });
    stubFetch(withCsrf(() => json({ message: "Signed out" })));
    await signOut();
    expect(lock).toHaveBeenCalledExactlyOnceWith("chess-auth-cookie", expect.any(Function));
  });
});

describe("board api", () => {
  const position = { fen: START_FEN, board: startBoard, turn: "w", legal_moves: ["e2e4"], check: false, ending: null };

  it("posts the FEN, and the move only when there is one", async () => {
    const mock = stubFetch(() => json(position));
    await loadPosition(START_FEN);
    expect(JSON.parse(String(lastInit(mock)?.body))).toEqual({ fen: START_FEN });
    await loadPosition(START_FEN, "e2e4");
    expect(JSON.parse(String(lastInit(mock)?.body))).toEqual({ fen: START_FEN, move: "e2e4" });
    expect(lastInit(mock)?.method).toBe("POST");
  });

  it("rejects malformed boards", async () => {
    stubFetch(() => json({ ...position, board: startBoard.slice(1) }));
    await expect(loadPosition(START_FEN)).rejects.toMatchObject({ status: 502 });
    expect(boardSchema.safeParse({ ...position, board: [...startBoard.slice(1), "x"] }).success).toBe(false);
    expect(boardSchema.safeParse({ ...position, turn: "white" }).success).toBe(false);
  });

  it("names squares from index 0 (a1) to 63 (h8)", () => {
    expect([0, 7, 8, 27, 56, 63].map(squareName)).toEqual(["a1", "h1", "a2", "d4", "a8", "h8"]);
  });

  it("accepts UCI moves with optional promotion only", () => {
    expect(["e2e4", "e7e8q", "a7a8n"].every(move => uciSchema.safeParse(move).success)).toBe(true);
    expect(["e2e9", "e7e8k", "E2E4", "e2-e4", "e2e4qq"].some(move => uciSchema.safeParse(move).success)).toBe(false);
  });
});

describe("history api", () => {
  const replay = {
    id: "33333333-3333-4333-8333-333333333333", source: "online", headers: {}, initial_fen: START_FEN,
    moves: [], result: "*", termination: null, pgn: "",
  };

  it.each([
    ["seven ranks", "rnbqkbnr/pppppppp/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"],
    ["a short rank", "rnbqkbnr/ppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"],
    ["a bad turn", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1"],
    ["bad castling", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w QK - 0 1"],
    ["a bad en passant square", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e4 0 1"],
    ["move number zero", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 0"],
    ["an extra field", `${START_FEN} extra`],
    ["missing fields", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w"],
  ])("rejects a replay FEN with %s", (_name, fen) => {
    expect(replaySchema.safeParse({ ...replay, initial_fen: fen }).success).toBe(false);
  });

  it("accepts a valid replay and rejects a bad move", () => {
    expect(replaySchema.safeParse(replay).success).toBe(true);
    expect(replaySchema.safeParse({ ...replay, moves: [{ uci: "e2e4", san: "", fen_after: START_FEN }] }).success).toBe(false);
  });

  it("limits a history page to 20 items", () => {
    const item = {
      id: replay.id, source: "online", white: "a", black: "b", result: "1-0", status: "finished", rated: true,
      time_control: "3+2", ply_count: 40, created_at: "2026-11-13T12:00:00Z", rating_before: 1200, rating_after: 1210,
    };
    expect(historySchema.safeParse({ page: 1, has_more: false, items: [item] }).success).toBe(true);
    expect(historySchema.safeParse({ page: 1, has_more: true, items: Array(21).fill(item) }).success).toBe(false);
    expect(historySchema.safeParse({ page: 0, has_more: false, items: [] }).success).toBe(false);
  });

  it("expands a FEN into a read-only board", () => {
    const state = replayPosition("8/8/8/8/8/8/8/K6k b - - 0 1");
    expect(state.board).toHaveLength(64);
    expect(state.board[0]).toBe("K");
    expect(state.board[7]).toBe("k");
    expect(state).toMatchObject({ turn: "b", legal_moves: [], check: false, ending: "replay" });
    expect(replayPosition(START_FEN).board).toEqual(startBoard);
  });

  it("labels results", () => {
    expect(["1-0", "0-1", "1/2-1/2", "*"].map(resultLabel)).toEqual(["White wins", "Black wins", "Draw", "Unfinished"]);
  });
});

describe("leaderboard and players api", () => {
  const board = { speed: "blitz", page: 2, page_size: 25, total: 0, has_more: false, items: [], me: null };

  it("reads the leaderboard publicly or through the session", async () => {
    const mock = stubFetch(() => json(board));
    await expect(getLeaderboard({ authorized: vi.fn() }, false, "blitz", 2)).resolves.toEqual(board);
    expect(paths(mock)).toEqual(["/api/v1/leaderboard?speed=blitz&page=2"]);
    const authorized = vi.fn().mockResolvedValue(board);
    await getLeaderboard({ authorized }, true, "rapid", 1);
    expect(authorized).toHaveBeenCalledWith("/leaderboard?speed=rapid&page=1", leaderboardSchema);
  });

  it("rejects leaderboard rows with invalid usernames or pages past the limit", () => {
    const row = { rank: 1, username: "ok_name", avatar_key: null, rating: 1500, games: 1, wins: 1, losses: 0, draws: 0, provisional: true };
    expect(leaderboardSchema.safeParse({ ...board, items: [row] }).success).toBe(true);
    expect(leaderboardSchema.safeParse({ ...board, items: [{ ...row, username: "<b>x</b>" }] }).success).toBe(false);
    expect(leaderboardSchema.safeParse({ ...board, page: 1001 }).success).toBe(false);
  });

  it("encodes usernames in profile paths and uses the viewer when signed in", async () => {
    const mock = stubFetch(() => json({ detail: "Not found" }, 404));
    await expect(getProfile("a/b?c")).rejects.toMatchObject({ status: 404 });
    expect(paths(mock)).toEqual(["/api/v1/users/a%2Fb%3Fc"]);
    const authorized = vi.fn().mockResolvedValue({});
    await getRatingHistory("kevin", "bullet", { authorized });
    expect(authorized.mock.calls[0]?.[0]).toBe("/users/kevin/rating-history?speed=bullet");
    await expect(getRatingHistory("kevin", "rapid", null)).rejects.toMatchObject({ status: 404 });
    expect(paths(mock).at(-1)).toBe("/api/v1/users/kevin/rating-history?speed=rapid");
  });

  it("uploads the avatar as multipart with a longer timeout and deletes it", async () => {
    const authorized = vi.fn().mockResolvedValue(authResult.user);
    const file = new File(["x"], "me.png", { type: "image/png" });
    await uploadAvatar({ authorized }, file);
    const [path, , init] = authorized.mock.calls[0] as [string, unknown, RequestInit];
    expect(path).toBe("/users/me/avatar");
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    await deleteAvatar({ authorized });
    expect(authorized.mock.calls[1]?.[2]).toEqual({ method: "DELETE" });
  });

  it("checks avatar type before size and allows the 2 MB limit exactly", () => {
    const file = (type: string, size: number) => new File([new Uint8Array(size)], "a", { type });
    expect(avatarFileError(file("image/svg+xml", 10))).toBe(AVATAR_TYPE_ERROR);
    expect(avatarFileError(file("text/html", AVATAR_MAX_BYTES + 1))).toBe(AVATAR_TYPE_ERROR);
    expect(avatarFileError(file("image/jpeg", AVATAR_MAX_BYTES))).toBeNull();
    expect(avatarFileError(file("image/webp", AVATAR_MAX_BYTES + 1))).toBe(AVATAR_SIZE_ERROR);
    expect(avatarFileError(file("", AVATAR_MAX_BYTES + 1))).toBe(AVATAR_SIZE_ERROR);
  });

  it("labels every speed", () => {
    expect(SPEEDS.map(speedLabel)).toEqual(["Bullet", "Blitz", "Rapid"]);
  });
});
