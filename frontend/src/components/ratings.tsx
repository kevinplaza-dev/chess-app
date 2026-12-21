import { Clock, Lightning, Timer, type Icon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { getProfile, type Speed } from "../api/players";

/** Small pieces shared by the home, leaderboard and profile pages (labels live in api/players `speedLabel`). */
export const SPEED_ICONS: Record<Speed, Icon> = { bullet: Lightning, blitz: Timer, rapid: Clock };

/** The speed with the most rated games; blitz when there are none (ties keep the first listed). */
export function mostPlayedSpeed(entries: readonly { speed: Speed; games: number }[] | undefined): Speed {
  let best: Speed = "blitz";
  let most = 0;
  for (const entry of entries ?? []) if (entry.games > most) { best = entry.speed; most = entry.games; }
  return best;
}

export const monthYear = (iso: string): string =>
  new Intl.DateTimeFormat("en", { month: "long", year: "numeric" }).format(new Date(iso));

export const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

type WinLoss = { wins: number; losses: number; draws: number };

/** Rated games in a record; 0 for a speed with no rating row. */
export const gamesPlayed = (record: WinLoss | undefined): number =>
  record ? record.wins + record.losses + record.draws : 0;

/** The one record notation: "+6 −1 =0" on screen (true minus), "6 wins, 1 loss, 0 draws" spoken. */
export function RecordText({ record }: { record: WinLoss }) {
  return <>
    <span aria-hidden="true">+{record.wins} {"\u2212"}{record.losses} ={record.draws}</span>
    <span className="visually-hidden">{plural(record.wins, "win")}, {plural(record.losses, "loss", "losses")}, {plural(record.draws, "draw")}</span>
  </>;
}

const PROVISIONAL_TITLE = "Provisional: fewer than 5 rated games";

/** A small muted "?" (with a hover title) plus a spoken " provisional", after a rating the server marks provisional. */
export function Provisional({ show }: { show: boolean }) {
  return show ? <><span className="provisional-mark" aria-hidden="true" title={PROVISIONAL_TITLE}>?</span><span className="visually-hidden"> provisional</span></> : null;
}

/** A rating number with its provisional mark. Callers show no number before the first rated game. */
export function RatingFigure({ rating, provisional, className }: { rating: number; provisional: boolean; className?: string }) {
  return <span className={className ? `rating-figure ${className}` : "rating-figure"}>{rating}<Provisional show={provisional} /></span>;
}

/** Spoken summary of one speed: "your rating 1325, 12 rated games", or "no rated games yet" before the first one. */
export function speedRatingName(rating: (WinLoss & { rating: number }) | undefined, provisional: boolean): string {
  const games = gamesPlayed(rating);
  if (!rating || !games) return "no rated games yet";
  return `your rating ${rating.rating}${provisional ? " provisional" : ""}, ${plural(games, "rated game")}`;
}

/**
 * Whether each of a player's ratings is provisional, as the server decides it (the public profile's flag; the
 * account payload has none). False until it arrives and if it fails. Refetched when the player's rated game count
 * changes; with no rated games there is no rating to mark, so nothing is fetched.
 */
export function useProvisional(username: string, ratings: readonly WinLoss[]): (speed: Speed) => boolean {
  const [speeds, setSpeeds] = useState<ReadonlySet<Speed>>(() => new Set());
  const games = ratings.reduce((sum, row) => sum + gamesPlayed(row), 0);
  useEffect(() => {
    if (!games) return;
    let active = true;
    getProfile(username).then(profile => {
      if (active) setSpeeds(new Set(profile.ratings.filter(row => row.provisional).map(row => row.speed)));
    }).catch(() => { /* No mark is better than a guessed one. */ });
    return () => { active = false; };
  }, [username, games]);
  return speed => speeds.has(speed);
}
