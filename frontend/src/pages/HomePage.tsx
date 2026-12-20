import { useEffect } from "react";
import { Link } from "react-router-dom";
import { SPEEDS, speedLabel } from "../api/players";
import { useAuth } from "../auth/AuthProvider";
import { Avatar } from "../components/Avatar";
import { ChessArtwork } from "../components/ChessArtwork";
import { monthYear, SPEED_ICONS } from "../components/ratings";
import { SessionStatus } from "../components/SessionStatus";

const speeds = SPEEDS.map((name) => ({ name, label: speedLabel(name), icon: SPEED_ICONS[name] }));

export function HomePage() {
  const { status, user, session } = useAuth();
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
  </section>;

  return <section className="account-page page-width">
    <header className="account-heading">
      <h1 tabIndex={-1}>Welcome, {user.username}</h1>
      <p>Member since {monthYear(user.created_at)}</p>
      <div className="hero-actions account-actions">
        <Link className="button-primary" to="/play">Find a rated game</Link>
        <Link className="button-quiet" to="/games">Play the computer</Link>
        <Link className="text-link" to="/practice">Practice board</Link>
      </div>
    </header>
    <div className="account-content">
      <section className="ratings-section" aria-labelledby="ratings-heading">
        <h2 id="ratings-heading">Your ratings</h2>
        <div className="rating-list">
          {speeds.map(({ name, label, icon: Icon }) => {
            const rating = user.ratings.find((entry) => entry.speed === name);
            const games = rating ? rating.wins + rating.losses + rating.draws : 0;
            return <article className="rating-row" key={name} aria-label={`${label} rating`}>
              <Icon className="rating-icon" size={24} aria-hidden="true" />
              <h3>{label}</h3>
              <div className="rating-value"><strong>{rating?.rating ?? "No rating"}</strong>
                <span>{games === 0 ? "Starting rating" : `${games} rated game${games === 1 ? "" : "s"}`}</span>
              </div>
            </article>;
          })}
        </div>
      </section>
      <aside className="account-details" aria-labelledby="account-details-heading">
        <Avatar username={user.username} avatarKey={user.avatar_key} size="lg" decorative />
        <h2 id="account-details-heading">Account</h2>
        <dl>
          <div><dt>Email address</dt><dd>{user.email}</dd></div>
        </dl>
        <p className="account-profile-link"><Link className="text-link" to={`/players/${user.username}`}>View public profile</Link></p>
      </aside>
    </div>
  </section>;
}
