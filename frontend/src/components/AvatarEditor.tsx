import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { ApiError } from "../api/client";
import { AVATAR_TYPES, avatarFileError, deleteAvatar, uploadAvatar } from "../api/players";
import type { AuthSession } from "../auth/session";

type EditorSession = Pick<AuthSession, "authorized" | "reloadUser">;
type Props = { session: EditorSession; hasAvatar: boolean; onChanged: () => void };

const SAVE_FAILED = "Your avatar wasn't saved. Try again.";

/** Server copy for validation/rate-limit errors; a generic retry line for network or server faults. */
function uploadError(error: unknown): string {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : SAVE_FAILED;
}

/** "Profile picture" section on your own profile: choose, preview, upload or remove an avatar. */
export function AvatarEditor({ session, hasAvatar, onChanged }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Each preview URL holds the file in memory until revoked.
  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => { URL.revokeObjectURL(url); };
  }, [file]);

  function choose(event: ChangeEvent<HTMLInputElement>): void {
    const chosen = event.target.files?.[0] ?? null;
    setMessage("");
    const problem = chosen ? avatarFileError(chosen) : null;
    setError(problem);
    setFile(problem ? null : chosen);
  }

  async function run(kind: "upload" | "remove"): Promise<void> {
    if (busy || (kind === "upload" && !file)) return;
    setBusy(kind); setError(null); setMessage("");
    try {
      if (kind === "upload" && file) await uploadAvatar(session, file);
      else await deleteAvatar(session);
    } catch (failure: unknown) {
      if (mounted.current) { setError(uploadError(failure)); setBusy(null); }
      return;
    }
    // The change is saved; a failed refresh of the nav user only leaves it stale until next load.
    await session.reloadUser().catch(() => undefined);
    if (!mounted.current) return;
    setBusy(null);
    setFile(null);
    if (input.current) input.current.value = "";
    setMessage(kind === "upload" ? "Avatar updated." : "Avatar removed.");
    onChanged();
  }

  return <section className="avatar-editor" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>Profile picture</h2>
    <div className="avatar-editor-row">
      <div className="avatar-editor-field">
        <label htmlFor={`${id}-file`}>Choose an image</label>
        <input id={`${id}-file`} ref={input} type="file" accept={AVATAR_TYPES.join(",")}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId} aria-invalid={error ? true : undefined}
          disabled={busy !== null} onChange={choose} />
        <p id={hintId} className="avatar-editor-hint">PNG, JPEG, WebP or GIF, up to 2 MB.</p>
      </div>
      {preview && <img className="avatar-editor-preview" src={preview} alt="Preview of your new avatar" width={112} height={112} />}
    </div>
    {error && <p id={errorId} className="error-banner" role="alert">{error}</p>}
    <div className="avatar-editor-actions">
      <button type="button" className="button-primary" disabled={!file || busy !== null}
        aria-busy={busy === "upload"} onClick={() => void run("upload")}>
        {busy === "upload" ? "Uploading…" : "Upload"}
      </button>
      {hasAvatar && <button type="button" className="button-quiet" disabled={busy !== null}
        aria-busy={busy === "remove"} onClick={() => void run("remove")}>
        {busy === "remove" ? "Removing…" : "Remove"}
      </button>}
    </div>
    <p className="avatar-editor-status" role="status">{message}</p>
  </section>;
}
