import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { z } from "zod";
import { ApiError } from "../api/client";
import { outcomeFor, playOutcomeMusic, primeOutcomeAudio, useMusicPrefs } from "../audio/outcomeMusic";
import { openGameSocket } from "../api/gameSocket";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { isReturnPath } from "../components/AuthForm";
import { Avatar } from "../components/Avatar";
import { Chessboard } from "../components/Chessboard";
import { formatClock, GameClock } from "../components/GameClock";
import { GameChat } from "../components/GameChat";
import { SessionStatus } from "../components/SessionStatus";
import { timeControls } from "./MatchmakingPage";
import {
  chatFrameSchema, errorFrameSchema, gameStateSchema, isNewer, levelSchema, resultHeading,
  type ChatMessage, type GameStateFrame,
} from "../types/api";

export { gameStateSchema };
const difficulties = { 1: "Easy", 2: "Medium", 3: "Hard" };
const colorSchema = z.enum(["w", "b"]);
type GameState = GameStateFrame & { receivedAt: number };
const ACTIONS = ["move", "chat", "draw", "resign", "rematch"] as const;
type Action = typeof ACTIONS[number];
const isAction = (value: string | null | undefined): value is Action => ACTIONS.some(action => action === value);
const FOCUSABLE = "button:not(:disabled), a[href]";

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

/** True when nothing useful holds focus: the body, a removed node or a control that just became disabled. */
function focusLost(container: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (!active || active === document.body || !active.isConnected) return true;
  return container?.contains(active) === true && active instanceof HTMLButtonElement && active.disabled;
}

