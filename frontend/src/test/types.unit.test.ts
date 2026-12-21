import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { START_FEN } from "../api/board";
import {
  authSchema, chatFrameSchema, errorFrameSchema, gameStateSchema, heartbeatFrameSchema, isNewer,
  resultHeading, spectatorStateSchema, userSchema,
} from "../types/api";
import { authResult, startBoard } from "./fixtures";

const position = { fen: START_FEN, board: startBoard, turn: "w", legal_moves: [], check: false, ending: null };
const state = {
  type: "state", id: "33333333-3333-4333-8333-333333333333", version: 0, color: "w", result: "*",
  position, moves: [],
};

describe("isNewer", () => {
  it("accepts anything when nothing is shown yet", () => {
    expect(isNewer({ version: 0 }, null)).toBe(true);
  });
  it("orders by move version first", () => {
    expect(isNewer({ version: 3, activity_version: 0 }, { version: 2, activity_version: 9 })).toBe(true);
    expect(isNewer({ version: 1, activity_version: 9 }, { version: 2, activity_version: 0 })).toBe(false);
  });
  it("then by activity version, accepting an equal one and treating a missing one as 0", () => {
    expect(isNewer({ version: 2, activity_version: 4 }, { version: 2, activity_version: 4 })).toBe(true);
    expect(isNewer({ version: 2, activity_version: 3 }, { version: 2, activity_version: 4 })).toBe(false);
    expect(isNewer({ version: 2 }, { version: 2 })).toBe(true);
    expect(isNewer({ version: 2 }, { version: 2, activity_version: 1 })).toBe(false);
  });
});

describe("resultHeading", () => {
  it.each([
    ["1-0", "aborted", undefined, "Game aborted. No result, no rating change"],
    ["1-0", "checkmate", undefined, "White wins by checkmate"],
    ["0-1", "resignation", undefined, "Black wins by resignation"],
    ["0-1", "timeout", undefined, "Black wins on time"],
    ["1-0", "rules_infraction", undefined, "White wins by rules infraction"],
    ["1-0", null, undefined, "White wins"],
    ["1-0", "abandoned", "w", "White wins. Black left the game"],
    ["0-1", "abandoned", null, "Black wins. White left the game"],
    ["1/2-1/2", "abandoned", "b", "Draw. Black left the game"],
    ["1/2-1/2", "abandoned", null, "Draw. A player left the game"],
    ["1/2-1/2", "stalemate", undefined, "Draw by stalemate"],
    ["1/2-1/2", "insufficient_material", undefined, "Draw by insufficient material"],
    ["1/2-1/2", "timeout", undefined, "Draw on time"],
    ["1/2-1/2", "dead_position", undefined, "Draw by dead position"],
    ["1/2-1/2", undefined, undefined, "Draw"],
    ["*", null, undefined, "Game over"],
  ] as const)("%s by %s reads %j", (result, termination, gone, heading) => {
    expect(resultHeading(result, termination, gone)).toBe(heading);
  });
});

const seat = { username: "a", rating: null };
const spectator = { ...state, activity_version: 0, status: "active", termination: null, white: seat, black: seat,
  position: { ...position, legal_moves: undefined }, moves: [] };
const message = { id: 1, color: "b", text: "hi", sent_at: "now", request_id: "11111111-1111-1111-1111-111111111111" };

describe("schemas", () => {
  it.each<[string, boolean, z.ZodType, unknown]>([
    ["the minimal state frame", true, gameStateSchema, state],
    ["a state frame with an AI level", true, gameStateSchema, { ...state, ai_level: 2 }],
    ["an AI level above 3", false, gameStateSchema, { ...state, ai_level: 4 }],
    ["a negative version", false, gameStateSchema, { ...state, version: -1 }],
    ["a colour name instead of w/b", false, gameStateSchema, { ...state, color: "white" }],
    ["a game id that is not a UUID", false, gameStateSchema, { ...state, id: "not-a-uuid" }],
    ["a clock without first_move_ms", false, gameStateSchema, { ...state, clock: { white_ms: 1, black_ms: 1, running: true, timed: true, initial_ms: 0, increment_ms: 0 } }],
    ["a spectator frame without legal moves", true, spectatorStateSchema, spectator],
    ["an unknown spectator status", false, spectatorStateSchema, { ...spectator, status: "paused" }],
    ["a heartbeat", true, heartbeatFrameSchema, { type: "heartbeat" }],
    ["a chat frame as a heartbeat", false, heartbeatFrameSchema, { type: "chat", messages: [] }],
    ["a chat frame", true, chatFrameSchema, { type: "chat", messages: [message] }],
    ["a chat message without a request_id", false, chatFrameSchema, { type: "chat", messages: [{ ...message, request_id: undefined }] }],
    ["a chat message whose request_id is not a UUID", false, chatFrameSchema, { type: "chat", messages: [{ ...message, request_id: "1" }] }],
    ["an error frame echoing any 128-bit UUID", true, errorFrameSchema, { type: "error", message: "Nope", request_id: "11111111-1111-1111-1111-111111111111" }],
    ["a chat frame over 200 messages", false, chatFrameSchema, { type: "chat", messages: Array(201).fill({ ...message, text: "", sent_at: "" }) }],
    ["an error frame", true, errorFrameSchema, { type: "error", message: "Nope" }],
    ["an error frame without a message", false, errorFrameSchema, { type: "error" }],
    ["an auth response", true, authSchema, authResult],
    ["an empty access token", false, authSchema, { ...authResult, access_token: "" }],
    ["a zero expiry", false, authSchema, { ...authResult, expires_in: 0 }],
    ["an email with & in the local part", true, userSchema, { ...authResult.user, email: "a&b@example.com" }],
    ["an email on an international domain", true, userSchema, { ...authResult.user, email: "a@bücher.example.com" }],
    ["an invalid created_at", false, userSchema, { ...authResult.user, created_at: "yesterday" }],
  ])("%s → valid: %s", (_name, valid, schema, value) => {
    expect(schema.safeParse(value).success).toBe(valid);
  });
});
