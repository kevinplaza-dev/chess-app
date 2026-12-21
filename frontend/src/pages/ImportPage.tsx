import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { replaySchema } from "../api/history";
import { useAuth } from "../auth/AuthProvider";
import { errorMessage } from "../auth/session";
import { FilePicker } from "../components/FilePicker";
import { SessionStatus } from "../components/SessionStatus";
import { SignInGate } from "../components/SignInGate";

const LIMIT = 65_536;
const PLACEHOLDER = '[White "Ada"]\n[Black "Grace"]\n\n1. e4 e5 2. Nf3 Nc6 *';

export function ImportPage() {
  const { user, status } = useAuth();
  if (status === "loading" || status === "error") return <SessionStatus />;
  if (!user) return <SignInGate title="Import a game" lead="Sign in or create an account to import a game." from="/history/import" />;
  // Keyed by account: a switch unmounts the form, so a late file read or import result is dropped.
  return <ImportForm key={user.id} />;
}

function ImportForm() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alert = useRef<HTMLParagraphElement>(null);
  const active = useRef(true);
  const fileVersion = useRef(0);
  useEffect(() => { active.current = true; return () => { active.current = false; fileVersion.current++; }; }, []);
  useEffect(() => { if (error) alert.current?.focus(); }, [error]);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const version = ++fileVersion.current;
    if (!file) return;
    setError(null);
    setFileName(null);
    if (file.size > LIMIT) { setError("Choose a PGN file no larger than 64 KiB."); return; }
    try {
      const value = await file.text();
      if (active.current && fileVersion.current === version) { setText(value); setFileName(file.name); }
    } catch { if (active.current && fileVersion.current === version) setError("Could not read that file. Try again or paste its PGN."); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!text.trim()) { setError("Paste a PGN or choose a PGN file."); return; }
    if (new TextEncoder().encode(text).length > LIMIT) { setError("This PGN is over 64 KiB. Paste one game at a time."); return; }
    setBusy(true); setError(null); fileVersion.current++;
    try {
      const replay = await session.authorized("/history/import", replaySchema, { method: "POST", body: JSON.stringify({ pgn: text }) });
      if (active.current) navigate(`/history/import/${replay.id}`);
    } catch (failure: unknown) {
      if (active.current) setError(errorMessage(failure));
    } finally { if (active.current) setBusy(false); }
  }
  return <section className="history-page page-width">
    <Link className="history-back" to="/history">Back to your games</Link>
    <h1 tabIndex={-1}>Import a game</h1>
    <p className="history-intro">Imported games are private and unrated.</p>
    <form className="pgn-form" aria-busy={busy} onSubmit={event => { void submit(event); }}>
      <FilePicker id="pgn-file" label="Choose a PGN file" fileName={fileName} accept=".pgn,.txt,application/x-chess-pgn,text/plain"
        disabled={busy} onChange={event => { void choose(event); }} />
      <label htmlFor="pgn-text">Or paste PGN</label>
      <textarea className="field" id="pgn-text" value={text} rows={10} placeholder={PLACEHOLDER} disabled={busy} maxLength={LIMIT}
        aria-describedby="pgn-help" spellCheck={false} onChange={event => { fileVersion.current++; setText(event.target.value); setFileName(null); }} />
      <p id="pgn-help">One game of standard chess, up to 64 KiB and 500 moves. Games from a set-up position (FEN) work. Only the main line is kept; comments and variations are dropped.</p>
      {error && <p ref={alert} className="error-banner" role="alert" tabIndex={-1}>{error}</p>}
      <button className="button-primary" disabled={busy}>{busy ? "Importing…" : "Import and replay"}</button>
    </form>
  </section>;
}
