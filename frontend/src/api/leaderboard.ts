import { z } from "zod";
import type { AuthSession } from "../auth/session";
import { publicRead, speedSchema, type Speed } from "./players";

const PAGE_SIZE = 25;
export const MAX_PAGE = 1000;

const count = z.number().int().nonnegative();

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
    // null when the viewer's row is past the last page the API serves.
    page: z.number().int().min(1).max(MAX_PAGE).nullable(),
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
  return publicRead(`/leaderboard?speed=${speed}&page=${page}`, leaderboardSchema, signedIn ? session : null);
}