function GameSetup() {
  const { session } = useAuth();
  const [opponent, setOpponent] = useState("");
  const [timeControl, setTimeControl] = useState("10+0");
  const [level, setLevel] = useState<z.infer<typeof levelSchema>>(2);
  const [color, setColor] = useState<z.infer<typeof colorSchema>>("w");
  const [creating, setCreating] = useState<"computer" | "private" | null>(null);
  const [gameId, setGameId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const busy = creating !== null;

  useEffect(() => { if (error) alert.current?.focus(); }, [error]);

  async function create(event: React.FormEvent, mode: "computer" | "private") {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setCreating(mode);
    const computer = mode === "computer";
    const body = computer ? { level, color } : {
      opponent: opponent.trim().toLowerCase(), time_control: timeControl,
    };
    try {
      const game = await session.authorized(computer ? "/games/computer" : "/games", z.object({ id: z.uuid() }), {
        method: "POST", body: JSON.stringify(body),
      });
      setGameId(game.id);
    } catch (failure: unknown) {
      setError(errorMessage(failure));
      setCreating(null);
    }
  }

  if (gameId) return <Navigate to={`/games/${gameId}`} />;
  return <section className="practice page-width">
    <div className="practice-heading"><h1 tabIndex={-1}>Create a room</h1><span>Unrated</span></div>
    {error && <p ref={alert} className="error-banner" role="alert" tabIndex={-1}>{error}</p>}
    <div className="room-options">
      <form className="room-form" aria-labelledby="computer-title" aria-busy={creating === "computer"}
        onSubmit={event => { void create(event, "computer"); }}>
        <h2 id="computer-title">Computer</h2>
        <div className="field-group">
          <label htmlFor="difficulty">Difficulty</label>
          <select className="field" id="difficulty" value={level} disabled={busy}
            onChange={event => setLevel(levelSchema.parse(Number(event.target.value)))}>
            {Object.entries(difficulties).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="field-group">
          <label htmlFor="color">Play as</label>
          <select className="field" id="color" value={color} disabled={busy} onChange={event => setColor(colorSchema.parse(event.target.value))}>
            <option value="w">White</option>
            <option value="b">Black</option>
          </select>
        </div>
        <button className="button-primary" disabled={busy}>{creating === "computer" ? "Starting game…" : "Play computer"}</button>
        <p className="field-hint">No clock. {color === "w" ? "You move first." : "The computer moves first."}</p>
      </form>
      <form className="room-form" aria-labelledby="private-title" aria-busy={creating === "private"}
        onSubmit={event => { void create(event, "private"); }}>
        <h2 id="private-title">Private room</h2>
        <div className="field-group">
          <label htmlFor="opponent">Opponent’s username</label>
          <input className="field" id="opponent" value={opponent} disabled={busy} onChange={event => setOpponent(event.target.value)}
            pattern="[a-zA-Z0-9_]{3,24}" required maxLength={24} />
        </div>
        <div className="field-group">
          <label htmlFor="time-control">Time control</label>
          <select className="field" id="time-control" value={timeControl} disabled={busy} onChange={event => setTimeControl(event.target.value)}>
            {Object.entries(timeControls).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <button className="button-primary" disabled={busy}>{creating === "private" ? "Creating game…" : "Create game"}</button>
        <p className="field-hint">You play White. Share the room link with your opponent. Each player has 30 seconds for their first move or the game is aborted. Clocks start after both players move.</p>
      </form>
    </div>
  </section>;
}

export function GamePage() {
  const { id } = useParams();
  const { user, status } = useAuth();
  // The server sends lowercase ids; an uppercase link would never match its state frames.
  if (id && id !== id.toLowerCase()) return <Navigate replace to={`/games/${id.toLowerCase()}`} />;
  if (status === "loading" || status === "error") return <SessionStatus />;
  if (!user) return <section className="practice page-width"><h1>Online rooms</h1><Link to="/login"
    state={isReturnPath(`/games/${id}`) ? { from: `/games/${id}` } : undefined}>Sign in to play</Link></section>;
  if (!id) return <GameSetup key={user.id} />;
  // A rematch navigates to a new id; keying resets every piece of per-game state.
  return <GameRoom key={`${user.id}-${id}`} id={id} />;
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
      setCopyStatus("Copy blocked — select the link");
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
      <p className="board-hint">Anyone signed in with this link can watch. They cannot see the chat.</p>
    </div> : <p className="board-hint">{watchable
      ? "Watching is on. Create a new link to get one you can share; the old link stops working."
      : "Watching is off. Create a link to let signed-in friends follow the game."}</p>}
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
  const [busy, setBusy] = useState(false);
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
    if (!z.uuid().safeParse(id).success) { setError("Invalid game link"); return; }
    const reset = () => {
      setBusy(false); setActionBusy(false); pending.current = null; endChatWait();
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
          if (!pending.current || parsed.data.version > pendingVersion.current) {
            setBusy(false); pending.current = null; clearTimeout(moveTimer.current);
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
        setBusy(false); setActionBusy(false); pending.current = null;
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
        setConnection("Disconnected"); setError("Connection rejected. Reload to retry."); reset(); return true;
      },
      onConnectFailure: failure => {
        if (!(failure instanceof ApiError && [401, 403, 404].includes(failure.status))) return false;
        setConnection("Unavailable"); return true;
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
  const gameOver = state != null && (state.result !== "*" || state.status === "aborted" || state.status === "finished");
  const level = state?.ai_level;
  const multiplayer = state != null && level == null;
  const opponentTurn = state != null && state.position.turn !== state.color;
  const thinking = level != null && opponentTurn && !gameOver && connected;
  const locked = busy || !connected || opponentTurn || gameOver;
  const rating = state?.rating_change;
  const delta = rating ? rating.after - rating.before : 0;
  const findAgain = gameOver && state?.rated;
  const opponentColor = state?.color === "w" ? "b" : "w";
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
  const actionRow = state && (!gameOver || (multiplayer && rematch)) ? <div className="game-actions"
    ref={actionGroup} role="group" aria-label="Game actions"
    aria-describedby={disabledReason ? "actions-reason" : undefined}>
    {!gameOver && (confirmResign ? <>
      <button key="confirm-resign" type="button" className="button-primary" disabled={actionsDisabled}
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
        : <button type="button" className="button-quiet" disabled={actionsDisabled} aria-describedby="rematch-hint"
          onClick={() => { cancelledRematch.current = false; setRematchDeclined(false); act("rematch", { type: "rematch", action: "offer" }); }}>Offer rematch</button>)}
    {rematchHint && <p id="rematch-hint" className="board-hint actions-reason">{rematchHint}</p>}
    {drawHint && <p id="draw-hint" className="board-hint actions-reason">{drawHint}</p>}
    {disabledReason && <p id="actions-reason" className="board-hint actions-reason">{disabledReason}</p>}
  </div> : null;
  const drawBanner = gameOver || !multiplayer ? "" : drawOffer === opponentColor ? `${opponentName} offers a draw`
    : drawOffer === state?.color ? "Draw offer sent" : drawDeclinedVisible ? "Draw declined" : "";
  const rematchBanner = !gameOver || !rematch || rematch.game_id ? ""
    : rematch.offer_from === opponentColor ? `${opponentName} offers a rematch`
      : rematch.offer_from === state?.color ? "Rematch offer sent" : rematchDeclined ? "Rematch declined" : "";

  return <section className="practice page-width">
    <div className="practice-heading"><h1 tabIndex={-1}>Your game</h1>
      <span>{!state ? "Loading…" : <>{state.rated ? "Rated" : "Unrated"} · {clockLabel ?? "No clock"}</>}</span>
    </div>
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="board-toolbar"><div role="status"><h2 ref={resultHeadingRef} className="turn-status" tabIndex={gameOver ? -1 : undefined}>{heading}</h2></div><span role="status">{connection}</span></div>
    {(rating || findAgain) && <div className="game-result-actions">
      {rating && <p className="rating-result">Your rating: {rating.before} → {rating.after} ({delta > 0 ? "+" : ""}{delta})</p>}
      {findAgain && <Link className={rematch ? "button-quiet" : "button-primary"} to="/play">Find another game</Link>}
    </div>}
    {gameOver && <p className="game-replay-action"><Link to={`/history/online/${id}`}>Replay this game and download PGN</Link></p>}
    {state?.clock?.first_move_ms != null && <p className="board-hint">{turn}: make your first move before the game aborts. <GameClock label="First move deadline" color={turn === "White" ? "White" : "Black"} milliseconds={state.clock.first_move_ms} running receivedAt={state.receivedAt} /></p>}
    <div className={level != null ? "practice-layout computer-game" : "practice-layout"}><div className="board-column">
      <div className="player-strip">
        <Avatar username={state?.opponent ?? "Opponent"} avatarKey={state?.opponent_avatar_key} size="sm" decorative />
        <div className="game-player"><span>{gameOver && level == null && state?.opponent
          ? <Link className="player-link" to={`/players/${state.opponent}`}>{state.opponent}</Link>
          : state?.opponent ?? "Opponent"}</span>
          {level != null && <span className="computer-level">{difficulties[level]}</span>}
          {state?.opponent_rating != null && <span className="player-rating">{state.opponent_rating}</span>}
        </div>
        {clock(state?.color === "b" ? "w" : "b")}
      </div>
      {state && <Chessboard state={state.position} flipped={state.color === "b"} describedBy="board-help"
        busy={locked} busyMessage={thinking ? "Computer is thinking…" : ""}
        lastMove={state.moves.at(-1)?.uci ?? null} onMove={uci => {
          if (locked || pending.current || socket.current?.readyState !== WebSocket.OPEN) return;
          const requestId = crypto.randomUUID(); pending.current = requestId; pendingVersion.current = state.version;
          setBusy(true); setError(null); setActionError(null);
          send("move", { type: "move", version: state.version, request_id: requestId, uci });
          // A missing acknowledgement triggers a fresh snapshot; never blindly replay a move.
          moveTimer.current = setTimeout(() => { if (pending.current === requestId) socket.current?.close(); }, 10000);
        }} />}
      <div className="player-strip">
        <Avatar username={user?.username ?? "You"} avatarKey={state?.player_avatar_key !== undefined ? state.player_avatar_key : user?.avatar_key} size="sm" decorative />
        <div className="game-player"><span>You · {state?.color === "b" ? "Black" : "White"}</span>
          {state?.player_rating != null && <span className="player-rating">{state.player_rating}</span>}
        </div>
        {clock(state?.color ?? "w")}
      </div>
    </div><aside className="board-sidebar">
      {/* Actions and banners lead the sidebar: above the fold on desktop, straight after the board on phones. */}
      {state && <div className="game-controls">
      {actionRow}
      {actionError && <div className="action-error">
        <p key={actionError.attempt} className="field-error" role="alert">{actionError.message}</p>
        <button type="button" className="button-quiet" onClick={dismissActionError}>Dismiss</button>
      </div>}
      {multiplayer && <div className="game-banners">
        <p id="game-banner" className="game-banner" role="status">{drawBanner || rematchBanner}</p>
        <p className="presence-line" role="status">{opponentPresent == null ? "" : `${opponentName} is ${opponentPresent ? "online" : "offline"}`}</p>
        {!gameOver && forfeit?.color === opponentColor && <ForfeitTimer name={opponentName} milliseconds={forfeit.ms} receivedAt={state.receivedAt} />}
      </div>}
      {(state?.clock?.timed || (multiplayer && !gameOver && state.rated)) && <div className="game-notes">
        {state?.clock?.timed && <p className="board-hint">Clocks keep running while disconnected. Only the server confirms a timeout.</p>}
        {multiplayer && !gameOver && state.rated && <p className="board-hint">Rated game: if you leave for 60 seconds while your opponent stays, you lose.</p>}
      </div>}
      </div>}
      {state && <p>{level != null ? "Only you can open this game." : state.rated
        ? "Only the matched players can open this game."
        : "Share this page’s URL with your opponent. Only the two players can open this room."} Reloading restores confirmed moves.</p>}
      <p id="board-help">Use the arrow keys to move between squares and Enter to select. Escape clears your selection.</p>
      <h2>Moves</h2>{state?.moves.length === 0 && <p>No moves yet. White starts.</p>}<ol className="game-moves" aria-label="Move history">{state?.moves.map((move, index) => <li key={move.request_id}>{index % 2 === 0 ? "White" : "Black"}: {move.san}</li>)}</ol>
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
    </aside></div>
  </section>;
}
