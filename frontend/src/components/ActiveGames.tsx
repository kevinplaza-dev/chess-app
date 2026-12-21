import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { activeGamesSchema, clockLabel, type ActiveGame } from "../api/history";
import { useAuth } from "../auth/AuthProvider";

/** The signed-in player's games in progress, the most urgent first; null while they load, none if that fails. */
export function useActiveGames(): ActiveGame[] | null {
  const { user, session } = useAuth();
  const [loaded, setLoaded] = useState<{ owner: string; games: ActiveGame[] } | null>(null);
  useEffect(() => {
    if (!user) return;
    let active = true;
    const show = (games: ActiveGame[]) => { if (active) setLoaded({ owner: user.id, games }); };
    // A page that also does something else is not worth an error banner for this.
    session.authorized("/history/active", activeGamesSchema).then(data => show(data.games), () => show([]));
    return () => { active = false; };
  }, [user?.id, session]);
  return loaded && loaded.owner === user?.id ? loaded.games : null;
}

export const activeOpponent = (game: ActiveGame): string => game.color === "w" ? game.black : game.white;
export const isYourMove = (game: ActiveGame): boolean => game.fen.split(" ")[1] === game.color;

/** "In progress" at the top of the game list and the New game page: the way back to every open game. */
export function ActiveGames() {
  const games = useActiveGames();
  if (!games?.length) return null;
  return <section className="active-games" aria-labelledby="active-games-heading">
    <h2 id="active-games-heading">In progress</h2>
    <ul>{games.map(game => <li key={game.id}>
      <p><strong title={activeOpponent(game)}>vs {activeOpponent(game)}</strong>
        <span>{game.rated ? "Rated" : "Unrated"} · {clockLabel(game.time_control)} · {isYourMove(game) ? "your move" : "their move"}</span></p>
      <Link className="text-link" to={`/games/${game.id}`} aria-label={`Resume game against ${activeOpponent(game)}`}>Resume game</Link>
    </li>)}</ul>
  </section>;
}
