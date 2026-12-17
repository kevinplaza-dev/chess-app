import { z } from "zod";
import type { AuthSession } from "../auth/session";
import { request } from "./client";

export const SPEEDS = ["bullet", "blitz", "rapid"] as const;
export type Speed = (typeof SPEEDS)[number];
export const PAGE_SIZE = 25;
export const MAX_PAGE = 1000;

const count = z.number().int().nonnegative();
const speedSchema = z.enum(SPEEDS);

export const leaderboardSchema = z.object({
  speed: speedSchema,
  page: z.number().int().min(1).max(MAX_PAGE),
  page_size: z.number().int().positive(),
  total: count,
  has_more: z.boolean(),
  items: z.array(z.object({
    rank: z.number().int().positive(),
    username: z.string().regex(/^[a-z0-9_]{3,24}$/),
    avatar_key: z.string().nullable(),
    rating: count,
    games: count, wins: count, losses: count, draws: count,
    provisional: z.boolean(),
  })).max(PAGE_SIZE),
  me: z.object({
    rank: z.number().int().positive(),
    page: z.number().int().positive(),
    rating: count,
    games: count,
    provisional: z.boolean(),
  }).nullable(),
});
export type Leaderboard = z.infer<typeof leaderboardSchema>;
export type LeaderboardRow = Leaderboard["items"][number];

/** Public read; signed-in callers go through `authorized` so the server can fill `me`. */
export function getLeaderboard(
  session: Pick<AuthSession, "authorized">, signedIn: boolean, speed: Speed, page: number,
): Promise<Leaderboard> {
  const path = `/leaderboard?speed=${speed}&page=${page}`;
  return signedIn ? session.authorized(path, leaderboardSchema) : request(path, leaderboardSchema);
}
