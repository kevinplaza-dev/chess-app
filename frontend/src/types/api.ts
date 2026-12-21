import { z } from "zod";
import { boardSchema } from "../api/board";

const ratingSchema = z.object({
  speed: z.enum(["bullet", "blitz", "rapid"]),
  rating: z.number().int().nonnegative(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  draws: z.number().int().nonnegative(),
});

export const userSchema = z.object({
  id: z.string().uuid(),
  username: z.string(),
  // Shown only, never checked: the server accepts and rewrites addresses that stricter patterns refuse (a&b@…, bücher.…).
  email: z.string(),
  avatar_key: z.string().nullable(),
  created_at: z.string().datetime({ offset: true }),
  ratings: z.array(ratingSchema),
});

export const authSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.literal("bearer"),
  expires_in: z.number().int().positive(),
  session_id: z.string().uuid(),
  user: userSchema,
});

export const csrfSchema = z.object({ csrf_token: z.string().min(1) });
export const messageSchema = z.object({ message: z.string() });
export type User = z.infer<typeof userSchema>;
export type AuthResponse = z.infer<typeof authSchema>;
export type LoginInput = { email: string; password: string };
export type RegisterInput = LoginInput & { username: string };

export const timeControlSchema = z.enum(["1+0", "3+2", "5+0", "10+0", "15+10"]);
export type TimeControl = z.infer<typeof timeControlSchema>;
export const timeControls: Record<TimeControl, { label: string; speed: User["ratings"][number]["speed"] }> = {
  "1+0": { label: "Bullet · 1 minute", speed: "bullet" },
  "3+2": { label: "Blitz · 3 minutes + 2 seconds per move", speed: "blitz" },
  "5+0": { label: "Blitz · 5 minutes", speed: "blitz" },
  "10+0": { label: "Rapid · 10 minutes", speed: "rapid" },
  "15+10": { label: "Rapid · 15 minutes + 10 seconds per move", speed: "rapid" },
};

const colorSchema = z.enum(["w", "b"]);
export const levelSchema = z.literal([1, 2, 3]);
export const resultSchema = z.enum(["*", "1-0", "0-1", "1/2-1/2"]);
const gameStatusSchema = z.enum(["active", "finished", "aborted"]);
const clockSchema = z.object({
  white_ms: z.number().nonnegative(), black_ms: z.number().nonnegative(),
  running: z.boolean(), timed: z.boolean(), first_move_ms: z.number().nonnegative().nullable().optional(),
  initial_ms: z.number().positive(), increment_ms: z.number().nonnegative(),
});

// These fields are optional so state frames that omit them still parse.
export const gameStateSchema = z.object({
  type: z.literal("state"), id: z.uuid(), version: z.number().int().nonnegative(),
  color: colorSchema, result: resultSchema,
  ai_level: levelSchema.nullish(),
  status: gameStatusSchema.optional(),
  opponent: z.string().nullable().optional(),
  player_rating: z.number().int().nonnegative().nullable().optional(),
  opponent_rating: z.number().int().nonnegative().nullable().optional(),
  // Avatar versions for the player strips (null for the computer or no picture).
  player_avatar_key: z.string().nullable().optional(),
  opponent_avatar_key: z.string().nullable().optional(),
  rated: z.boolean().optional(),
  rating_change: z.object({
    before: z.number().int().nonnegative(), after: z.number().int().nonnegative(),
  }).nullable().optional(),
  position: boardSchema,
  clock: clockSchema.optional(),
  // Server-echoed request ids: the backend accepts any 128-bit UUID, so no RFC version/variant check (z.guid).
  moves: z.array(z.object({ uci: z.string(), san: z.string(), request_id: z.guid() })).max(20000),
  activity_version: z.number().int().nonnegative().optional(),
  termination: z.string().nullable().optional(),
  draw_offer: colorSchema.nullable().optional(),
  presence: z.object({ white: z.boolean(), black: z.boolean() }).optional(),
  forfeit: z.object({ color: colorSchema, ms: z.number().nonnegative() }).nullable().optional(),
  rematch: z.object({ offer_from: colorSchema.nullable(), game_id: z.uuid().nullable() }).nullable().optional(),
  watchable: z.boolean().optional(),
});
export type GameStateFrame = z.infer<typeof gameStateSchema>;

type Versioned = { version: number; activity_version?: number | undefined };
/** Whether a state frame should replace the one shown: a higher move version, or the same one with equal or newer activity. */
export function isNewer(next: Versioned, previous: Versioned | null): boolean {
  if (!previous) return true;
  if (next.version !== previous.version) return next.version > previous.version;
  return (next.activity_version ?? 0) >= (previous.activity_version ?? 0);
}

const chatMessageSchema = z.object({
  id: z.number().int().nonnegative(), color: colorSchema, text: z.string(), sent_at: z.string(),
  request_id: z.guid(),
});
export const chatFrameSchema = z.object({ type: z.literal("chat"), messages: z.array(chatMessageSchema).max(200) });
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const heartbeatFrameSchema = z.object({ type: z.literal("heartbeat") });
export const errorFrameSchema = z.object({
  type: z.literal("error"), code: z.string().optional(), message: z.string(),
  /** Which client frame failed, when the server could parse it. */
  action: z.string().optional(), request_id: z.guid().optional(),
});

const seatSchema = z.object({
  username: z.string(), rating: z.number().int().nonnegative().nullable(),
  avatar_key: z.string().nullable().optional(),
});
export const spectatorStateSchema = z.object({
  type: z.literal("state"), id: z.uuid(), version: z.number().int().nonnegative(),
  activity_version: z.number().int().nonnegative(),
  status: gameStatusSchema, result: resultSchema,
  termination: z.string().nullable(),
  white: seatSchema, black: seatSchema,
  clock: clockSchema.nullable().optional(),
  position: boardSchema.omit({ legal_moves: true }),
  moves: z.array(z.object({ uci: z.string(), san: z.string() })).max(20000),
});
export type SpectatorState = z.infer<typeof spectatorStateSchema>;

const sideName = { w: "White", b: "Black" } as const;
const drawReasons: Record<string, string> = {
  stalemate: "Draw by stalemate", repetition: "Draw by repetition", fifty_move: "Draw by the fifty-move rule",
  seventy_five_move: "Draw by the seventy-five-move rule", insufficient_material: "Draw by insufficient material",
  agreement: "Draw by agreement", timeout: "Draw on time",
};

/** Result heading for a finished game. `gone` names the side that left, when known. */
export function resultHeading(result: string, termination: string | null | undefined, gone?: "w" | "b" | null): string {
  if (termination === "aborted") return "Game aborted. No result, no rating change"; // No first move in time, or a resignation before both sides moved.
  const winner = result === "1-0" ? "w" : result === "0-1" ? "b" : null;
  if (termination === "abandoned") {
    const leaver = winner ? (winner === "w" ? "b" : "w") : gone;
    const left = leaver ? `${sideName[leaver]} left the game` : "A player left the game";
    return winner ? `${sideName[winner]} wins. ${left}` : `Draw. ${left}`;
  }
  if (winner) {
    const name = sideName[winner];
    if (termination === "checkmate") return `${name} wins by checkmate`;
    if (termination === "resignation") return `${name} wins by resignation`;
    if (termination === "timeout") return `${name} wins on time`;
    return termination ? `${name} wins by ${termination.replaceAll("_", " ")}` : `${name} wins`;
  }
  if (result === "1/2-1/2") {
    return (termination && drawReasons[termination]) ?? (termination ? `Draw by ${termination.replaceAll("_", " ")}` : "Draw");
  }
  return "Game over";
}
