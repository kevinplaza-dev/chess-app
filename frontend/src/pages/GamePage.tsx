import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { z } from "zod";
import { ApiError } from "../api/client";
import { outcomeFor, playOutcomeMusic, primeOutcomeAudio, useMusicPrefs } from "../audio/outcomeMusic";
import { openGameSocket } from "../api/gameSocket";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { Avatar } from "../components/Avatar";
import { Chessboard } from "../components/Chessboard";
import { formatClock, GameClock } from "../components/GameClock";
import { GameChat } from "../components/GameChat";
import { MoveList } from "../components/MoveList";
import { CapturedPieces } from "../components/Piece";
import { START_BOARD, materialFromMoves, playMoves } from "../chess/material";
import { SessionStatus } from "../components/SessionStatus";
import { SignInGate } from "../components/SignInGate";
import { difficulties, GameSetup } from "./GameSetup";
import {
  chatFrameSchema, errorFrameSchema, gameStateSchema, isNewer, resultHeading,
  type ChatMessage, type GameStateFrame,
} from "../types/api";

type GameState = GameStateFrame & { receivedAt: number };
const ACTIONS = ["move", "chat", "draw", "resign", "rematch"] as const;
type Action = typeof ACTIONS[number];
const isAction = (value: string | null | undefined): value is Action => ACTIONS.some(action => action === value);
// The New game link is left out: when no rematch control is left, focus goes to the result heading.
const FOCUSABLE = "button:not(:disabled), a[href]:not(.next-game)";

/**
 * What changes once the action behind an error succeeds, which clears that error.
 * Move and resign errors last until the game ends (or a retry or Dismiss); chat errors live in the chat.
 */
function progressMark(action: Action, state: GameStateFrame | null): string {
  if (!state) return "";
  if (action === "draw") return `${state.draw_offer}/${state.result}`;
  if (action === "rematch") return `${state.rematch?.offer_from}/${state.rematch?.game_id}`;
  return state.result;
}

const isOver = (state: GameStateFrame) =>
  state.result !== "*" || state.status === "aborted" || state.status === "finished";

/** True when nothing useful holds focus: the body, a removed node or a control that just became disabled. */
function focusLost(container: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (!active || active === document.body || !active.isConnected) return true;
  return container?.contains(active) === true && active instanceof HTMLButtonElement && active.disabled;
}

export function GamePage() {
  const { id } = useParams();
  const { user, status } = useAuth();
  // The server sends lowercase ids; an uppercase link would never match its state frames.
  if (id && id !== id.toLowerCase()) return <Navigate replace to={`/games/${id.toLowerCase()}`} />;
  if (status === "loading" || status === "error") return <SessionStatus />;
  if (!user) return id
    ? <SignInGate title="Game" lead="Sign in or create an account to join this game." from={`/games/${id}`} />
    : <SignInGate title="New game" lead="Sign in or create an account to play the computer or a friend." from="/games" />;
  if (!id) return <GameSetup key={user.id} />;
  if (!z.uuid().safeParse(id).success) return <GameNotFound />;
  // A rematch navigates to a new id; keying resets every piece of per-game state.
  return <GameRoom key={`${user.id}-${id}`} id={id} />;
}

function GameNotFound() {
  const heading = useRef<HTMLHeadingElement>(null);
  // It can replace a room whose focused heading is gone; never take focus from anything else.
  useEffect(() => { if (document.activeElement === document.body) heading.current?.focus(); }, []);
  return <section className="not-found page-width">
    <h1 tabIndex={-1} ref={heading}>Game not found</h1>
    <p>Only the two players can open this game. Check the link, or ask one of them for a watch link.</p>
    <div className="hero-actions"><Link className="button-primary" to="/games">New game</Link></div>
  </section>;
}

