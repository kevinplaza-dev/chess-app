import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { START_FEN } from "../api/board";
import { clockLabel, OUTCOME, viewerOutcome, type ActiveGame, type HistoryItem } from "../api/history";
import { activeOpponent, isYourMove } from "./ActiveGames";
import { BoardThumb } from "./BoardThumb";
import { shortDate } from "./ratings";

const EMPTY_FEN = "8/8/8/8/8/8/8/8 w - - 0 1";

function Entry({ fen, color, children }: { fen: string; color: "w" | "b"; children: ReactNode }) {
  return <li className="recent-game"><BoardThumb fen={fen} color={color} /><div>{children}</div></li>;
}

/** The home page's row of three boards: the game in progress, then the last finished ones at their final position. */
export function RecentGames({ username, current, finished }: {
  username: string; current: ActiveGame | undefined; finished: readonly HistoryItem[];
}): ReactNode {
  const shown = finished.slice(0, current ? 2 : 3);
  const none = !current && shown.length === 0;
  return <section className="recent-section" aria-labelledby="recent-heading">
    <div className="recent-head">
      <h2 id="recent-heading">Recent games</h2>
      {!none && <Link className="text-link" to="/history">All games</Link>}
    </div>
    {none ? <div className="recent-empty">
      <BoardThumb fen={START_FEN} color="w" />
      <div><strong>No finished games yet</strong>
        <p>Your last three games show here with their final position. A first rated game gives you a rating; games
          against the computer don't change it.</p></div>
    </div> : <ul className="recent-list">
      {current && <Entry fen={current.fen} color={current.color}>
        <p><strong className="recent-good">In progress</strong> · {isYourMove(current) ? "your move" : "their move"}</p>
        <p className="recent-opponent" title={activeOpponent(current)}>vs {activeOpponent(current)}</p>
        <p>{clockLabel(current.time_control)}</p>
        <Link className="text-link" to={`/games/${current.id}`} aria-label={`Resume game against ${activeOpponent(current)}`}>Resume game</Link>
      </Entry>}
      {shown.map(game => {
        const white = game.white === username;
        const opponent = white ? game.black : game.white;
        const outcome = viewerOutcome(game, username);
        return <Entry key={game.id} fen={game.final_fen ?? EMPTY_FEN} color={white ? "w" : "b"}>
          <p><strong className={outcome === "win" ? "recent-good" : undefined}>{OUTCOME[outcome]}</strong></p>
          <p className="recent-opponent" title={opponent}>vs {opponent}</p>
          <p>{clockLabel(game.time_control)}</p>
          <p><time dateTime={game.created_at}>{shortDate(game.created_at)}</time></p>
          <Link className="text-link" to={`/history/online/${game.id}`} aria-label={`Replay your game against ${opponent}`}>Replay</Link>
        </Entry>;
      })}
    </ul>}
  </section>;
}
