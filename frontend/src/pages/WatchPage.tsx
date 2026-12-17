import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { z } from "zod";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { Avatar } from "../components/Avatar";
import { Chessboard } from "../components/Chessboard";
import { GameClock } from "../components/GameClock";
import { resultHeading, spectatorStateSchema, type SpectatorState } from "../types/api";
import "../board.css";

const storageKey = (id: string) => `chess-watch-key:${id}`;
const INVALID = "This watch link is no longer valid";

/**
 * Moves the `#k=` key out of the address bar before anything else runs, so it never reaches
 * a request, the history entry or a referrer. The key waits in sessionStorage across a sign-in.
 */
function takeWatchKey(id: string): string | null {
  const match = /(?:^#|&)k=([^&]+)/.exec(location.hash);
  if (location.hash) history.replaceState(history.state, "", location.pathname + location.search);
  if (match?.[1]) {
    let key: string;
    try { key = decodeURIComponent(match[1]); } catch {
      // A malformed escape (a stray "%") is a broken link, not a crash; an older stored key must not stand in.
      forgetWatchKey(id);
      return null;
    }
    try { sessionStorage.setItem(storageKey(id), key); } catch { /* Storage can be disabled. */ }
    return key;
  }
  try { return sessionStorage.getItem(storageKey(id)); } catch { return null; }
}
function forgetWatchKey(id: string): void {
  try { sessionStorage.removeItem(storageKey(id)); } catch { /* Storage can be disabled. */ }
}

export function WatchPage() {
  const { id = "" } = useParams();
  // Lazy state runs during the first render, before any effect can send a request.
  const [key] = useState(() => takeWatchKey(id));
  const { user, status } = useAuth();
  if (status === "loading") return <p className="page-width" role="status">Restoring session…</p>;
  if (!user) return <Navigate to="/login" replace state={{ from: `/watch/${id}` }} />;
  return <WatchRoom key={`${user.id}-${id}`} id={id} watchKey={key} />;
}

function WatchRoom({ id, watchKey }: { id: string; watchKey: string | null }) {
  const { session } = useAuth();
  const [state, setState] = useState<(SpectatorState & { receivedAt: number }) | null>(null);
  const [connection, setConnection] = useState("Connecting…");
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!watchKey || !z.uuid().safeParse(id).success) { setInvalid(true); forgetWatchKey(id); return; }
    let stopped = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const schedule = () => {
      if (stopped) return;
      setConnection("Reconnecting…");
      retry = setTimeout(() => { void connect(); }, Math.min(1000 * 2 ** attempts++, 15000) + Math.random() * 500);
    };
    async function connect() {
      try {
        const token = await session.accessTokenNow();
        if (stopped) return;
        const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/v1/games/${id}/watch`);
        socket = ws;
        watchdog = setTimeout(() => ws.close(), 10000);
        ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token, watch_key: watchKey }));
        ws.onmessage = event => {
          if (stopped || socket !== ws) return;
          try {
            const data: unknown = JSON.parse(String(event.data));
            clearTimeout(watchdog);
            watchdog = setTimeout(() => ws.close(), 45000);
            if (z.object({ type: z.literal("heartbeat") }).safeParse(data).success) return;
            const next = spectatorStateSchema.parse(data);
            if (next.id !== id) throw new Error("Different game");
            attempts = 0;
            forgetWatchKey(id); // Accepted once; reconnects use the copy in memory.
            setState(previous => !previous || next.version > previous.version ||
              (next.version === previous.version && next.activity_version >= previous.activity_version)
              ? { ...next, receivedAt: performance.now() } : previous);
            setError(null);
            setConnection("Connected");
          } catch { setError("Invalid server message"); ws.close(); }
        };
        ws.onclose = event => {
          clearTimeout(watchdog);
          if (stopped) return;
          // 1008/4403: wrong key, watching off or link rotated. 1013 (server busy, rate limited or timed out)
          // and every other close keep the key and retry with backoff.
          if (event.code === 1008 || event.code === 4403) {
            setInvalid(true); setConnection("Disconnected"); forgetWatchKey(id); return;
          }
          schedule();
        };
        ws.onerror = () => ws.close();
      } catch (failure: unknown) {
        if (stopped) return;
        setError(errorMessage(failure));
        schedule();
      }
    }
    void connect();
    return () => { stopped = true; clearTimeout(retry); clearTimeout(watchdog); socket?.close(); };
  }, [id, watchKey, session]);

  if (invalid) return <section className="practice page-width">
    <h1 tabIndex={-1}>Watch a game</h1>
    <p className="error-banner" role="alert">{INVALID}</p>
    <p className="board-hint">Ask a player for a new link.</p>
  </section>;

  const ended = state != null && (state.status !== "active" || state.result !== "*");
  const turn = state?.position.turn === "w" ? "White" : "Black";
  function seat(color: "w" | "b") {
    const player = color === "w" ? state?.white : state?.black;
    return <div className="player-strip">
      {player && <Avatar username={player.username} avatarKey={player.avatar_key} size="sm" decorative />}
      <div className="game-player"><span>{player?.username ?? (color === "w" ? "White" : "Black")} · {color === "w" ? "White" : "Black"}</span>
        {player?.rating != null && <span className="player-rating">{player.rating}</span>}
      </div>
      {state?.clock?.timed && <GameClock color={color === "w" ? "White" : "Black"}
        milliseconds={color === "w" ? state.clock.white_ms : state.clock.black_ms}
        running={!ended && state.clock.running && state.position.turn === color} receivedAt={state.receivedAt} />}
    </div>;
  }
  return <section className="practice page-width watch-page">
    <div className="practice-heading">
      <h1 tabIndex={-1}>{state ? `Watching ${state.white.username} vs ${state.black.username}` : "Watching game"}</h1>
      <span>Spectating</span>
    </div>
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="board-toolbar"><div role="status">
      {!state ? <h2 className="turn-status">Loading game…</h2> : ended
        ? <><h2 className="turn-status">Game over</h2><p className="watch-result">{resultHeading(state.result, state.status === "aborted" ? "aborted" : state.termination)}</p></>
        : <h2 className="turn-status">{turn} to move</h2>}
    </div><span role="status">{connection}</span></div>
    <div className="practice-layout"><div className="board-column">
      {seat("b")}
      {state && <Chessboard readOnly describedBy="replay-help" busy={false} flipped={false} onMove={() => {}}
        lastMove={state.moves.at(-1)?.uci ?? null}
        // The board shows no move hints for spectators: no legal moves and a non-null ending.
        state={{ ...state.position, legal_moves: [], ending: state.position.ending ?? "spectating" }} />}
      {seat("w")}
      <p id="replay-help" className="board-hint">Read-only live view. Moves appear as the players make them; you cannot move pieces.</p>
    </div><aside className="board-sidebar">
      <p>You are watching through a private link. Players’ chat is not shown.</p>
      <h2>Moves</h2>{state?.moves.length === 0 && <p>No moves yet. White starts.</p>}
      <ol className="game-moves" aria-label="Move history">{state?.moves.map((move, index) =>
        <li key={index}>{index % 2 === 0 ? "White" : "Black"}: {move.san}</li>)}</ol>
    </aside></div>
  </section>;
}
