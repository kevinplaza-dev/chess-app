import { useEffect, useRef, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { z } from "zod";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { ActiveGames, useActiveGames } from "../components/ActiveGames";
import { levelSchema, timeControls } from "../types/api";
import "../play.css";

export const difficulties = { 1: "Easy", 2: "Medium", 3: "Hard" };
const colorSchema = z.enum(["w", "b"]);

/** The /games screen: start a computer game or create a private game, then open it. */
export function GameSetup() {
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
  const games = useActiveGames();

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
  return <section className="game-setup page-width">
    <h1 tabIndex={-1}>New game</h1>
    <p className="setup-intro">Play the computer or a friend. These games don’t change your rating.{" "}
      <span className="setup-crosslink">For a game that counts, <Link className="text-link" to="/play">find a rated game</Link>.</span></p>
    {error && <p ref={alert} className="error-banner" role="alert" tabIndex={-1}>{error}</p>}
    <div className="room-options">
      <form className="room-form" aria-labelledby="computer-title" aria-busy={creating === "computer"}
        onSubmit={event => { void create(event, "computer"); }}>
        <h2 id="computer-title">Play the computer</h2>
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
        <button className="button-primary" disabled={busy}>{creating === "computer" ? "Starting game…" : "Start game"}</button>
        <p className="field-hint">No clock. {color === "w" ? "You move first." : "The computer moves first."}</p>
      </form>
      <form className="room-form" aria-labelledby="private-title" aria-busy={creating === "private"}
        onSubmit={event => { void create(event, "private"); }}>
        <h2 id="private-title">Private game</h2>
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
        <p className="field-hint">You play White and send your opponent the game link. Each side has 30 seconds for a first move or the game is aborted. Clocks start once both sides have moved.</p>
      </form>
    </div>
    {/* Below the forms: it loads later and must not push them down under a tap. */}
    <ActiveGames games={games} />
  </section>;
}
