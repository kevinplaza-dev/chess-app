import { Clock, Lightning, Timer, type Icon } from "@phosphor-icons/react";
import type { Speed } from "../api/players";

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

/** Visible "?" plus a spoken " provisional" after a rating with fewer than 5 games. */
export function Provisional({ show }: { show: boolean }) {
  return show ? <><span className="provisional-mark" aria-hidden="true">?</span><span className="visually-hidden"> provisional</span></> : null;
}
