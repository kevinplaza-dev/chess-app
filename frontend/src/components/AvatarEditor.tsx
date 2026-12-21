import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { ApiError } from "../api/client";
import { AVATAR_SIZE_ERROR, AVATAR_TYPES, avatarFileError, deleteAvatar, uploadAvatar } from "../api/players";
import type { AuthSession } from "../auth/session";
import { FilePicker } from "./FilePicker";

type EditorSession = Pick<AuthSession, "authorized" | "reloadUser">;
type Props = { session: EditorSession; hasAvatar: boolean; onChanged: () => void };

const SAVE_FAILED = "Your avatar wasn't saved. Try again.";

/** Server copy for validation/rate-limit errors; a generic retry line for network or server faults. */
function uploadError(error: unknown): string {
  // nginx answers an oversized body with its own non-JSON 413 page.
  if (error instanceof ApiError && error.status === 413) return AVATAR_SIZE_ERROR;
  return error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : SAVE_FAILED;
}

/** "Avatar" section on your own profile: choose, preview, upload or remove an avatar. */
export function AvatarEditor({ session, hasAvatar, onChanged }: Props) {
  // The chosen file and its preview URL live together, so the URL is made and revoked with the file
  // (in the change handler and the cleanup below) and never lags a render behind it.
  const [picked, setPicked] = useState<{ file: File; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const refocus = useRef(false);
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Each preview URL holds the file in memory: revoke it when replaced, cleared or unmounted.
  useEffect(() => () => { if (picked) URL.revokeObjectURL(picked.url); }, [picked]);

  // Failed submits move focus to the field the error describes (DESIGN), once it is enabled again.
  useEffect(() => {
    if (busy === null && refocus.current) { refocus.current = false; input.current?.focus(); }
  }, [busy]);

  function choose(event: ChangeEvent<HTMLInputElement>): void {
    const chosen = event.target.files?.[0] ?? null;
    setMessage("");
    const problem = chosen ? avatarFileError(chosen) : null;
    setError(problem);
    setPicked(problem || !chosen ? null : { file: chosen, url: URL.createObjectURL(chosen) });
  }

  async function run(kind: "upload" | "remove"): Promise<void> {
    if (busy || (kind === "upload" && !picked)) return;
    setBusy(kind); setError(null); setMessage("");
    try {
      if (kind === "upload" && picked) await uploadAvatar(session, picked.file);
      else await deleteAvatar(session);
    } catch (failure: unknown) {
      if (mounted.current) {
        setError(uploadError(failure)); setBusy(null);
        refocus.current = true;
      }
      return;
    }
    // The change is saved; a failed refresh of the nav user only leaves it stale until next load.
    await session.reloadUser().catch(() => undefined);
    if (!mounted.current) return;
    setBusy(null);
    setPicked(null);
    if (input.current) input.current.value = "";
    setMessage(kind === "upload" ? "Avatar updated." : "Avatar removed.");
    onChanged();
  }

  return <section className="avatar-editor" aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>Avatar</h2>
    <div className="avatar-editor-row">
      <div className="avatar-editor-field">
        <FilePicker id={`${id}-file`} inputRef={input} label="Choose an image" fileName={picked?.file.name ?? null} accept={AVATAR_TYPES.join(",")}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId} aria-invalid={error ? true : undefined}
          disabled={busy !== null} onChange={choose} />
        <p id={hintId} className="avatar-editor-hint">PNG, JPEG, WebP or GIF, up to 2 MB.</p>
      </div>
      {picked && <img className="avatar-editor-preview" src={picked.url} alt="Preview of your new avatar" width={112} height={112} />}
    </div>
    {error && <p id={errorId} className="error-banner" role="alert">{error}</p>}
    <div className="avatar-editor-actions">
      <button type="button" className={picked ? "button-primary" : "button-quiet"} disabled={!picked || busy !== null}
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
