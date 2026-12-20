import { useEffect, useState, type MouseEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getLeaderboard, MAX_PAGE, type Leaderboard } from "../api/leaderboard";
import { SPEEDS, speedLabel, type Speed } from "../api/players";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { Avatar } from "../components/Avatar";
import { mostPlayedSpeed, Provisional, SPEED_ICONS } from "../components/ratings";

const isSpeed = (value: string | null): value is Speed => SPEEDS.some((speed) => speed === value);

/** Leaderboard URL for one speed and page (page 1 is still written out so links are explicit). */
const pageLink = (speed: Speed, page: number) => `/leaderboard?speed=${speed}&page=${page}`;

/** Results are tagged with the request they answer so a late response never shows on the wrong view.
 * `view` (viewer + speed) lets the previous page stay on screen while the next page of the same board loads. */
type Tagged<T> = { key: string; view: string; page: number; value: T };

/** An unavailable Previous/Next stays a focusable link (aria-disabled) so focus isn't dropped on <body>. */
function PageLink({ to, enabled, children }: { to: string; enabled: boolean; children: string }) {
  const block = (event: MouseEvent) => { if (!enabled) event.preventDefault(); };
  return <Link className="button-quiet" to={to} aria-disabled={enabled ? undefined : true} onClick={block}>{children}</Link>;
}

export function LeaderboardPage() {
  const { user, status, session } = useAuth();
  const [params] = useSearchParams();
  const rawSpeed = params.get("speed");
  const speed: Speed = isSpeed(rawSpeed) ? rawSpeed
    : mostPlayedSpeed(user?.ratings.map((entry) => ({ speed: entry.speed, games: entry.wins + entry.losses + entry.draws })));
  const rawPage = Number(params.get("page") ?? 1);
  const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= MAX_PAGE ? rawPage : 1;
  const signedIn = user !== null;
  const view = `${user?.id ?? "anonymous"}|${speed}`;
  const key = `${view}|${page}`;
  const [loaded, setLoaded] = useState<Tagged<Leaderboard> | null>(null);
  const [failure, setFailure] = useState<Omit<Tagged<string>, "view" | "page"> | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    // Wait for the session restore so signed-in players get `me` on the first request.
    if (status === "loading") return;
    let active = true;
    setFailure(null);
    getLeaderboard(session, signedIn, speed, page).then((value) => {
      if (active) setLoaded({ key, view, page, value });
    }).catch((error: unknown) => {
      if (active) setFailure({ key, value: errorMessage(error) });
    });
    return () => { active = false; };
  }, [status, session, signedIn, speed, page, key, view, retry]);

  const error = failure?.key === key ? failure.value : null;
  const fresh = loaded?.key === key ? loaded : null;
  // Another page of the same board stays visible (aria-busy) until this one arrives: no layout jump, and
  // the pagination links keep keyboard focus. A different speed or viewer starts from "Loading…".
  const shown = fresh ?? (!error && loaded?.view === view ? loaded : null);
  const data = shown?.value ?? null;
  const loading = !fresh && !error;
  const label = speedLabel(speed);
  // Only pages up to MAX_PAGE are served, so the count stops there too (Next is unavailable on that page).
  const totalPages = data ? Math.min(MAX_PAGE, Math.max(1, Math.ceil(data.total / data.page_size))) : 1;

  return <section className="leaderboard-page page-width">
    <div className="leaderboard-heading">
      <h1 tabIndex={-1}>Leaderboard</h1>
      <p>Rated games between players. Ratings marked ? are provisional (fewer than 5 games).</p>
    </div>

    <nav className="leaderboard-tabs" aria-label="Speed">
      {SPEEDS.map((name) => {
        const Icon = SPEED_ICONS[name];
        return <Link key={name} className="leaderboard-tab" to={pageLink(name, 1)}
          aria-current={name === speed ? "page" : undefined}>
          <Icon size={20} aria-hidden="true" />{speedLabel(name)}
        </Link>;
      })}
    </nav>

    {status !== "loading" && !user && <p className="leaderboard-summary">
      {/* One flex item, so the summary's space-between doesn't push the words away from the link. */}
      <span><Link to="/login" state={{ from: pageLink(speed, page) }}>Sign in</Link> to see where you rank.</span>
    </p>}
    {user && data && (data.me ? <div className="leaderboard-summary">
      <p><strong>Your rank:</strong> #{data.me.rank} of {data.total} in {label} · {data.me.rating}
        <Provisional show={data.me.provisional} /></p>
      {data.me.page !== null ? <Link className="button-quiet" to={pageLink(speed, data.me.page)}>Show my row</Link>
        : <p>The leaderboard lists the top 25,000 places, so your row is not shown.</p>}
    </div> : data.total > 0 && <div className="leaderboard-summary">
      {/* An empty board has its own "Find a rated game" below, so only one shows. */}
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
      </div> : <div className="leaderboard-table-wrap" aria-busy={loading}><table className="leaderboard-table">
        <caption className="visually-hidden">{label} leaderboard, page {shown?.page ?? page}</caption>
        <thead><tr>
          <th scope="col">Rank</th><th scope="col">Player</th><th scope="col">Rating</th>
          <th scope="col">Games</th><th scope="col" className="leaderboard-record">W–L–D</th>
        </tr></thead>
        <tbody>{data.items.map((row, index) => {
          const mine = row.username === user?.username;
          // Competition ranking: rows sharing a rank with a neighbour are tied. A page's first row ranked above its
          // position shares the rank with the previous page's last row. (A tie running onto the next page isn't
          // visible from this page's rows, so that last row gets no "(tied)".)
          const position = ((shown?.page ?? page) - 1) * data.page_size + index + 1;
          const tied = data.items[index - 1]?.rank === row.rank || data.items[index + 1]?.rank === row.rank
            || (index === 0 && row.rank < position);
          return <tr key={row.username} className={mine ? "leaderboard-me" : undefined} aria-current={mine ? "true" : undefined}>
            <td>{row.rank}{tied && <span className="visually-hidden"> (tied)</span>}</td>
            <td><span className="leaderboard-player">
              <Avatar username={row.username} avatarKey={row.avatar_key} size="sm" decorative />
              <Link to={`/players/${row.username}`}>{row.username}</Link>
              {mine && <span className="leaderboard-you">You</span>}
            </span></td>
            <td>{row.rating}<Provisional show={row.provisional} /></td>
            <td>{row.games}</td>
            <td className="leaderboard-record">
              <span aria-hidden="true">{row.wins}–{row.losses}–{row.draws}</span>
              <span className="visually-hidden">{row.wins} wins, {row.losses} losses, {row.draws} draws</span>
            </td>
          </tr>;
        })}</tbody>
      </table></div>}

    {!error && data && data.items.length > 0 && <nav className="leaderboard-pagination" aria-label="Leaderboard pages">
      <PageLink to={pageLink(speed, Math.max(1, page - 1))} enabled={!loading && page > 1}>Previous</PageLink>
      <span aria-live="polite">{loading ? `Loading page ${page}…` : `Page ${page} of ${totalPages}`}</span>
      <PageLink to={pageLink(speed, Math.min(MAX_PAGE, page + 1))}
        enabled={!loading && data.has_more && page < MAX_PAGE}>Next</PageLink>
    </nav>}
  </section>;
}
