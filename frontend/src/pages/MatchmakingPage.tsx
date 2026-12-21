import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router-dom";
import { z } from "zod";
import { SPEEDS, speedLabel, type Speed } from "../api/players";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage, type AuthSession } from "../auth/session";
import { gamesPlayed, RatingFigure, SPEED_ICONS, speedRatingName, useProvisional } from "../components/ratings";
import { SessionStatus } from "../components/SessionStatus";
import { SignInGate } from "../components/SignInGate";
import { timeControlSchema, timeControls, type TimeControl, type User } from "../types/api";
import "../play.css";

/** "3+2" → "3 min + 2 s a move": the clock each side starts with, spelled out under the tile's numbers. */
export function clockDetail(control: TimeControl): string {
  const [minutes, increment] = control.split("+").map(Number);
  return increment ? `${minutes} min + ${increment} s a move` : `${minutes} min`;
}

/** "15 min + 10 s a move" as "15 min" and "+ 10 s a move", each unbreakable, with the wrap point between them. */
function DetailGroups({ text }: { text: string }) {
  const [minutes, increment] = text.split(" + ");
  return increment ? <><span>{minutes}</span> <span>+ {increment}</span></> : <span>{minutes}</span>;
}

/** m:ss, then h:mm:ss past an hour. */
export function elapsedLabel(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

const controlsBySpeed = SPEEDS.map(speed => ({
  speed,
  controls: timeControlSchema.options.filter(value => timeControls[value].speed === speed),
}));
/** Past this many seconds the search shows a note that the wait may be long. */
const longWait = 60;

type Rating = User["ratings"][number];

/** Under the speed name: the rating and its rated games, or one plain line before the first rated game
    (the stored 1200 is only a starting point, as on home and the profile). */
function SpeedRating({ rating, provisional }: { rating: Rating | undefined; provisional: boolean }) {
  const games = gamesPlayed(rating);
  if (!rating || !games) return <span className="tc-rating tc-rating-none">No rated games yet</span>;
  return <span className="tc-rating">
    <RatingFigure className="tc-rating-value" rating={rating.rating} provisional={provisional} />
    <span className="tc-rating-games">{games} rated {games === 1 ? "game" : "games"}</span>
  </span>;
}

/** Five clocks as one native radio group (arrow keys move and select), laid out in Bullet, Blitz and Rapid rows
    that each carry the player's rating for that speed. */
function TimeControlPicker({ value, onChange, ratings, provisional, disabled, describedBy }: {
  value: TimeControl; onChange: (next: TimeControl) => void; ratings: User["ratings"]; provisional: (speed: Speed) => boolean;
  disabled: boolean; describedBy?: string;
}) {
  return <fieldset className="tc-picker" role="radiogroup" aria-labelledby="tc-legend" aria-describedby={describedBy} disabled={disabled}>
    <legend id="tc-legend" className="tc-legend">Time control</legend>
    <p className="tc-hint">Minutes + seconds added per move</p>
    {controlsBySpeed.map(({ speed, controls }) => {
      const Icon = SPEED_ICONS[speed];
      const rating = ratings.find(row => row.speed === speed);
      const name = `${speedLabel(speed)}, ${speedRatingName(rating, provisional(speed))}`;
      return <div key={speed} className="tc-speed" role="group" aria-label={name}>
        <div className="tc-speed-label">
          <span className="tc-speed-name"><Icon size={20} aria-hidden="true" />{speedLabel(speed)}</span>
          <SpeedRating rating={rating} provisional={provisional(speed)} />
        </div>
        <div className="tc-options">
          {controls.map(control => <label key={control} className="tc-tile">
            {/* Named by both lines with a space between them ("3+2 3 min + 2 s a move"), not run together. */}
            <input type="radio" name="time-control" value={control} checked={value === control}
              aria-labelledby={`tc-${control}-clock tc-${control}-detail`} onChange={() => onChange(control)} />
            <span className="tc-clock" id={`tc-${control}-clock`}>{control}</span>
            <span className="tc-mark" aria-hidden="true" />
            {/* "15 min" and "+ 10 s a move" each keep together, so a narrow tile wraps between them, never mid-phrase. */}
            <span className="tc-detail" id={`tc-${control}-detail`}><DetailGroups text={clockDetail(control)} /></span>
          </label>)}
        </div>
      </div>;
    })}
  </fieldset>;
}

function SearchStatus({ control, rating, provisional }: { control: TimeControl; rating: Rating | undefined; provisional: boolean }) {
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = (now - started) / 1000;
  const speed: Speed = timeControls[control].speed;
  const Icon = SPEED_ICONS[speed];
  return <>
    <div className="search-head" role="status">
      <h2><span className="search-pulse" aria-hidden="true" />Searching for an opponent</h2>
      <p className="search-game"><Icon size={20} aria-hidden="true" />
        <span>Rated {speed} · <strong>{control}</strong> <span className="search-detail">({clockDetail(control)})</span></span></p>
      <p className="search-note">Stay on this page to keep searching.</p>
      {seconds >= longWait && <p className="search-long">
        Few players may be online for {control} right now. Keep waiting, or cancel and pick another time control.
      </p>}
    </div>
    <dl className="search-facts">
      <div><dt>Your {speed} rating</dt><dd>{rating && gamesPlayed(rating) > 0
        ? <RatingFigure rating={rating.rating} provisional={provisional} />
        : <span className="search-none">No rated games yet</span>}</dd></div>
      <div><dt>Searching for</dt><dd><time dateTime={`PT${Math.floor(seconds)}S`}>{elapsedLabel(seconds)}</time></dd></div>
    </dl>
  </>;
}

const queueSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }),
  z.object({ state: z.literal("queued"), ticket_id: z.uuid(), time_control: timeControlSchema }),
  z.object({ state: z.literal("matched"), game_id: z.uuid() }),
]);
type Queue = z.infer<typeof queueSchema>;
const path = "/matchmaking";
const pollInterval = 2500;