function ForfeitTimer({ name, milliseconds, receivedAt }: { name: string; milliseconds: number; receivedAt: number }) {
  const [now, setNow] = useState(performance.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  return <p className="forfeit-timer" role="timer" aria-live="off" aria-label="Forfeit countdown">
    {name} forfeits in {formatClock(milliseconds - Math.max(0, now - receivedAt))} unless they return
  </p>;
}

function SpectatorPanel({ gameId, watchable, disabledReason }: { gameId: string; watchable: boolean; disabledReason: string | null }) {
  const { session } = useAuth();
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!watchable) setKey(null); }, [watchable]);
  const link = key ? `${location.origin}/watch/${gameId}#k=${key}` : "";
  const blocked = busy || disabledReason !== null;
  const describedBy = disabledReason ? "spectator-reason" : undefined;

  async function change(method: "POST" | "DELETE") {
    if (blocked) return;
    setBusy(true); setError(null); setCopyStatus("");
    try {
      if (method === "POST") {
        const created = await session.authorized(`/games/${gameId}/watch-link`, z.object({ key: z.string().min(1) }), { method });
        setKey(created.key);
      } else {
        await session.authorized(`/games/${gameId}/watch-link`, z.undefined(), { method });
        setKey(null);
      }
    } catch (failure: unknown) {
      setError(errorMessage(failure));
    } finally { setBusy(false); }
  }
  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(link);
      setCopyStatus("Link copied");
    } catch {
      setCopyStatus("Couldn’t copy. Select the link and copy it.");
      input.current?.select();
    }
  }

  return <section className="spectator-panel" aria-labelledby="spectators-title">
    <h2 id="spectators-title">Spectators</h2>
    {key ? <div className="field-group">
      <label htmlFor="watch-link">Watch link</label>
      <div className="watch-link-row">
        <input ref={input} id="watch-link" className="field" readOnly value={link} onFocus={event => event.currentTarget.select()} />
        <button type="button" className="button-quiet" onClick={() => { void copy(); }}>Copy</button>
      </div>
      <p className="board-hint">Anyone signed in with this link can watch. They cannot see the chat. Your opponent can replace or turn off this link.</p>
    </div> : <p className="board-hint">{watchable
      ? "Watching is on. Create a new link to get one you can share; the old link stops working."
      : "Watching is off. Signed-in friends can follow with a private link."}</p>}
    <div className="board-actions">
      <button type="button" className="button-quiet" disabled={blocked} aria-describedby={describedBy}
        onClick={() => { void change("POST"); }}>{watchable || key ? "New link" : "Create watch link"}</button>
      {(watchable || key) && <button type="button" className="button-quiet" disabled={blocked} aria-describedby={describedBy}
        onClick={() => { void change("DELETE"); }}>Turn off watching</button>}
    </div>
    {disabledReason && <p id="spectator-reason" className="board-hint">{disabledReason}</p>}
    <p className="board-hint" role="status">{copyStatus}</p>
    {error && <p className="field-error" role="alert">{error}</p>}
  </section>;
}

