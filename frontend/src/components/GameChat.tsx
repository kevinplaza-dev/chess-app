import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChatMessage } from "../types/api";

const MAX_CHARACTERS = 200;

type Props = {
  messages: ChatMessage[];
  color: "w" | "b";
  opponent: string;
  /** A new object each time the server confirms one of our messages; the draft is cleared if it still holds that text. */
  confirmed: { text: string } | null;
  sending: boolean;
  error: string | null;
  disabledReason: string | null;
  onSend: (text: string) => void;
};

export function GameChat({ messages, color, opponent, confirmed, sending, error, disabledReason, onSend }: Props) {
  const [draft, setDraft] = useState("");
  const [muted, setMuted] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (confirmed) setDraft(current => current.trim() === confirmed.text ? "" : current);
  }, [confirmed]);
  const left = MAX_CHARACTERS - Array.from(draft).length;
  const visible = muted ? messages.filter(message => message.color === color) : messages;
  const blocked = disabledReason !== null || sending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (blocked || !text) return;
    onSend(text);
    // The Send button disables while the message is in flight; keep typing focus in the field.
    input.current?.focus();
  }

  return <section className="game-chat" aria-labelledby="chat-title">
    <h2 id="chat-title">Chat</h2>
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
          onChange={event => setDraft(Array.from(event.target.value).slice(0, MAX_CHARACTERS).join(""))} />
        <button className="button-quiet" type="submit" disabled={blocked || !draft.trim()}>Send</button>
      </div>
      <p id="chat-count" className="board-hint">{left} characters left</p>
      {disabledReason && <p id="chat-disabled" className="board-hint">{disabledReason}</p>}
      {error && <p id="chat-error" className="field-error" role="alert">{error}</p>}
    </form>
    <label className="chat-mute"><input type="checkbox" checked={muted} onChange={event => setMuted(event.target.checked)} /> Mute opponent</label>
  </section>;
}
