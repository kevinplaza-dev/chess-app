import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router-dom";
import { z } from "zod";
import { ApiError } from "../api/client";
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
  const [failure, setFailure] = useState<{ owner: string; path: string; message: string; missing: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const valid = sourceSchema.safeParse(source).success && z.uuid().safeParse(id).success && id === id?.toLowerCase();
  useEffect(() => {
    if (!user || !valid) return;
    let active = true;
    setLoaded(null); setFailure(null);
    void session.authorized(path, replaySchema).then(game => {
      if (game.id !== id || game.source !== source) throw new Error("The server returned a different game.");
      if (active) setLoaded({ owner: user.id, path, game });
    }).catch((error: unknown) => {
      if (active) setFailure({ owner: user.id, path, message: errorMessage(error), missing: error instanceof ApiError && error.status === 404 });
    });
    return () => { active = false; };
  }, [user?.id, session, path, valid, retry]);
  const game = loaded?.owner === user?.id && loaded?.path === path ? loaded.game : null;
  const error = failure?.owner === user?.id && failure?.path === path ? failure : null;
  // The server sends lowercase ids; an uppercase link would never match its answer.
  if (id && id !== id.toLowerCase()) return <Navigate replace to={`/history/${source}/${id.toLowerCase()}${search}`} />;
  if (status === "loading" || status === "error") return <SessionStatus />;
  if (!user) return <SignInGate title="Game replay" lead="Sign in or create an account to see this game." from={`${path}${search}`} />;
  const back = <Link className="history-back" to={`/history${search}`}>Back to your games</Link>;
  // A loaded replay puts the link in its title row; every other state keeps it above the heading.
  return <div className="history-page replay-page page-width">
    {!game && back}
    {!valid ? <><h1 tabIndex={-1}>Game replay</h1><div className="history-feedback"><p role="alert" className="error-banner">This replay link is broken. Open the game again from your games.</p></div></> : error ?
      <><h1 tabIndex={-1}>Game replay</h1><div className="history-feedback"><p role="alert" className="error-banner">{error.message}</p>
        {!error.missing && <button className="button-quiet" onClick={() => setRetry(value => value + 1)}>Retry</button>}</div></> :
      game ? <ReplayBoard key={`${user.id}-${source}-${id}`} game={game} backLink={back} /> : <><h1 tabIndex={-1}>Game replay</h1><p role="status">Loading game…</p></>}
  </div>;
}
