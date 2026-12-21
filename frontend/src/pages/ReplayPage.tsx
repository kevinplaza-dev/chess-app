import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { z } from "zod";
import { replaySchema, sourceSchema, type Replay } from "../api/history";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { SessionStatus } from "../components/SessionStatus";
import { SignInGate } from "../components/SignInGate";
import { ReplayBoard } from "../components/ReplayBoard";

export function ReplayPage() {
  const { source, id } = useParams();
  const { search } = useLocation();
  const { user, status, session } = useAuth();
  const path = `/history/${source}/${id}`;
  const [loaded, setLoaded] = useState<{ owner: string; path: string; game: Replay } | null>(null);
  const [failure, setFailure] = useState<{ owner: string; path: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const valid = sourceSchema.safeParse(source).success && z.uuid().safeParse(id).success;
  useEffect(() => {
    if (!user || !valid) return;
    let active = true;
    setLoaded(null); setFailure(null);
    void session.authorized(path, replaySchema).then(game => {
      if (game.id !== id || game.source !== source) throw new Error("The server returned a different game.");
      if (active) setLoaded({ owner: user.id, path, game });
    }).catch((error: unknown) => {
      if (active) setFailure({ owner: user.id, path, message: errorMessage(error) });
    });
    return () => { active = false; };
  }, [user?.id, session, path, valid, retry]);
  const game = loaded?.owner === user?.id && loaded?.path === path ? loaded.game : null;
  const error = failure?.owner === user?.id && failure?.path === path ? failure.message : null;
  if (status === "loading" || status === "error") return <SessionStatus />;
  if (!user) return <SignInGate title="Game replay" lead="Sign in or create an account to see this game." from={`${path}${search}`} />;
  const back = <Link className="history-back" to={`/history${search}`}>Back to your games</Link>;
  // A loaded replay puts the link in its title row; every other state keeps it above the heading.
  return <div className="history-page replay-page page-width">
    {!game && back}
    {!valid ? <><h1 tabIndex={-1}>Game replay</h1><p role="alert" className="error-banner">This replay link is broken. Open the game again from your games.</p></> : error ?
      <><h1 tabIndex={-1}>Game replay</h1><p role="alert" className="error-banner">{error}</p><button className="button-quiet" onClick={() => setRetry(value => value + 1)}>Retry</button></> :
      game ? <ReplayBoard key={`${user.id}-${source}-${id}`} game={game} backLink={back} /> : <><h1 tabIndex={-1}>Game replay</h1><p role="status">Loading game…</p></>}
  </div>;
}
