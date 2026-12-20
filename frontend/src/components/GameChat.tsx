import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChatMessage } from "../types/api";

const MAX_CHARACTERS = 200;
const NEAR_LIMIT = 40;

type Props = {
  messages: ChatMessage[];
  color: "w" | "b";
  opponent: string;
  /** Counts the server's confirmations of our messages; each one clears the draft unless it was edited after sending. */
  confirmed: number;
  sending: boolean;
  error: string | null;
  disabledReason: string | null;
  /** Returns whether the message went out; only a sent draft is cleared by a later confirmation. */
  onSend: (text: string) => boolean;
};

export function GameChat({ messages, color, opponent, confirmed, sending, error, disabledReason, onSend }: Props) {
  const [draft, setDraft] = useState("");
  const [muted, setMuted] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // True while the draft is still the text last sent; any edit (even retyping the same text) makes it a new draft.
  const draftSent = useRef(false);
  useEffect(() => {
    if (confirmed && draftSent.current) { draftSent.current = false; setDraft(""); }
  }, [confirmed]);
  const left = MAX_CHARACTERS - Array.from(draft).length;
  const visible = muted ? messages.filter(message => message.color === color) : messages;
  const blocked = disabledReason !== null || sending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (blocked || !text) return;
    draftSent.current = onSend(text);
    // The Send button disables while the message is in flight; keep typing focus in the field.
    input.current?.focus();
  }

  return <section className="game-chat" aria-labelledby="chat-title">
    <div className="chat-head">
      <h2 id="chat-title">Chat</h2>
      <label className="chat-mute"><input type="checkbox" checked={muted} onChange={event => setMuted(event.target.checked)} /> Mute opponent</label>
    </div>
    <div className="chat-log" role="log" aria-label="Chat messages" tabIndex={0}>
      {visible.length === 0
        ? <p className="chat-empty">{muted ? "Opponent muted. Only your messages are shown." : "No messages yet."}</p>
        : <ol className="chat-list">{visible.map(message => <li key={message.id}>
          <span className="chat-author">{message.color === color ? "You" : opponent}:</span> {message.text}
        </li>)}</ol>}
    </div>
    <form className="chat-form" onSubmit={submit}>
      <label htmlFor="chat-message">Message</label>
      <div className="chat-entry">
        <input ref={input} id="chat-message" className="field" value={draft} autoComplete="off"
          aria-describedby={`chat-count${error ? " chat-error" : ""}${disabledReason ? " chat-disabled" : ""}`}
          aria-invalid={error !== null}
          onChange={event => { draftSent.current = false; setDraft(Array.from(event.target.value).slice(0, MAX_CHARACTERS).join("")); }} />
        <button className="button-quiet" type="submit" disabled={blocked || !draft.trim()}>Send</button>
      </div>
      {/* The count stays in the field's description; it shows on screen only near the limit. */}
      <p id="chat-count" className={left <= NEAR_LIMIT ? "board-hint" : "board-hint visually-hidden"}>{left} characters left</p>
      {disabledReason && <p id="chat-disabled" className="board-hint">{disabledReason}</p>}
      {error && <p id="chat-error" className="field-error" role="alert">{error}</p>}
    </form>
  </section>;
}
