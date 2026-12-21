import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { historySchema, type HistoryItem } from "../api/history";
import { SPEEDS, speedLabel } from "../api/players";
import { useAppearance } from "../appearance/AppearanceProvider";
import { themes } from "../appearance/appearance";
import { useAuth } from "../auth/AuthProvider";
import { useActiveGames } from "../components/ActiveGames";
import { Avatar } from "../components/Avatar";
import { ChessArtwork } from "../components/ChessArtwork";
import { gamesPlayed, monthYear, RatingFigure, RecordText, SPEED_ICONS, useProvisional } from "../components/ratings";
import { SessionStatus } from "../components/SessionStatus";
import { timeControlSchema, timeControls } from "../types/api";

const speeds = SPEEDS.map((name) => ({
  name, label: speedLabel(name), icon: SPEED_ICONS[name],
  clocks: timeControlSchema.options.filter((clock) => timeControls[clock].speed === name),
}));

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

// The boards need the piece artwork, a chunk of its own; the page shows without waiting for it, or if it fails.
const loadRecentGames = () => import("../components/RecentGames");
const RecentGames = lazy<Awaited<ReturnType<typeof loadRecentGames>>["RecentGames"]>(() => loadRecentGames().then(m => ({ default: m.RecentGames }), () => ({ default: () => null })));

const recentPlaceholder = <section className="recent-section" aria-hidden="true">
  <div className="recent-head"><h2>Recent games</h2></div>
  <div className="recent-list">{[1, 2, 3].map(key => <div key={key} className="recent-game"><span /></div>)}</div>
</section>;

/** The latest finished online games: undefined while they load, null if that failed. */
function useFinishedGames(): HistoryItem[] | null | undefined {
  const { user, session } = useAuth();
  const [loaded, setLoaded] = useState<{ owner: string; games: HistoryItem[] | null }>();
  useEffect(() => {
    if (!user) return;
    let active = true;
    const show = (games: HistoryItem[] | null) => { if (active) setLoaded({ owner: user.id, games }); };
    void loadRecentGames().catch(() => { /* The lazy component handles it. */ });
    session.authorized("/history?page=1&source=online", historySchema)
      .then(data => show(data.items.filter(game => game.status === "finished")), () => show(null));
    return () => { active = false; };
  }, [user?.id, session]);
  return loaded?.owner === user?.id ? loaded?.games : undefined;
}

export function HomePage() {
  const { status, user, session } = useAuth();
  const { appearance } = useAppearance();
  const provisional = useProvisional(user?.username ?? "", user?.ratings ?? []);
  const active = useActiveGames();
  const finished = useFinishedGames();
  useEffect(() => {
    if (user) void session.reloadUser().catch(() => { /* Keep the last loaded account details. */ });
  }, [session, user?.id]);
  if (status === "loading" || status === "error") return <SessionStatus />;
  if (!user) return <section className="home-hero page-width">
    <div className="home-intro">
      <h1 tabIndex={-1}>Find a game at your rating</h1>
      <p>Rated bullet, blitz and rapid pairings, a computer opponent in three levels, and a replay of every finished game.</p>
      <div className="hero-actions">
        <Link className="button-primary" to="/register">Create account</Link>
        <Link className="text-link" to="/login">Sign in</Link>
      </div>
      <p className="home-note">The <Link className="text-link" to="/practice">practice board</Link> and
        the <Link className="text-link" to="/leaderboard">leaderboard</Link> are open without an account.</p>
    </div>
    <ChessArtwork compact />
    <section className="home-clocks" aria-labelledby="home-clocks-heading">
      <div className="home-clocks-heading">
        <h2 id="home-clocks-heading">Time controls</h2>
        <p>Minutes + seconds added per move</p>
      </div>
      <dl>
        {speeds.map(({ name, label, icon: Icon, clocks }) => <div key={name}>
          <dt><Icon size={20} aria-hidden="true" />{label}</dt>
          <dd>{clocks.map((clock) => <span key={clock} title={timeControls[clock].label}>{clock}</span>)}</dd>
        </div>)}
      </dl>
    </section>
  </section>;

  const theme = themes.find((entry) => entry.id === appearance.theme) ?? themes[0];
  const current = active?.[0];
  return <section className="account-page page-width">
    <header className="account-heading">
      <h1 tabIndex={-1}>{user.username}</h1>
      <p>Member since {monthYear(user.created_at)}</p>
      <div className="hero-actions account-actions">
        {/* /play only sends you back to a rated game in progress, so that one leaves the computer as the other choice. */}
        {current ? <Link className="button-primary" to={`/games/${current.id}`}>Resume game</Link>
          : <Link className="button-primary" to="/play">Find a rated game</Link>}
        {current && !current.rated ? <Link className="button-quiet" to="/play">Find a rated game</Link>
          : <Link className="button-quiet" to="/games">Play the computer</Link>}
        <Link className="text-link" to="/practice">Practice board</Link>
      </div>
    </header>
    {active === null || finished === undefined ? recentPlaceholder : (current || finished) &&
      <Suspense fallback={recentPlaceholder}>
        <RecentGames username={user.username} current={current} finished={finished ?? []} />
      </Suspense>}
    <div className="account-content">
      <section className="ratings-section" aria-labelledby="ratings-heading">
        <h2 id="ratings-heading">Your ratings</h2>
        <div className="rating-list">
          {speeds.map(({ name, label, icon: Icon }) => {
            const rating = user.ratings.find((entry) => entry.speed === name);
            const games = gamesPlayed(rating);
            // As on the profile: before the first rated game the stored 1200 is only a starting point, so no number.
            return <article className="rating-row" key={name} aria-label={`${label} rating`}>
              <Icon className="rating-icon" size={24} aria-hidden="true" />
              <div className="rating-name">
                <h3>{label}</h3>
                <span>{rating && games > 0 ? plural(games, "rated game") : "No rated games yet"}</span>
              </div>
              {rating && games > 0 && <>
                <p className="rating-record"><RecordText record={rating} /></p>
                <strong className="rating-value"><RatingFigure rating={rating.rating} provisional={provisional(name)} /></strong>
              </>}
            </article>;
          })}
        </div>
      </section>
      <section className="account-details" aria-labelledby="account-details-heading">
        <h2 id="account-details-heading">Account</h2>
        <dl>
          <div><dt>Email address</dt><dd>{user.email}</dd></div>
          <div><dt>Public profile</dt><dd className="account-profile">
            <Avatar username={user.username} avatarKey={user.avatar_key} size="md" decorative />
            <Link className="text-link" to={`/players/${user.username}`}>View public profile</Link>
          </dd></div>
          <div><dt>Appearance</dt><dd><Link className="text-link" to="/appearance">{theme.name} theme</Link></dd></div>
        </dl>
      </section>
    </div>
  </section>;
}