function Lobby({ session, user }: { session: AuthSession; user: User }) {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [control, setControl] = useState<TimeControl>("10+0");
  const [action, setAction] = useState<"join" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const generation = useRef(0);
  const visit = useRef({ closed: false });
  const liveTicket = useRef<string | null>(null);
  const errorBox = useRef<HTMLParagraphElement>(null);
  const focusError = useRef(false);
  const ticketId = queue?.state === "queued" ? queue.ticket_id : null;
  const selected = timeControls[queue?.state === "queued" ? queue.time_control : control];
  const rating = user.ratings.find(row => row.speed === selected.speed);
  // Before the first rated game at a speed there is no rating to put at stake, only a starting point.
  const ratingText = rating && gamesPlayed(rating) > 0 ? `Your ${rating.speed} rating: ${rating.rating}` : null;
  const provisional = useProvisional(user.username, user.ratings);

  const saveQueue = useCallback((next: Queue) => {
    liveTicket.current = next.state === "queued" ? next.ticket_id : null;
    setQueue(next);
  }, []);

  const cancelOnExit = useCallback((id: string) => {
    session.deleteOnExit(`${path}/${id}`, user.id);
  }, [session, user.id]);

  useEffect(() => {
    visit.current.closed = false;
    function leave() {
      if (visit.current.closed) return;
      visit.current.closed = true;
      generation.current += 1;
      const id = liveTicket.current;
      liveTicket.current = null;
      if (id) cancelOnExit(id);
    }
    function restore(event: PageTransitionEvent) {
      if (!event.persisted || !visit.current.closed) return;
      // A page restored from the back/forward cache does not remount.
      visit.current = { closed: false };
      setQueue(null);
      setAction(null);
      setError(null);
      setNotice(null);
      setLoadAttempt(attempt => attempt + 1);
    }
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", restore);
      leave();
    };
  }, [cancelOnExit]);

  useEffect(() => {
    void session.reloadUser().catch(() => { /* Keep the last loaded ratings. */ });
  }, [session, user.id]);

  useEffect(() => {
    let active = true;
    const currentVisit = visit.current;
    void session.authorized(path, queueSchema).then(next => {
      if (currentVisit.closed) {
        if (next.state === "queued") cancelOnExit(next.ticket_id);
      } else if (active) saveQueue(next);
    }).catch((failure: unknown) => {
      if (active && !currentVisit.closed) setError(errorMessage(failure));
    });
    return () => { active = false; };
  }, [cancelOnExit, loadAttempt, saveQueue, session]);

  useEffect(() => {
    if (!ticketId || action) return;
    let active = true;
    const currentVisit = visit.current;
    const revision = generation.current;
    const canPoll = () => active && !currentVisit.closed && revision === generation.current;
    let timer = setTimeout(() => { void heartbeat(); }, pollInterval);
    async function heartbeat() {
      if (!canPoll()) return;
      try {
        const next = await session.authorized(`${path}/${ticketId}`, queueSchema, { method: "PUT" });
        if (!canPoll()) return;
        setError(null);
        saveQueue(next);
        if (next.state === "idle") setNotice("Your search ended. Find an opponent to search again.");
        if (next.state === "queued" && next.ticket_id === ticketId) {
          timer = setTimeout(() => { void heartbeat(); }, pollInterval);
        }
      } catch (failure: unknown) {
        if (!canPoll()) return;
        setError(errorMessage(failure));
        timer = setTimeout(() => { void heartbeat(); }, 2 * pollInterval);
      }
    }
    return () => { active = false; clearTimeout(timer); };
  }, [action, saveQueue, session, ticketId]);

  async function changeSearch(command: "join" | "cancel") {
    const currentVisit = visit.current;
    if (currentVisit.closed || action || (command === "cancel" && !ticketId)) return;
    const revision = ++generation.current;
    setAction(command);
    setError(null);
    setNotice(null);
    try {
      const next = command === "join"
        ? await session.authorized(path, queueSchema, {
            method: "POST", body: JSON.stringify({ time_control: control }),
          })
        : await session.authorized(`${path}/${ticketId}`, queueSchema, { method: "DELETE" });
      if (currentVisit.closed) {
        // A join may have committed while the browser was leaving this view.
        if (command === "join" && next.state === "queued") cancelOnExit(next.ticket_id);
        return;
      }
      if (revision !== generation.current) return;
      saveQueue(next);
      if (command === "cancel" && next.state === "idle") setNotice("Search canceled.");
    } catch (failure: unknown) {
      if (revision === generation.current) {
        focusError.current = true;
        setError(errorMessage(failure));
      }
    } finally {
      if (revision === generation.current) setAction(null);
    }
  }

  // The pressed button was disabled while the request ran, so hand focus to the error instead of <body>.
  useEffect(() => {
    if (!error || action || !focusError.current) return;
    focusError.current = false;
    errorBox.current?.focus();
  }, [error, action]);

  function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void changeSearch("join");
  }

  if (queue?.state === "matched") return <Navigate replace to={`/games/${queue.game_id}`} />;
  return <div className="matchmaking-panel" aria-busy={action !== null}>
    {error && <p ref={errorBox} className="error-banner" role="alert" tabIndex={-1}>{error}</p>}
    {!queue ? (
      error ? <button type="button" className="button-quiet" onClick={() => {
        setError(null);
        setLoadAttempt(attempt => attempt + 1);
      }}>Retry</button> : <p role="status">Checking your search…</p>
    ) : queue.state === "queued" ? <div className="search-card">
      <SearchStatus key={queue.ticket_id} control={queue.time_control} rating={rating} provisional={provisional(selected.speed)} />
      <button className="button-quiet" type="button" disabled={action !== null}
        onClick={() => { void changeSearch("cancel"); }}>
        {action === "cancel" ? "Canceling…" : "Cancel search"}
      </button>
    </div> : <form className="play-form" onSubmit={join}>
      {notice && <p role="status">{notice}</p>}
      <TimeControlPicker value={control} onChange={setControl} ratings={user.ratings} provisional={provisional} disabled={action !== null}
        describedBy="lobby-rating" />
      <div className="play-submit">
        <button className="button-primary" disabled={action !== null}>
          {action === "join" ? "Joining…" : "Find opponent"}
        </button>
        <p id="lobby-rating" className="play-stake">
          <strong>Rated {selected.speed} · {control}.</strong>{" "}
          {ratingText ? <>{ratingText}. A win raises it, a loss lowers it.</> : "Your first game sets your rating."}
        </p>
      </div>
    </form>}
  </div>;
}

export function MatchmakingPage() {
  const { user, status, session } = useAuth();
  if (status === "loading" || status === "error") return <SessionStatus />;
  if (!user) return <SignInGate title="Rated play" from="/play"
    lead="Sign in or create an account to play rated games, the computer or a friend." />;
  return <section className="matchmaking-page page-width">
    <h1 tabIndex={-1}>Rated play</h1>
    <p className="matchmaking-intro">Every game here counts toward your rating for that speed. We pair you with a player near your rating.</p>
    <Lobby key={user.id} session={session} user={user} />
    <aside className="play-crosslink" aria-label="Unrated games">
      <p><strong>Want a game that doesn’t count?</strong> <Link className="text-link" to="/games">Play the computer</Link> or <Link
        className="text-link" to="/games">start a private game</Link>. Both are unrated.</p>
    </aside>
  </section>;
}
