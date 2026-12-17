import { z } from "zod";
import type { AuthSession } from "../auth/session";
import { userSchema, type User } from "../types/api";
import { request } from "./client";

export const speedSchema = z.enum(["bullet", "blitz", "rapid"]);
export type Speed = z.infer<typeof speedSchema>;
export const SPEEDS: readonly Speed[] = ["bullet", "blitz", "rapid"];
const LABELS: Record<Speed, string> = { bullet: "Bullet", blitz: "Blitz", rapid: "Rapid" };
export const speedLabel = (speed: Speed): string => LABELS[speed];

const count = z.number().int().nonnegative();
const timestamp = z.iso.datetime({ offset: true });
const avatarKey = z.string().nullable();

export const leaderboardSchema = z.object({
  speed: speedSchema, page: z.number().int().positive(), page_size: z.number().int().positive(),
  total: count, has_more: z.boolean(),
  items: z.array(z.object({
    rank: z.number().int().positive(), username: z.string(), avatar_key: avatarKey,
    rating: count, games: count, wins: count, losses: count, draws: count, provisional: z.boolean(),
  })).max(100),
  me: z.object({
    rank: z.number().int().positive(), page: z.number().int().positive(),
    rating: count, games: count, provisional: z.boolean(),
  }).nullable(),
});

export const profileRatingSchema = z.object({
  speed: speedSchema, rating: count, games: count, wins: count, losses: count, draws: count,
  peak: count, rank: z.number().int().positive().nullable(), provisional: z.boolean(),
});

export const recentGameSchema = z.object({
  id: z.uuid(), speed: speedSchema, time_control: z.string(), color: z.enum(["white", "black"]),
  opponent: z.string(), opponent_avatar_key: avatarKey,
  result: z.enum(["1-0", "0-1", "1/2-1/2"]), outcome: z.enum(["win", "loss", "draw"]),
  termination: z.string().nullable(), rating_before: count.nullable(), rating_after: count.nullable(),
  ended_at: timestamp, viewer_can_replay: z.boolean(),
});

export const profileSchema = z.object({
  username: z.string(), avatar_key: avatarKey, created_at: timestamp, is_me: z.boolean(),
  ratings: z.array(profileRatingSchema).max(3),
  recent_games: z.array(recentGameSchema).max(10),
});

export const ratingHistorySchema = z.object({
  speed: speedSchema,
  points: z.array(z.object({ at: timestamp, rating: count, game_id: z.uuid() })).max(200),
});

export type Leaderboard = z.infer<typeof leaderboardSchema>;
export type Profile = z.infer<typeof profileSchema>;
export type ProfileRating = z.infer<typeof profileRatingSchema>;
export type RecentGame = z.infer<typeof recentGameSchema>;
export type RatingPoint = z.infer<typeof ratingHistorySchema>["points"][number];

/** Pass the session only when someone is signed in: public reads then carry
 * the bearer token so `me`, `is_me` and `viewer_can_replay` reflect the viewer. */
type Viewer = Pick<AuthSession, "authorized"> | null | undefined;

function publicRead<T>(path: string, schema: z.ZodType<T>, viewer: Viewer): Promise<T> {
  return viewer ? viewer.authorized(path, schema) : request(path, schema);
}

export function getLeaderboard(speed: Speed, page: number, viewer?: Viewer): Promise<Leaderboard> {
  return publicRead(`/leaderboard?speed=${speed}&page=${page}`, leaderboardSchema, viewer);
}

export function getProfile(username: string, viewer?: Viewer): Promise<Profile> {
  return publicRead(`/users/${encodeURIComponent(username)}`, profileSchema, viewer);
}

export function getRatingHistory(username: string, speed: Speed, viewer?: Viewer): Promise<z.infer<typeof ratingHistorySchema>> {
  return publicRead(`/users/${encodeURIComponent(username)}/rating-history?speed=${speed}`, ratingHistorySchema, viewer);
}

/** Multipart upload; the client leaves Content-Type to the browser for FormData. */
export function uploadAvatar(session: Pick<AuthSession, "authorized">, file: File): Promise<User> {
  const body = new FormData();
  body.append("file", file);
  // Larger images on slow links need more than the default 10 s.
  return session.authorized("/users/me/avatar", userSchema, { method: "POST", body, signal: AbortSignal.timeout(30_000) });
}

export function deleteAvatar(session: Pick<AuthSession, "authorized">): Promise<User> {
  return session.authorized("/users/me/avatar", userSchema, { method: "DELETE" });
}

/** Client-side checks mirror the server's 413/415 copy. */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const AVATAR_TYPE_ERROR = "Use a PNG, JPEG, WebP or GIF image.";
export const AVATAR_SIZE_ERROR = "Avatar images must be 2 MB or smaller.";

export function avatarFileError(file: File): string | null {
  if (!(AVATAR_TYPES as readonly string[]).includes(file.type)) return AVATAR_TYPE_ERROR;
  if (file.size > AVATAR_MAX_BYTES) return AVATAR_SIZE_ERROR;
  return null;
}
