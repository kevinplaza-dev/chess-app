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
import { monthYear, mostPlayedSpeed, Provisional, shortDate, SPEED_ICONS } from "../components/ratings";

const OUTCOME: Record<RecentGame["outcome"], string> = { win: "Win", loss: "Loss", draw: "Draw" };

/** "+16", "−8" (true minus sign) or "±0". */
function ratingChange(game: RecentGame): string {
  const change = game.rating_after - game.rating_before;
  return change > 0 ? `+${change}` : change < 0 ? `\u2212${-change}` : "±0";
}

/** One speed in the ratings list. With no games the stored 1200 is only a starting point, so show no number. */
function RatingRow({ rating }: { rating: ProfileRating }) {
  const label = speedLabel(rating.speed);
  if (rating.games === 0) return <li className="profile-rating-empty">
    <h3>{label}</h3>
    <p className="profile-muted">No rated games yet</p>
  </li>;
  return <li>
    <h3>{label}</h3>
    <strong className="profile-rating-value">{rating.rating}<Provisional show={rating.provisional} /></strong>
    <dl className="profile-stats">
      <div><dt>Peak</dt><dd>{rating.peak}</dd></div>
      {/* Rank is a competition rank (ties share it) while leaderboard pages go by row position, so no page
          number can be derived from it: link to the speed's board, where "Show my row" finds your own row. */}
      <div><dt>Rank</dt><dd>{rating.rank === null ? "Unranked" :
        <Link to={`/leaderboard?speed=${rating.speed}`}
          aria-label={`Rank ${rating.rank}. Open the ${label} leaderboard`}>#{rating.rank}</Link>}</dd></div>
      <div><dt>Record</dt><dd>{rating.wins} W · {rating.losses} L · {rating.draws} D</dd></div>
      <div><dt>Win rate</dt><dd>{Math.round((rating.wins / rating.games) * 100)}%</dd></div>
    </dl>
  </li>;
}

/** No finished rated game: one sentence, plus a way to start one on your own profile. */
function EmptyRecord({ profile }: { profile: Profile }) {
  return <div className="profile-empty">
    <p>{profile.is_me ? "You haven't finished a rated game yet."
      : `@${profile.username} hasn't finished a rated game yet.`}</p>
    {profile.is_me && <Link className="button-quiet" to="/play">Find a rated game</Link>}
  </div>;
}

export function ProfilePage() {
  const { username: raw = "" } = useParams();
  const username = raw.toLowerCase();
  const { user, status, session } = useAuth();
  const viewerId = user?.id ?? null;
  const ready = status !== "loading";
  // Results are keyed by viewer and username so a late or other-viewer response is never shown.
  const profileKey = `${viewerId ?? "anonymous"}|${username}`;
  // `version` bumps on Retry and after avatar changes; the previous data stays visible meanwhile.
  const [version, setVersion] = useState(0);
  const [historyRetry, setHistoryRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; profile: Profile } | null>(null);
  const [failure, setFailure] = useState<{ key: string; notFound: boolean; message: string } | null>(null);
  const [chosenSpeed, setChosenSpeed] = useState<{ username: string; speed: Speed } | null>(null);
  const [history, setHistory] = useState<{ key: string; points: RatingPoint[] } | null>(null);
  const [historyError, setHistoryError] = useState<{ key: string; message: string } | null>(null);

  useEffect(() => {
    if (!ready || raw !== username) return;
    let active = true;
    setFailure(null);
    getProfile(username, viewerId ? session : null).then(profile => {
      if (active) setLoaded({ key: profileKey, profile });
    }).catch((error: unknown) => {
      if (!active) return;
      setLoaded(null);
      setFailure({ key: profileKey, notFound: error instanceof ApiError && error.status === 404, message: errorMessage(error) });
    });
    return () => { active = false; };
  }, [ready, raw, username, viewerId, session, profileKey, version]);

  const profile = loaded?.key === profileKey ? loaded.profile : null;
  const failed = failure?.key === profileKey ? failure : null;
  const speed = chosenSpeed?.username === username ? chosenSpeed.speed : profile ? mostPlayedSpeed(profile.ratings) : "blitz";
  const historyKey = `${profileKey}/${speed}`;
  const hasProfile = profile !== null;

  // With no rated game at any speed there is no history to fetch or chart.
  const unrated = profile?.ratings.every(rating => rating.games === 0) ?? false;

  useEffect(() => {
    if (!hasProfile || unrated) return;
    let active = true;
    setHistoryError(null);
    getRatingHistory(username, speed, viewerId ? session : null).then(data => {
      if (active) setHistory({ key: historyKey, points: data.points });
    }).catch((error: unknown) => {
      if (active) setHistoryError({ key: historyKey, message: errorMessage(error) });
    });
    return () => { active = false; };
    // Avatar changes (version) don't touch ratings, so they don't refetch the chart.
  }, [hasProfile, unrated, username, speed, viewerId, session, historyKey, historyRetry]);

  // The layout titles every profile route "Player profile"; product-spec asks for "Player not found" here.
  const notFound = failed?.notFound ?? false;
  useEffect(() => { if (notFound) document.title = "Player not found | Chess Room"; }, [notFound]);

  if (raw !== username) return <Navigate replace to={`/players/${username}`} />;

  const points = history?.key === historyKey ? history.points : null;
  const chartError = historyError?.key === historyKey ? historyError.message : null;

  // One header for every state, so the h1 exists on the first render (the layout focuses it on navigation)
  // and stays the same element when the profile arrives: focus isn't dropped while loading.
  return <section className="profile-page page-width">
    <header className="profile-header">
      {profile ? <Avatar username={profile.username} avatarKey={profile.avatar_key} size="xl" /> : null}
      <div>
        <h1 tabIndex={-1}>{notFound ? "Player not found" : username}</h1>
        {profile && <p className="profile-muted">Member since {monthYear(profile.created_at)}</p>}
      </div>
    </header>

    {notFound ? <>
      <p className="profile-muted profile-not-found">No player is called @{username}. Check the spelling.</p>
      <Link className="text-link" to="/leaderboard">Browse the leaderboard</Link>
    </> : failed ? <div className="profile-feedback">
      <p className="error-banner" role="alert">We couldn't load this profile. {failed.message}</p>
      <button type="button" className="button-quiet" onClick={() => setVersion(value => value + 1)}>Retry</button>
    </div> : !profile ? <p className="profile-feedback" role="status">Loading profile…</p> : <>
      <section className="profile-section" aria-labelledby="profile-ratings">
        <h2 id="profile-ratings">Ratings</h2>
        <ul className="profile-ratings">{SPEEDS.map(name => {
          const rating = profile.ratings.find(entry => entry.speed === name);
          return rating ? <RatingRow key={name} rating={rating} /> : null;
        })}</ul>
      </section>

      {/* A player with no rated games gets one empty state under the ratings, not one per section. */}
      {unrated ? <EmptyRecord profile={profile} /> : <>
      <section className="profile-section" aria-labelledby="profile-history">
        <h2 id="profile-history">Rating history</h2>
        <div className="profile-speeds" role="group" aria-label="Speed">
          {SPEEDS.map(name => {
            const Icon = SPEED_ICONS[name];
            return <button key={name} type="button" aria-pressed={name === speed}
              onClick={() => setChosenSpeed({ username, speed: name })}>
              <Icon size={20} aria-hidden="true" />{speedLabel(name)}
            </button>;
          })}
        </div>
        {chartError ? <div className="profile-feedback">
          <p className="error-banner" role="alert">{chartError}</p>
          <button type="button" className="button-quiet" onClick={() => setHistoryRetry(value => value + 1)}>Retry</button>
        </div> : points ? <RatingChart speed={speed} points={points} />
          : <p role="status">Loading rating history…</p>}
      </section>

      <section className="profile-section" aria-labelledby="profile-games">
        <h2 id="profile-games">Recent games</h2>
        {profile.recent_games.length === 0 ? <EmptyRecord profile={profile} />
          : <ul className="profile-games">{profile.recent_games.map(game => <li key={game.id}>
            <div className="profile-game-opponent">
              <Avatar username={game.opponent} avatarKey={game.opponent_avatar_key} size="sm" decorative />
              <span className="profile-game-name" title={game.opponent}>vs {game.opponent_active === false
                ? game.opponent
                : <Link to={`/players/${game.opponent}`}>{game.opponent}</Link>}</span>
            </div>
            <div className="profile-game-result">
              <strong>{OUTCOME[game.outcome]}</strong>
              <span className="profile-muted"> {ratingChange(game)}</span>
              <span className="profile-muted"> · as {game.color === "white" ? "White" : "Black"}</span>
            </div>
            {/* time_control is null for games without a clock. */}
            <div className="profile-muted profile-game-meta">{speedLabel(game.speed)}{game.time_control && ` ${game.time_control}`} · <time
              dateTime={game.ended_at}>{shortDate(game.ended_at)}</time></div>
            {game.viewer_can_replay && <Link className="profile-replay" to={`/history/online/${game.id}`}
              aria-label={`Replay game against ${game.opponent}`}>Replay</Link>}
          </li>)}</ul>}
      </section>
      </>}

      {profile.is_me && <AvatarEditor session={session} hasAvatar={profile.avatar_key !== null}
        onChanged={() => setVersion(value => value + 1)} />}
    </>}
  </section>;
}
