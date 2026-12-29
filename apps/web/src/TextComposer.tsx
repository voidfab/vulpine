import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { cleanDisplayText } from './displaySanitize';
import './TextComposer.css';

export type TextComposerProps = {
  onSend(text: string): boolean;
  connected: boolean;
  readOnly?: boolean;
  /** Replaces only the disconnected hint when a parent surface already names the specific failure. */
  disconnectedHint?: string;
};

/** A page-local draft, not a reconnect queue. Only a successful Core send clears it. */
export function TextComposer({ onSend, connected, readOnly = false, disconnectedHint }: TextComposerProps) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const draftRef = useRef('');
  const composing = useRef(false);
  const [refused, setRefused] = useState(false);
  const changeDraft = (text: string) => {
    draftRef.current = text;
    setDraft(text);
    setRefused(false);
  };
  const send = () => {
    const text = draftRef.current.trim();
    if (readOnly || !connected || !text) return;
    if (!onSend(text)) {
      setRefused(true);
      return;
    }
    // Clear synchronously as well as on render, fencing a second submit gesture.
    changeDraft('');
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    send();
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
      || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    send();
  };
  const cleanDisconnectedHint = disconnectedHint ? cleanDisplayText(disconnectedHint) : '';
  const hint = readOnly ? 'Observing · messages are read-only.'
    : !connected ? (cleanDisconnectedHint || 'Reconnect to send. Your draft stays on this page.')
    : refused ? 'Not sent. Your draft is still here; try again when the session is ready.'
    : 'Enter to send · Shift+Enter for a new line.';
  return <form className="textComposer" aria-label="Send a message" onSubmit={submit}>
    <label className="textComposerLabel" htmlFor={id}>Message</label>
    <div className="textComposerEntry">
      <textarea id={id} rows={2} value={draft} readOnly={readOnly} aria-describedby={`${id}-hint`}
        placeholder={readOnly ? 'Observing this conversation' : 'Type a message…'}
        onChange={(event) => changeDraft(event.currentTarget.value)} onKeyDown={keyDown}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} />
      <button type="submit" aria-label="Send message" disabled={readOnly || !connected || !draft.trim()}>Send</button>
    </div>
    <p className="textComposerHint" id={`${id}-hint`} role="status">{hint}</p>
  </form>;
}
