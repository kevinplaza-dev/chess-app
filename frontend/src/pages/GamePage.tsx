import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { z } from "zod";
import { boardSchema } from "../api/board";
import { ApiError } from "../api/client";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { Chessboard } from "../components/Chessboard";
import { GameClock } from "../components/GameClock";
import "../board.css";

const levelSchema = z.literal([1, 2, 3]);
const difficulties = { 1: "Easy", 2: "Medium", 3: "Hard" };
const colorSchema = z.enum(["w", "b"]);

export const gameStateSchema = z.object({
  type: z.literal("state"), id: z.uuid(), version: z.number().int().nonnegative(),
  color: colorSchema, result: z.enum(["*", "1-0", "0-1", "1/2-1/2"]),
  ai_level: levelSchema.nullish(),
  status: z.enum(["active", "finished", "aborted"]).optional(),
  opponent: z.string().nullable().optional(),
  player_rating: z.number().int().nonnegative().nullable().optional(),
  opponent_rating: z.number().int().nonnegative().nullable().optional(),
  rated: z.boolean().optional(),
  rating_change: z.object({
    before: z.number().int().nonnegative(), after: z.number().int().nonnegative(),
  }).nullable().optional(),
  position: boardSchema,
  clock: z.object({ white_ms: z.number().nonnegative(), black_ms: z.number().nonnegative(),
    running: z.boolean(), timed: z.boolean(), first_move_ms: z.number().nonnegative().nullable().optional(), initial_ms: z.number().positive(),
    increment_ms: z.number().nonnegative() }).optional(),
  moves: z.array(z.object({ uci: z.string(), san: z.string(), request_id: z.uuid() })).max(20000),
});
type GameState = z.infer<typeof gameStateSchema> & { receivedAt: number };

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
          <select id="difficulty" value={level} disabled={busy}
            onChange={event => setLevel(levelSchema.parse(Number(event.target.value)))}>
            {Object.entries(difficulties).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="field-group">
          <label htmlFor="color">Play as</label>
          <select id="color" value={color} disabled={busy} onChange={event => setColor(colorSchema.parse(event.target.value))}>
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
          <select id="time-control" value={timeControl} disabled={busy} onChange={event => setTimeControl(event.target.value)}>
            <option value="1+0">Bullet · 1 minute</option>
            <option value="3+2">Blitz · 3 minutes + 2 seconds per move</option>
            <option value="5+0">Blitz · 5 minutes</option>
            <option value="10+0">Rapid · 10 minutes</option>
            <option value="15+10">Rapid · 15 minutes + 10 seconds per move</option>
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
  const { user, status, session } = useAuth();
  const [state, setState] = useState<GameState | null>(null);
  const [connection, setConnection] = useState("Connecting…");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  const pending = useRef<string | null>(null);
  const pendingVersion = useRef(-1);
  const moveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setState(null); setError(null); setBusy(false); setConnection("Connecting…"); pending.current = null;
    if (!id || !user) return;
    if (!z.uuid().safeParse(id).success) { setError("Invalid game link"); return; }
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const handleOffline = () => {
      if (stopped) return;
      setConnection("Reconnecting…"); setBusy(false); pending.current = null;
      socket.current?.close();
    };
    window.addEventListener("offline", handleOffline);
    const schedule = () => {
      if (stopped) return;
      setConnection("Reconnecting…"); setBusy(false); pending.current = null;
      retry = setTimeout(() => { void connect(); }, Math.min(1000 * 2 ** attempts++, 15000) + Math.random() * 500);
    };
    async function connect() {
      try {
        const ticket = await session.authorized(`/games/${id}/ticket`, z.object({ token: z.string() }));
        if (stopped) return;
        const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/v1/games/${id}/ws`);
        socket.current = ws;
        watchdog = setTimeout(() => ws.close(), 10000);
        ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token: ticket.token }));
        ws.onmessage = event => {
          if (stopped || socket.current !== ws) return;
          try {
            const data: unknown = JSON.parse(String(event.data));
            clearTimeout(watchdog);
            watchdog = setTimeout(() => ws.close(), 45000);
            if (z.object({ type: z.literal("heartbeat") }).safeParse(data).success) return;
            const parsed = gameStateSchema.safeParse(data);
            if (parsed.success && parsed.data.id === id) {
              attempts = 0;
              setState(previous => !previous || parsed.data.version >= previous.version ? { ...parsed.data, receivedAt: performance.now() } : previous);
              setError(null);
              setConnection("Connected");
              if (!pending.current || parsed.data.version > pendingVersion.current) {
                setBusy(false); pending.current = null; clearTimeout(moveTimer.current);
              }
            } else {
              const failure = z.object({ type: z.literal("error"), message: z.string() }).parse(data);
              setError(failure.message); setBusy(false); pending.current = null;
            }
          } catch { setError("Invalid server message"); ws.close(); }
        };
        ws.onclose = event => {
          clearTimeout(watchdog);
          if (stopped) return;
          if (event.code === 1008) { setConnection("Disconnected"); setError("Connection rejected. Reload to retry."); setBusy(false); return; }
          schedule();
        };
        ws.onerror = () => ws.close();
      } catch (failure: unknown) {
        if (stopped) return;
        setError(errorMessage(failure));
        if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
          setConnection("Unavailable"); return;
        }
        schedule();
      }
    }
    void connect();
    return () => { stopped = true; window.removeEventListener("offline", handleOffline); pending.current = null; clearTimeout(moveTimer.current); clearTimeout(retry); clearTimeout(watchdog); socket.current?.close(); socket.current = null; };
  }, [id, user?.id, session]);

  if (status === "loading") return <p className="page-width" role="status">Restoring session…</p>;
  if (!user) return <section className="practice page-width"><h1>Online rooms</h1><Link to="/login">Sign in to play</Link></section>;
  if (!id) return <GameSetup key={user.id} />;
  const turn = state?.position.turn === "w" ? "White" : "Black";
  const result = state?.result === "1-0" ? "White wins" : state?.result === "0-1" ? "Black wins" : "Draw";
  const gameOver = state != null && (state.result !== "*" || state.status === "aborted" || state.status === "finished");
  const level = state?.ai_level;
  const opponentTurn = state != null && state.position.turn !== state.color;
  const thinking = level != null && opponentTurn && !gameOver && connection === "Connected";
  const locked = busy || connection !== "Connected" || opponentTurn || gameOver;
  const rating = state?.rating_change;
  const delta = rating ? rating.after - rating.before : 0;
  const findAgain = gameOver && state?.rated;
  function clock(color: "w" | "b") {
    if (!state?.clock?.timed) return null;
    return <GameClock color={color === "w" ? "White" : "Black"}
      milliseconds={color === "w" ? state.clock.white_ms : state.clock.black_ms}
      running={state.clock.running && state.position.turn === color}
      receivedAt={state.receivedAt} />;
  }
  return <section className="practice page-width">
    <div className="practice-heading"><h1 tabIndex={-1}>Your game</h1>
      <span>{!state ? "Loading…" : <>{state.rated ? "Rated" : "Unrated"} · {state.clock?.timed ? `${state.clock.initial_ms / 60000}+${state.clock.increment_ms / 1000}` : "No clock"}</>}</span>
    </div>
    {error && <p className="error-banner" role="alert">{error}</p>}
    <div className="board-toolbar"><div role="status"><h2 className="turn-status">{state?.status === "aborted" ? "Game aborted — first move missed" : state ? state.result === "*" ? `${turn} to move` : `${result} — ${state.position.ending?.replaceAll("_", " ")}` : "Loading game…"}</h2></div><span role="status">{connection}</span></div>
    {(rating || findAgain) && <div className="game-result-actions">
      {rating && <p className="rating-result">Your rating: {rating.before} → {rating.after} ({delta > 0 ? "+" : ""}{delta})</p>}
      {findAgain && <Link className="button-primary" to="/play">Find another game</Link>}
    </div>}
    {gameOver && <p className="game-replay-action"><Link to={`/history/online/${id}`}>Replay this game and download PGN</Link></p>}
    {state?.clock?.first_move_ms != null && <p className="board-hint">{turn}: make your first move before the game aborts. <GameClock label="First move deadline" color={turn === "White" ? "White" : "Black"} milliseconds={state.clock.first_move_ms} running receivedAt={state.receivedAt} /></p>}
    <div className={level != null ? "practice-layout computer-game" : "practice-layout"}><div className="board-column">
      <div className="player-strip">
        <div className="game-player"><span>{state?.opponent ?? "Opponent"}</span>
          {level != null && <span className="computer-level">{difficulties[level]}</span>}
          {state?.opponent_rating != null && <span className="player-rating">{state.opponent_rating}</span>}
        </div>
        {clock(state?.color === "b" ? "w" : "b")}
      </div>
      {state && <Chessboard state={state.position} flipped={state.color === "b"}
        busy={locked} busyMessage={thinking ? "Computer is thinking…" : ""}
        lastMove={state.moves.at(-1)?.uci ?? null} onMove={uci => {
          if (locked || pending.current || socket.current?.readyState !== WebSocket.OPEN) return;
          const requestId = crypto.randomUUID(); pending.current = requestId; pendingVersion.current = state.version;
          setBusy(true); setError(null);
          socket.current.send(JSON.stringify({ type: "move", version: state.version, request_id: requestId, uci }));
          // A missing acknowledgement triggers a fresh snapshot; never blindly replay a move.
          moveTimer.current = setTimeout(() => { if (pending.current === requestId) socket.current?.close(); }, 10000);
        }} />}
      <div className="player-strip">
        <div className="game-player"><span>You · {state?.color === "b" ? "Black" : "White"}</span>
          {state?.player_rating != null && <span className="player-rating">{state.player_rating}</span>}
        </div>
        {clock(state?.color ?? "w")}
      </div>
      {state?.clock?.timed && <p className="board-hint">Clocks keep running while disconnected. Only the server confirms a timeout.</p>}
    </div><aside className="board-sidebar">
      {state && <p>{level != null ? "Only you can open this game." : state.rated
        ? "Only the matched players can open this game."
        : "Share this page’s URL with your opponent. Only the two players can open this room."} Reloading restores confirmed moves.</p>}
      {level != null && <p id="board-help">Use the arrow keys to move between squares and Enter to select. Escape clears your selection.</p>}
      <h2>Moves</h2>{state?.moves.length === 0 && <p>No moves yet. White starts.</p>}<ol className="game-moves" aria-label="Move history">{state?.moves.map((move, index) => <li key={move.request_id}>{index % 2 === 0 ? "White" : "Black"}: {move.san}</li>)}</ol>
    </aside></div>
  </section>;
}