function GameRoom({ id }: { id: string }) {
  const { user, session } = useAuth();
  const navigate = useNavigate();
  const [state, setState] = useState<GameState | null>(null);
  const [connection, setConnection] = useState("Connecting…");
  const [error, setError] = useState<string | null>(null);
  /** The player's own move, shown on the board until the server confirms or refuses it. */
  const [sentMove, setSentMove] = useState<{ uci: string; version: number } | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  // The last message the server has not confirmed; a resend of the same text reuses its request_id.
  const chatRequest = useRef<{ id: string; text: string } | null>(null);
  const [chatConfirmed, setChatConfirmed] = useState(0);
  // Kept through the state frame the server sends after every error; `attempt` remounts the alert so repeats are announced.
  const [actionError, setActionError] = useState<{ action: Action; message: string; attempt: number; mark: string } | null>(null);
  const errorAttempt = useRef(0);
  const [chatError, setChatError] = useState<string | null>(null);
  const [drawDeclinedAt, setDrawDeclinedAt] = useState<number | null>(null);
  const [rematchDeclined, setRematchDeclined] = useState(false);
  const [confirmResign, setConfirmResign] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  const latest = useRef<GameState | null>(null);
  const pending = useRef<string | null>(null);
  const pendingVersion = useRef(-1);
  const moveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const chatTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastAction = useRef<Action | null>(null);
  const sawOpenRematch = useRef(false);
  const cancelledRematch = useRef(false);
  const resignButton = useRef<HTMLButtonElement>(null);
  const keepPlaying = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const actionGroup = useRef<HTMLDivElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);
  // Set only by the player's own action button; incoming opponent events never move focus.
  const focusAfterAction = useRef(false);
  const endChatWait = () => { setChatBusy(false); clearTimeout(chatTimer.current); };

  useEffect(() => {
    if (!user) return;
    // Keeps the sent move on the board: only the next snapshot can tell whether the server saved it.
    const reset = () => {
      setActionBusy(false); pending.current = null; endChatWait();
    };
    const handleOffline = () => {
      setConnection("Reconnecting…"); reset();
      socket.current?.close();
    };
    window.addEventListener("offline", handleOffline);
    function receiveState(next: GameStateFrame) {
      const previous = latest.current;
      if (!isNewer(next, previous)) return;
      const color = next.color;
      if (previous) {
        const sameMoves = next.moves.length === previous.moves.length;
        // Our offer vanished without a move: the opponent declined it.
        if (previous.draw_offer === color && next.draw_offer == null && sameMoves && next.result === "*") {
          setDrawDeclinedAt(next.moves.length);
        }
        if (previous.rematch?.offer_from === color && next.rematch && next.rematch.offer_from == null &&
          !next.rematch.game_id && !cancelledRematch.current) setRematchDeclined(true);
      }
      if (next.rematch?.offer_from) setRematchDeclined(false);
      const value = { ...next, receivedAt: performance.now() };
      latest.current = value;
      setState(value);
      setActionError(current => current && progressMark(current.action, next) !== current.mark ? null : current);
    }
    function receiveChat(messages: ChatMessage[]) {
      setChat(previous => {
        const last = previous.at(-1)?.id ?? -1;
        const fresh = messages.filter(message => message.id > last).sort((a, b) => a.id - b.id);
        return fresh.length ? [...previous, ...fresh].slice(-200) : previous;
      });
      const request = chatRequest.current;
      // Only this tab's own request_id confirms its send (live or in reconnect history).
      if (request && messages.some(message => message.request_id === request.id)) {
        chatRequest.current = null; endChatWait(); setChatError(null); setChatConfirmed(count => count + 1);
      }
    }
    const stop = openGameSocket({
      path: `/games/${id}/ws`,
      auth: async () => ({ token: (await session.authorized(`/games/${id}/ticket`, z.object({ token: z.string() }))).token }),
      onSocket: ws => { socket.current = ws; },
      onFrame: data => {
        const chatFrame = chatFrameSchema.safeParse(data);
        if (chatFrame.success) { receiveChat(chatFrame.data.messages); return false; }
        const parsed = gameStateSchema.safeParse(data);
        if (parsed.success && parsed.data.id === id) {
          receiveState(parsed.data);
          setError(null);
          setConnection("Connected");
          setActionBusy(false);
          if (!pending.current || parsed.data.version > pendingVersion.current || isOver(parsed.data)) {
            setSentMove(null); pending.current = null; clearTimeout(moveTimer.current);
          }
          return true;
        }
        const failure = errorFrameSchema.parse(data);
        const action = failure.action ?? lastAction.current;
        if (action === "chat") {
          // An error for an older message than the one pending is stale.
          if (!failure.request_id || failure.request_id === chatRequest.current?.id) { setChatError(failure.message); endChatWait(); }
          return false;
        }
        setActionBusy(false);
        // A refused draw offer or resignation says nothing about a move still on its way.
        if (action === "move" || !isAction(action)) { setSentMove(null); pending.current = null; }
        // A move that lost the race with the end of the game: the result already says it all.
        if (action === "move" && latest.current && isOver(latest.current)) return false;
        if (!isAction(action)) { setError(failure.message); return false; }
        errorAttempt.current += 1;
        setActionError({ action, message: failure.message, attempt: errorAttempt.current, mark: progressMark(action, latest.current) });
        return false;
      },
      onError: setError,
      onRetry: () => { setConnection("Reconnecting…"); reset(); },
      onClose: code => {
        if (code === 1013) {
          setError("Too many game tabs are open, or the server is busy. Close another game tab; retrying…"); return false;
        }
        if (code !== 1008) return false;
        setConnection("Disconnected"); setError("Connection rejected. Reload to retry."); reset(); setSentMove(null); return true;
      },
      onConnectFailure: failure => {
        if (!(failure instanceof ApiError && [401, 403, 404].includes(failure.status))) return false;
        setConnection("Unavailable"); setSentMove(null); return true;
      },
    });
    return () => {
      stop(); window.removeEventListener("offline", handleOffline); pending.current = null;
      clearTimeout(moveTimer.current); clearTimeout(chatTimer.current); socket.current = null;
    };
  }, [id, user?.id, session]);

  // Outcome music: only for a game this page watched end (not an old result opened later),
  // decided from the server's result. It stops when the room unmounts: leaving, a rematch or another game.
  const [music] = useMusicPrefs();
  const musicVolume = useRef(music.volume);
  musicVolume.current = music.volume;
  const musicOn = music.enabled && music.volume > 0;
  const sawLiveGame = useRef(false);
  const live = state != null && state.result === "*" && state.status !== "aborted" && state.status !== "finished";
  const outcome = state ? outcomeFor(state) : null;
  useEffect(() => { if (live) sawLiveGame.current = true; }, [live]);
  useEffect(() => {
    if (!musicOn) return;
    // Browsers only allow sound after a click, tap or key press; unlock audio on those here.
    // Phones count a tap only when the finger lifts, hence pointerup and touchend.
    const gestures = ["pointerdown", "pointerup", "touchend", "keydown"];
    for (const name of gestures) document.addEventListener(name, primeOutcomeAudio);
    return () => { for (const name of gestures) document.removeEventListener(name, primeOutcomeAudio); };
  }, [musicOn]);
  useEffect(() => {
    if (!outcome || !musicOn || !sawLiveGame.current) return;
    // Plays at most once per game id, so repeated frames, reconnects and rerenders cannot restart it.
    return playOutcomeMusic(outcome, musicVolume.current, id);
  }, [outcome, musicOn, id]);

  const rematchGame = state?.rematch?.game_id ?? null;
  useEffect(() => {
    if (!state) return;
    if (!rematchGame) { sawOpenRematch.current = true; return; }
    // Follow a rematch created while this page was open; an old game opened later only links to it.
    if (sawOpenRematch.current) navigate(`/games/${rematchGame}`);
  }, [state, rematchGame, navigate]);

  useEffect(() => {
    if (confirmResign) keepPlaying.current?.focus();
    else if (returnFocus.current) { returnFocus.current = false; resignButton.current?.focus(); }
  }, [confirmResign]);

  useEffect(() => {
    if (!confirmResign) return;
    // Escape cancels the confirmation wherever focus is, not only inside the action group.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault(); cancelResign();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  useLayoutEffect(() => {
    // Resolve once the server answered (state or error frame): the pressed control may be gone or disabled.
    if (!focusAfterAction.current || actionBusy) return;
    focusAfterAction.current = false;
    const group = actionGroup.current;
    if (!focusLost(group)) return;
    (group?.querySelector<HTMLElement>(FOCUSABLE) ?? resultHeadingRef.current)?.focus();
  });

  const connected = connection === "Connected";
  function send(action: Action, frame: object): boolean {
    if (!connected || socket.current?.readyState !== WebSocket.OPEN) return false;
    lastAction.current = action;
    socket.current.send(JSON.stringify(frame));
    return true;
  }
  function act(action: Exclude<Action, "move" | "chat">, frame: object) {
    setError(null); setActionError(null);
    focusAfterAction.current = true;
    if (send(action, frame)) setActionBusy(true);
  }
  function dismissActionError() {
    setActionError(null);
    (actionGroup.current?.querySelector<HTMLElement>(FOCUSABLE) ?? resultHeadingRef.current)?.focus();
  }
  function cancelResign() {
    const active = document.activeElement;
    // Only bring focus back to Resign when it was in the action row (or lost); never pull it out of the chat.
    returnFocus.current = !active || active === document.body || actionGroup.current?.contains(active) === true;
    setConfirmResign(false);
  }

  const turn = state?.position.turn === "w" ? "White" : "Black";
  const gameOver = state != null && isOver(state);
  const level = state?.ai_level;
  const multiplayer = state != null && level == null;
  const opponentTurn = state != null && state.position.turn !== state.color;
  const thinking = level != null && opponentTurn && !gameOver && connected;
  const locked = sentMove !== null || !connected || opponentTurn || gameOver;
  // Only ever drawn over the position it was played in, so it cannot be applied twice.
  const sentBoard = state && sentMove?.version === state.version
    ? playMoves(state.position.board, [sentMove.uci])?.board : undefined;
  const rating = state?.rating_change;
  const delta = rating ? rating.after - rating.before : 0;
  const findAgain = gameOver && state?.rated;
  const opponentColor = state?.color === "w" ? "b" : "w";
  const taken = state ? materialFromMoves(START_BOARD, state.moves.map(move => move.uci), state.position.board) : null;
  const opponentName = state?.opponent ?? "Your opponent";
  const presence = state?.presence;
  const gone = presence ? presence.white === presence.black ? null : presence.white ? "b" : "w" : null;
  const heading = !state ? "Loading game…"
    : state.status === "aborted" || state.termination === "aborted" ? resultHeading(state.result, "aborted")
      : !gameOver ? `${turn} to move`
        : resultHeading(state.result, state.termination ?? state.position.ending, gone);
  const disabledReason = !state || connected ? null
    : connection === "Reconnecting…" ? "Reconnecting… Actions return once the connection is back."
      : `${connection}. Actions are unavailable.`;
  const actionsDisabled = disabledReason !== null || actionBusy;
  const plies = state?.moves.length ?? 0;
  const drawOffer = state?.draw_offer ?? null;
  const drawCooldown = drawDeclinedAt !== null && plies < drawDeclinedAt + 2;
  const drawDeclinedVisible = drawDeclinedAt !== null && plies === drawDeclinedAt && drawOffer == null;
  const rematch = state?.rematch ?? null;
  const forfeit = state?.forfeit ?? null;
  const clockLabel = state?.clock?.timed ? `${state.clock.initial_ms / 60000}+${state.clock.increment_ms / 1000}` : null;
  const rematchHint = gameOver && rematch && !rematch.game_id
    ? `Rematches are unrated. You swap colours and keep the ${clockLabel ? `${clockLabel} clock` : "same time control"}.` : null;
  const opponentPresent = presence ? presence[opponentColor === "w" ? "white" : "black"] : null;

  // Layout names the page; during a game the tab says whose move it is.
  const tabTitle = !state ? null : gameOver ? heading
    : !opponentTurn && !sentMove ? "Your move" : level != null ? "Computer’s move" : `Waiting for ${state.opponent ?? "your opponent"}`;
  useEffect(() => { if (tabTitle) document.title = `${tabTitle} · Chess Room`; }, [tabTitle]);

  if (!state && connection === "Unavailable") return <GameNotFound />;

  function clock(color: "w" | "b") {
    if (!state?.clock?.timed) return null;
    return <GameClock color={color === "w" ? "White" : "Black"}
      milliseconds={color === "w" ? state.clock.white_ms : state.clock.black_ms}
      running={state.clock.running && state.position.turn === color}
      receivedAt={state.receivedAt} />;
  }
  const drawHint = !multiplayer || gameOver || confirmResign || drawOffer !== null ? null
    : plies < 2 ? "You can offer a draw after both sides move."
      : drawCooldown ? "You can offer a draw again after both sides move." : null;
  const offerDrawDescription = [drawHint && "draw-hint", drawOffer === state?.color && "game-banner"]
    .filter(Boolean).join(" ") || undefined;
  const actionRow = state ? <div className="game-actions"
    ref={actionGroup} role="group" aria-label="Game actions"
    aria-describedby={disabledReason ? "actions-reason" : undefined}>
    {!gameOver && (confirmResign ? <>
      <button key="confirm-resign" type="button" className="button-primary danger" disabled={actionsDisabled}
        onClick={() => { setConfirmResign(false); act("resign", { type: "resign" }); }}>Confirm resignation</button>
      <button key="keep-playing" ref={keepPlaying} type="button" className="button-quiet" onClick={cancelResign}>Keep playing</button>
    </> : <>
      {multiplayer && (drawOffer === opponentColor ? <>
        <button key="accept-draw" type="button" className="button-primary" disabled={actionsDisabled}
          onClick={() => act("draw", { type: "draw", action: "accept" })}>Accept draw</button>
        <button key="decline-draw" type="button" className="button-quiet" disabled={actionsDisabled}
          onClick={() => act("draw", { type: "draw", action: "decline" })}>Decline draw</button>
      </> : <button key="offer-draw" type="button" className="button-quiet" disabled={actionsDisabled || plies < 2 || drawOffer !== null || drawCooldown}
        aria-describedby={offerDrawDescription} onClick={() => act("draw", { type: "draw", action: "offer" })}>Offer draw</button>)}
      <button key="resign" ref={resignButton} type="button" className="button-quiet" disabled={actionsDisabled}
        onClick={() => setConfirmResign(true)}>Resign</button>
    </>)}
    {gameOver && rematch && (rematch.game_id
      ? <Link className="button-primary" to={`/games/${rematch.game_id}`}>Go to rematch</Link>
      : rematch.offer_from === opponentColor ? <>
        <button type="button" className="button-primary" disabled={actionsDisabled} aria-describedby="rematch-hint"
          onClick={() => act("rematch", { type: "rematch", action: "accept" })}>Accept rematch</button>
        <button type="button" className="button-quiet" disabled={actionsDisabled}
          onClick={() => act("rematch", { type: "rematch", action: "decline" })}>Decline rematch</button>
      </> : rematch.offer_from === state.color
        ? <button type="button" className="button-quiet" disabled={actionsDisabled}
          onClick={() => { cancelledRematch.current = true; act("rematch", { type: "rematch", action: "cancel" }); }}>Cancel rematch</button>
        : <button type="button" className="button-primary" disabled={actionsDisabled} aria-describedby="rematch-hint"
          onClick={() => { cancelledRematch.current = false; setRematchDeclined(false); act("rematch", { type: "rematch", action: "offer" }); }}>Offer rematch</button>)}
    {gameOver && (findAgain ? <Link className={`next-game ${rematch ? "button-quiet" : "button-primary"}`} to="/play">Find another game</Link>
      : <Link className={`next-game ${rematch ? "button-quiet" : "button-primary"}`} to="/games">New game</Link>)}
    {rematchHint && <p id="rematch-hint" className="board-hint actions-reason">{rematchHint}</p>}
    {drawHint && <p id="draw-hint" className="board-hint actions-reason">{drawHint}</p>}
    {disabledReason && <p id="actions-reason" className="board-hint actions-reason">{disabledReason}</p>}
  </div> : null;
  const actionAlert = actionError && <div className="action-error">
    <p key={actionError.attempt} className="field-error" role="alert">{actionError.message}</p>
    <button type="button" className="button-quiet" onClick={dismissActionError}>Dismiss</button>
  </div>;
  const drawBanner = gameOver || !multiplayer ? "" : drawOffer === opponentColor ? `${opponentName} offers a draw`
    : drawOffer === state?.color ? "Draw offer sent" : drawDeclinedVisible ? "Draw declined" : "";
  const rematchBanner = !gameOver || !rematch || rematch.game_id ? ""
    : rematch.offer_from === opponentColor ? `${opponentName} offers a rematch`
      : rematch.offer_from === state?.color ? "Rematch offer sent" : rematchDeclined ? "Rematch declined" : "";

  const title = !state ? "Game" : `You vs ${level != null ? "Computer" : state.opponent ?? "your opponent"}`;
  const footnotes = state && !gameOver ? [
    multiplayer && !state.rated && "Send this page’s link to your opponent. Only the two of you can open it.",
    state.clock?.timed && "Your clock keeps running while you’re disconnected.",
    multiplayer && state.rated && "Rated game: if you leave for 60 seconds while your opponent stays, you lose.",
  ].filter((note): note is string => Boolean(note)) : [];
  // Untimed games show which side is to move in the same box a clock would use.
  const turnCue = (color: "w" | "b") => state && !state.clock?.timed && !gameOver && state.position.turn === color
    ? <span className="turn-cue" aria-hidden="true">To move</span> : null;

  const opponentStrip = <div key="opponent" className="player-strip">
    <Avatar username={state?.opponent ?? "Opponent"} avatarKey={state?.opponent_avatar_key} size="sm" decorative />
    <div className="player-info"><div className="game-player"><span>{gameOver && level == null && state?.opponent
      ? <Link className="player-link" to={`/players/${state.opponent}`}>{state.opponent}</Link>
      : state?.opponent ?? "Opponent"}</span>
      {level != null && <span className="computer-level">{difficulties[level]}</span>}
      {state?.opponent_rating != null && <span className="player-rating">{state.opponent_rating}</span>}
    </div>{taken && <CapturedPieces material={taken[opponentColor]} />}</div>
    {clock(opponentColor)}{turnCue(opponentColor)}
  </div>;
  const playerStrip = <div key="player" className="player-strip">
    <Avatar username={user?.username ?? "You"} avatarKey={state?.player_avatar_key !== undefined ? state.player_avatar_key : user?.avatar_key} size="sm" decorative />
    <div className="player-info"><div className="game-player"><span>You · {state?.color === "b" ? "Black" : "White"}</span>
      {state?.player_rating != null && <span className="player-rating">{state.player_rating}</span>}
    </div>{taken && state && <CapturedPieces material={taken[state.color]} />}</div>
    {clock(state?.color ?? "w")}{turnCue(state?.color ?? "w")}
  </div>;

  return <section className="practice page-width game-room">
    <div className="practice-heading">
      <div className="game-title"><h1 tabIndex={-1}>{title}</h1>
        <span className="game-meta">{!state ? "Loading…" : <>{state.rated ? "Rated" : "Unrated"} · {clockLabel ?? "No clock"}</>}</span>
      </div>
      <span role="status" className={`connection${connected ? "" : " connection-down"}`}>{connection}</span>
    </div>
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="board-toolbar"><div role="status"><h2 ref={resultHeadingRef} className="turn-status" tabIndex={gameOver ? -1 : undefined}>{heading}</h2></div>
      {/* Until both sides have moved, the side to move has a short deadline or the game is aborted. */}
      {state?.clock?.first_move_ms != null && <p className="first-move">First move in <GameClock label="First move deadline" color={turn} milliseconds={state.clock.first_move_ms} running receivedAt={state.receivedAt} /></p>}
    </div>
    <div className={level != null ? "practice-layout computer-game" : "practice-layout"}><div className="board-column">
      {flipped ? playerStrip : opponentStrip}
      {state && <Chessboard state={sentBoard ? { ...state.position, board: sentBoard, legal_moves: [], check: false } : state.position}
        flipped={(state.color === "b") !== flipped} describedBy="board-help"
        busy={locked} busyMessage={thinking ? "Computer is thinking…" : ""}
        lastMove={sentBoard && sentMove ? sentMove.uci : state.moves.at(-1)?.uci ?? null} onMove={uci => {
          if (locked || pending.current || socket.current?.readyState !== WebSocket.OPEN) return;
          const requestId = crypto.randomUUID(); pending.current = requestId; pendingVersion.current = state.version;
          setSentMove({ uci, version: state.version }); setError(null); setActionError(null);
          send("move", { type: "move", version: state.version, request_id: requestId, uci });
          // A missing acknowledgement triggers a fresh snapshot; never blindly replay a move.
          moveTimer.current = setTimeout(() => { if (pending.current === requestId) socket.current?.close(); }, 10000);
        }} />}
      {flipped ? opponentStrip : playerStrip}
      {state && <button type="button" className="flip-board text-link" onClick={() => setFlipped(!flipped)}>Flip board</button>}
      <p id="board-help" className="board-hint keyboard-help">Use the arrow keys to move between squares and Enter to select. Escape clears your selection.</p>
    </div><aside className="board-sidebar">
      {/* The result or the live actions lead the sidebar: above the fold on desktop, straight after the board on phones. */}
      {state && <div className="game-controls">
      {/* After the game: one block with the rating change, then what to do next. The heading above states the result. */}
      {gameOver ? <div className="game-over">
        {rating && <p className="rating-result">Your rating: {rating.before} → {rating.after} ({delta > 0 ? "+" : delta < 0 ? "−" : ""}{Math.abs(delta)})</p>}
        {actionRow}{actionAlert}
        <Link className="text-link game-over-replay" to={`/history/online/${id}`}>Replay this game and download PGN</Link>
      </div> : <>{actionRow}{actionAlert}</>}
      {multiplayer && <div className="game-banners">
        <p id="game-banner" className="game-banner" role="status">{drawBanner || rematchBanner}</p>
        <p className="presence-line" role="status">{opponentPresent == null ? "" : `${opponentName} is ${opponentPresent ? "online" : "offline"}`}</p>
        {!gameOver && forfeit?.color === opponentColor && <ForfeitTimer name={opponentName} milliseconds={forfeit.ms} receivedAt={state.receivedAt} />}
      </div>}
      </div>}
      <MoveList moves={state?.moves} />
      {multiplayer && <GameChat messages={chat} color={state.color} opponent={opponentName} confirmed={chatConfirmed}
        sending={chatBusy} error={chatError} disabledReason={disabledReason} onSend={text => {
          setChatError(null);
          const request = chatRequest.current?.text === text ? chatRequest.current : { id: crypto.randomUUID(), text };
          // The new request replaces an older pending one even if it fails, so a late ack of the older one leaves this draft and its error alone.
          chatRequest.current = request;
          if (!send("chat", { type: "chat", request_id: request.id, text })) {
            setChatError("Not connected. Your message was not sent."); return false;
          }
          setChatBusy(true);
          clearTimeout(chatTimer.current);
          chatTimer.current = setTimeout(() => {
            endChatWait(); setChatError("The server did not confirm your message. Try again.");
          }, 10000);
          return true;
        }} />}
      {multiplayer && <SpectatorPanel gameId={id} watchable={state.watchable ?? false} disabledReason={disabledReason} />}
      {footnotes.length > 0 && <div className="game-footnotes">{footnotes.map(note => <p key={note}>{note}</p>)}</div>}
    </aside></div>
  </section>;
}
