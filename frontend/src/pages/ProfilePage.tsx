import { useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { ApiError } from "../api/client";
import {
  SPEEDS, getProfile, getRatingHistory, speedLabel,
  type Profile, type ProfileRating, type RatingPoint, type RecentGame, type Speed,
} from "../api/players";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { Avatar } from "../components/Avatar";
import { AvatarEditor } from "../components/AvatarEditor";
import { RatingChart } from "../components/RatingChart";
import "../profile.css";

const PAGE_SIZE = 25; // Fixed leaderboard page size (see SPEC decision 1).
const OUTCOME: Record<RecentGame["outcome"], string> = { win: "Win", loss: "Loss", draw: "Draw" };

const monthYear = (iso: string): string =>
  new Intl.DateTimeFormat("en", { month: "long", year: "numeric" }).format(new Date(iso));
const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });

/** "+16", "−8" (true minus sign) or "±0"; null for games without rating data. */
function ratingChange(game: RecentGame): string | null {
  if (game.rating_before == null || game.rating_after == null) return null;
  const change = game.rating_after - game.rating_before;
  return change > 0 ? `+${change}` : change < 0 ? `\u2212${-change}` : "±0";
}

/** Default chart tab: the speed with the most rated games (blitz when there are none). */
function busiestSpeed(ratings: readonly ProfileRating[]): Speed {
  let best: ProfileRating | undefined;
  for (const rating of ratings) if (rating.games > (best?.games ?? 0)) best = rating;
  return best?.speed ?? "blitz";
}

/** Rating number with a visible "?" and a spoken "provisional" under 5 games. */
function RatingValue({ rating }: { rating: ProfileRating }) {
  return <>{rating.rating}{rating.provisional && <><span aria-hidden="true">?</span>
    <span className="visually-hidden"> provisional</span></>}</>;
}

