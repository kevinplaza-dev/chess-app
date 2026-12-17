import { Clock, Lightning, Timer } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getLeaderboard, MAX_PAGE, SPEEDS, type Leaderboard, type Speed } from "../api/leaderboard";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { Avatar } from "../components/Avatar";
import "../leaderboard.css";

// Same labels and icons as the HomePage rating row.
const speedTabs = [
  { name: "bullet", label: "Bullet", icon: Lightning },
  { name: "blitz", label: "Blitz", icon: Timer },
  { name: "rapid", label: "Rapid", icon: Clock },
] as const;
const speedLabel = (speed: Speed) => speedTabs.find((tab) => tab.name === speed)?.label ?? speed;

const isSpeed = (value: string | null): value is Speed => SPEEDS.some((speed) => speed === value);

/** Leaderboard URL for one speed and page (page 1 is still written out so links are explicit). */
const pageLink = (speed: Speed, page: number) => `/leaderboard?speed=${speed}&page=${page}`;

type Ratings = { speed: Speed; wins: number; losses: number; draws: number }[];

/** Without a valid ?speed, signed-in players start on the speed they have played most (ties: first). */
function defaultSpeed(ratings: Ratings | undefined): Speed {
  let best: Speed = "blitz";
  let mostGames = 0;
  for (const entry of ratings ?? []) {
    const games = entry.wins + entry.losses + entry.draws;
    if (games > mostGames) { best = entry.speed; mostGames = games; }
  }
  return best;
}

/** Results are tagged with the request they answer so a late response never shows on the wrong view. */
type Tagged<T> = { key: string; value: T };

export function LeaderboardPage() {
  const { user, status, session } = useAuth();
  const [params] = useSearchParams();
  const rawSpeed = params.get("speed");
  const speed: Speed = isSpeed(rawSpeed) ? rawSpeed : defaultSpeed(user?.ratings);
  const rawPage = Number(params.get("page") ?? 1);
  const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= MAX_PAGE ? rawPage : 1;
  const signedIn = user !== null;
  const key = `${user?.id ?? "anonymous"}|${speed}|${page}`;
  const [loaded, setLoaded] = useState<Tagged<Leaderboard> | null>(null);
  const [failure, setFailure] = useState<Tagged<string> | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    // Wait for the session restore so signed-in players get `me` on the first request.
    if (status === "loading") return;
    let active = true;
    setLoaded(null); setFailure(null);
    getLeaderboard(session, signedIn, speed, page).then((value) => {
      if (active) setLoaded({ key, value });
    }).catch((error: unknown) => {
      if (active) setFailure({ key, value: errorMessage(error) });
    });
    return () => { active = false; };
  }, [status, session, signedIn, speed, page, key, retry]);

  const data = loaded?.key === key ? loaded.value : null;
  const error = failure?.key === key ? failure.value : null;
  const label = speedLabel(speed);
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  return <section className="leaderboard-page page-width">
    <div className="leaderboard-heading">
      <h1 tabIndex={-1}>Leaderboard</h1>
      <p>Rated games between players. Ratings marked ? are provisional (fewer than 5 games).</p>
    </div>

    <nav className="leaderboard-tabs" aria-label="Speed">
      {speedTabs.map(({ name, label: tabLabel, icon: Icon }) =>
        <Link key={name} className="leaderboard-tab" to={pageLink(name, 1)}
          aria-current={name === speed ? "page" : undefined}>
          <Icon size={20} aria-hidden="true" />{tabLabel}
        </Link>)}
    </nav>

    {status !== "loading" && !user && <p className="leaderboard-summary">
      <Link to="/login" state={{ from: pageLink(speed, page) }}>Sign in</Link> to see where you rank.
    </p>}
    {user && data && (data.me ? <div className="leaderboard-summary">
      <p><strong>Your rank:</strong> #{data.me.rank} of {data.total} in {label} · {data.me.rating}
        {data.me.provisional && <><span aria-hidden="true">?</span><span className="visually-hidden"> provisional</span></>}</p>
      <Link className="button-quiet" to={pageLink(speed, data.me.page)}>Show my row</Link>
    </div> : <div className="leaderboard-summary">
      <p>Play a rated {speed} game to join the leaderboard.</p>
      <Link className="button-quiet" to="/play">Find a rated game</Link>
    </div>)}

    {error ? <div className="leaderboard-feedback">
      <p className="error-banner" role="alert">{error}</p>
      <button className="button-quiet" onClick={() => setRetry((value) => value + 1)}>Retry</button>
    </div> : !data ? <p role="status">Loading leaderboard…</p>
      : data.items.length === 0 ? <div className="leaderboard-empty">
        {data.total === 0 ? <>
          <h2>No rated {speed} games yet</h2>
          <p>Finish a rated {speed} game to put your name on the board.</p>
          <Link className="button-quiet" to="/play">Find a rated game</Link>
        </> : <>
          <h2>No players on this page</h2>
          <p>This page is past the end of the {speed} leaderboard.</p>
          <Link className="button-quiet" to={pageLink(speed, 1)}>Go to page 1</Link>
        </>}
      </div> : <div className="leaderboard-table-wrap"><table className="leaderboard-table">
        <caption className="visually-hidden">{label} leaderboard, page {page}</caption>
        <thead><tr>
          <th scope="col">Rank</th><th scope="col">Player</th><th scope="col">Rating</th>
          <th scope="col">Games</th><th scope="col" className="leaderboard-record">W–L–D</th>
        </tr></thead>
        <tbody>{data.items.map((row, index) => {
          const mine = row.username === user?.username;
          // Competition ranking: rows sharing a rank with a neighbour are tied.
          const tied = data.items[index - 1]?.rank === row.rank || data.items[index + 1]?.rank === row.rank;
          return <tr key={row.username} className={mine ? "leaderboard-me" : undefined} aria-current={mine ? "true" : undefined}>
            <td>{row.rank}{tied && <span className="visually-hidden"> (tied)</span>}</td>
            <td><span className="leaderboard-player">
              <Avatar username={row.username} avatarKey={row.avatar_key} size="sm" decorative />
              <Link to={`/players/${row.username}`}>{row.username}</Link>
              {mine && <span className="leaderboard-you">You</span>}
            </span></td>
            <td>{row.rating}{row.provisional && <><span aria-hidden="true">?</span><span className="visually-hidden"> provisional</span></>}</td>
            <td>{row.games}</td>
            <td className="leaderboard-record">
              <span aria-hidden="true">{row.wins}–{row.losses}–{row.draws}</span>
              <span className="visually-hidden">{row.wins} wins, {row.losses} losses, {row.draws} draws</span>
            </td>
          </tr>;
        })}</tbody>
      </table></div>}

    {data && data.items.length > 0 && <nav className="leaderboard-pagination" aria-label="Leaderboard pages">
      {page > 1 ? <Link className="button-quiet" to={pageLink(speed, page - 1)}>Previous</Link>
        : <span className="leaderboard-page-gap" />}
      <span aria-live="polite">Page {page} of {totalPages}</span>
      {data.has_more && page < MAX_PAGE ? <Link className="button-quiet" to={pageLink(speed, page + 1)}>Next</Link>
        : <span className="leaderboard-page-gap" />}
    </nav>}
  </section>;
}
