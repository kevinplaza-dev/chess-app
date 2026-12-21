import { useEffect, useRef, useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { z } from "zod";
import { openGameSocket } from "../api/gameSocket";
import { useAuth } from "../auth/AuthProvider";
import { Avatar } from "../components/Avatar";
import { Chessboard } from "../components/Chessboard";
import { GameClock } from "../components/GameClock";
import { MoveList } from "../components/MoveList";
import { CapturedPieces } from "../components/Piece";
import { START_BOARD, materialFromMoves } from "../chess/material";
import { SessionStatus } from "../components/SessionStatus";
import { isNewer, resultHeading, spectatorStateSchema, type SpectatorState } from "../types/api";

const storageKey = (id: string) => `chess-watch-key:${id}`;
const KEY_IN_HASH = /(?:^#|&)k=([^&]+)/;
const INVALID = "This watch link was turned off or replaced.";

/**
 * Moves the `#k=` key out of the address bar before anything else runs, so it never reaches
 * a request, the history entry or a referrer. The key stays in this tab's sessionStorage, across a
 * sign-in and reloads, until the server rejects it.
 */
function takeWatchKey(id: string): string | null {
  const match = KEY_IN_HASH.exec(location.hash);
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
  // The server sends lowercase ids; an uppercase link would never match its state frames.
  const id = (useParams().id ?? "").toLowerCase();
  // Lazy state runs during the first render, before any effect can send a request.
  const [key, setKey] = useState(() => takeWatchKey(id));
  useEffect(() => {
    // Pasting a new link to this game in the same tab only changes the hash; nothing reloads.
    const onHashChange = () => { if (KEY_IN_HASH.test(location.hash)) setKey(takeWatchKey(id)); };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [id]);
  const { user, status } = useAuth();
  if (status === "loading" || status === "error") return <SessionStatus />;
  if (!user) return <Navigate to="/login" replace state={{ from: `/watch/${id}` }} />;
  return <WatchRoom key={`${user.id}-${id}-${key}`} id={id} watchKey={key} />;
}

function WatchRoom({ id, watchKey }: { id: string; watchKey: string | null }) {
  const { session } = useAuth();
  const [state, setState] = useState<(SpectatorState & { receivedAt: number }) | null>(null);
  const [connection, setConnection] = useState("Connecting…");
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalidHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!watchKey || !z.uuid().safeParse(id).success) { setInvalid(true); forgetWatchKey(id); return; }
    return openGameSocket({
      path: `/games/${id}/watch`,
      auth: async () => ({ token: await session.accessTokenNow(), watch_key: watchKey }),
      onFrame: data => {
        const next = spectatorStateSchema.parse(data);
        if (next.id !== id) throw new Error("Different game");
        setState(previous => isNewer(next, previous) ? { ...next, receivedAt: performance.now() } : previous);
        setError(null);
        setConnection("Connected");
        return true;
      },
      onError: setError,
      onRetry: () => setConnection("Reconnecting…"),
      // 1000: the game ended a minute ago; the last state stays. 1008/4403: wrong key, watching off or
      // link rotated. 1013 (server busy, rate limited or timed out) and every other close retry with backoff.
      onClose: code => {
        if (code === 1000) { setConnection("Disconnected"); return true; }
        if (code !== 1008 && code !== 4403) return false;
        setInvalid(true); setConnection("Disconnected"); forgetWatchKey(id); return true;
      },
    });
  }, [id, watchKey, session]);

  // The invalid view replaces the focused "Watching game" heading; focus its own instead of leaving it on <body>.
  useEffect(() => {
    if (invalid && document.activeElement === document.body) invalidHeading.current?.focus();
  }, [invalid]);

  if (invalid) return <section className="practice page-width">
    <div className="practice-heading"><h1 tabIndex={-1} ref={invalidHeading}>Watch a game</h1></div>
    <div className="history-feedback"><p className="error-banner" role="alert">{INVALID}</p>
      <p className="board-hint">Ask a player for a new link.</p></div>
  </section>;

  const ended = state != null && (state.status !== "active" || state.result !== "*");
  const turn = state?.position.turn === "w" ? "White" : "Black";
  function seat(color: "w" | "b") {
    const player = color === "w" ? state?.white : state?.black;
    const side = color === "w" ? "White" : "Black";
    return <div className="player-strip">
      {player && <Avatar username={player.username} avatarKey={player.avatar_key} size="sm" decorative />}
      <div className="player-info"><div className="game-player"><span>{player?.username ?? side}</span>
        {player && <span className="player-rating">{side}</span>}
        {player?.rating != null && <span className="player-rating">{player.rating}</span>}
      </div>{state && <CapturedPieces material={materialFromMoves(START_BOARD, state.moves.map(move => move.uci), state.position.board)[color]} />}</div>
      {state?.clock?.timed && <GameClock color={side}
        milliseconds={color === "w" ? state.clock.white_ms : state.clock.black_ms}
        running={!ended && state.clock.running && state.position.turn === color} receivedAt={state.receivedAt} />}
    </div>;
  }
  const clockLabel = state?.clock?.timed ? `${state.clock.initial_ms / 60000}+${state.clock.increment_ms / 1000}` : null;
  const connected = connection === "Connected";
  return <section className="practice page-width watch-page game-room">
    <div className="practice-heading">
      <div className="game-title">
        <h1 tabIndex={-1}>{state ? `Watching ${state.white.username} vs ${state.black.username}` : "Watching a game"}</h1>
        {clockLabel && <span className="game-meta">{clockLabel}</span>}
      </div>
      <span role="status" className={`connection${connected ? "" : " connection-down"}`}>{connection}</span>
    </div>
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="board-toolbar"><div role="status">
      {!state ? <h2 className="turn-status">Loading game…</h2> : ended
        ? <h2 className="turn-status">{resultHeading(state.result, state.status === "aborted" ? "aborted" : state.termination)}</h2>
        : <h2 className="turn-status">{turn} to move</h2>}
    </div></div>
    <div className="practice-layout"><div className="board-column">
      {seat("b")}
      {state && <Chessboard readOnly describedBy="replay-help" busy={false} flipped={false} onMove={() => {}}
        lastMove={state.moves.at(-1)?.uci ?? null}
        // The board shows no move hints for spectators: no legal moves and a non-null ending.
        state={{ ...state.position, legal_moves: [], ending: state.position.ending ?? "spectating" }} />}
      {seat("w")}
      <p id="replay-help" className="board-hint keyboard-help">Read-only live view. Moves appear as they are played.</p>
    </div><aside className="board-sidebar">
      <MoveList moves={state?.moves} />
      <div className="game-footnotes"><p>The players’ chat is hidden.</p></div>
    </aside></div>
  </section>;
}