export function ProfilePage() {
  const { username: raw = "" } = useParams();
  const username = raw.toLowerCase();
  const { user, status, session } = useAuth();
  const viewerId = user?.id ?? null;
  const ready = status !== "loading";
  // `version` bumps on Retry and after avatar changes; the previous data stays visible meanwhile.
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<{ username: string; profile: Profile } | null>(null);
  const [failure, setFailure] = useState<{ username: string; notFound: boolean; message: string } | null>(null);
  const [chosenSpeed, setChosenSpeed] = useState<{ username: string; speed: Speed } | null>(null);
  const [history, setHistory] = useState<{ key: string; points: RatingPoint[] } | null>(null);
  const [historyError, setHistoryError] = useState<{ key: string; message: string } | null>(null);

  useEffect(() => {
    if (!ready || raw !== username) return;
    let active = true;
    setFailure(null);
    getProfile(username, viewerId ? session : null).then(profile => {
      if (active) setLoaded({ username, profile });
    }).catch((error: unknown) => {
      if (!active) return;
      setLoaded(null);
      setFailure({ username, notFound: error instanceof ApiError && error.status === 404, message: errorMessage(error) });
    });
    return () => { active = false; };
  }, [ready, raw, username, viewerId, session, version]);

  const profile = loaded?.username === username ? loaded.profile : null;
  const speed = chosenSpeed?.username === username ? chosenSpeed.speed : profile ? busiestSpeed(profile.ratings) : "blitz";
  const historyKey = `${username}/${speed}`;
  const hasProfile = profile !== null;

  useEffect(() => {
    if (!hasProfile) return;
    const key = `${username}/${speed}`;
    let active = true;
    setHistoryError(null);
    getRatingHistory(username, speed, viewerId ? session : null).then(data => {
      if (active) setHistory({ key, points: data.points });
    }).catch((error: unknown) => {
      if (active) setHistoryError({ key, message: errorMessage(error) });
    });
    return () => { active = false; };
    // Refetch when the profile reloads (version) or the speed changes.
  }, [hasProfile, username, speed, viewerId, session, version]);

  if (raw !== username) return <Navigate replace to={`/players/${username}`} />;
  const failed = failure?.username === username ? failure : null;
  if (failed?.notFound) return <section className="profile-page page-width">
    <h1 tabIndex={-1}>Player not found</h1>
    <p className="profile-muted">There's no player called @{username}. Check the spelling, or browse the leaderboard.</p>
    <Link className="text-link" to="/leaderboard">Browse the leaderboard</Link>
  </section>;
  if (failed) return <section className="profile-page page-width">
    <h1 tabIndex={-1}>{username}</h1>
    <div className="profile-feedback"><p className="error-banner" role="alert">We couldn't load this profile. {failed.message}</p>
      <button type="button" className="button-quiet" onClick={() => setVersion(value => value + 1)}>Retry</button></div>
  </section>;
  if (!profile) return <section className="profile-page page-width"><p role="status">Loading profile…</p></section>;

  const points = history?.key === historyKey ? history.points : null;
  const chartError = historyError?.key === historyKey ? historyError.message : null;

  return <section className="profile-page page-width">
    <header className="profile-header">
      <Avatar username={profile.username} avatarKey={profile.avatar_key} size="xl" />
      <div>
        <h1 tabIndex={-1}>{profile.username}</h1>
        <p className="profile-muted">Member since {monthYear(profile.created_at)}</p>
      </div>
    </header>

    {profile.is_me && <AvatarEditor session={session} hasAvatar={profile.avatar_key !== null}
      onChanged={() => setVersion(value => value + 1)} />}

    <section className="profile-section" aria-labelledby="profile-ratings">
      <h2 id="profile-ratings">Ratings</h2>
      <p className="profile-muted">A separate rating for each pace of play.</p>
      <ul className="profile-ratings">{SPEEDS.map(name => {
        const rating = profile.ratings.find(entry => entry.speed === name);
        if (!rating) return null;
        return <li key={name}>
          <h3>{speedLabel(name)}</h3>
          <strong className="profile-rating-value"><RatingValue rating={rating} /></strong>
          {rating.games === 0 ? <p className="profile-muted">No rated games yet</p> : <dl className="profile-stats">
            <div><dt>Peak</dt><dd>{rating.peak}</dd></div>
            <div><dt>Rank</dt><dd>{rating.rank === null ? "Unranked" :
              <Link to={`/leaderboard?speed=${name}&page=${Math.ceil(rating.rank / PAGE_SIZE)}`}
                aria-label={`Rank ${rating.rank} on the ${speedLabel(name)} leaderboard`}>#{rating.rank}</Link>}</dd></div>
            <div><dt>Record</dt><dd>{rating.wins} W · {rating.losses} L · {rating.draws} D</dd></div>
            <div><dt>Wins</dt><dd>{Math.round((rating.wins / rating.games) * 100)}%</dd></div>
          </dl>}
        </li>;
      })}</ul>
    </section>

    <section className="profile-section" aria-labelledby="profile-history">
      <h2 id="profile-history">Rating history</h2>
      <div className="profile-speeds" role="group" aria-label="Speed">
        {SPEEDS.map(name => <button key={name} type="button" className="button-quiet" aria-pressed={name === speed}
          onClick={() => setChosenSpeed({ username, speed: name })}>{speedLabel(name)}</button>)}
      </div>
      {chartError ? <p className="error-banner" role="alert">{chartError}</p>
        : points ? <RatingChart speed={speed} points={points} />
          : <p role="status">Loading rating history…</p>}
    </section>

    <section className="profile-section" aria-labelledby="profile-games">
      <h2 id="profile-games">Recent games</h2>
      {profile.recent_games.length === 0 ? <p className="profile-empty">{profile.is_me
        ? "You haven't finished a rated game yet." : `@${profile.username} hasn't finished a rated game yet.`}</p>
        : <ul className="profile-games">{profile.recent_games.map(game => {
          const change = ratingChange(game);
          return <li key={game.id}>
            <div className="profile-game-opponent">
              <Avatar username={game.opponent} avatarKey={game.opponent_avatar_key} size="sm" decorative />
              <span>vs <Link to={`/players/${game.opponent}`}>{game.opponent}</Link></span>
            </div>
            <div className="profile-game-result">
              <strong>{OUTCOME[game.outcome]}</strong>
              {change && <span className="profile-muted"> {change}</span>}
              <span className="profile-muted"> · as {game.color === "white" ? "White" : "Black"}</span>
            </div>
            <div className="profile-muted">{speedLabel(game.speed)} {game.time_control} · <time dateTime={game.ended_at}>{shortDate(game.ended_at)}</time></div>
            {game.viewer_can_replay && <Link className="profile-replay" to={`/history/online/${game.id}`}
              aria-label={`Replay game against ${game.opponent}`}>Replay</Link>}
          </li>;
        })}</ul>}
    </section>
  </section>;
}
