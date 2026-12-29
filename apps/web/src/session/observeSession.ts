/**
 * The observe-session view, a dev switch. `?observe` (the
 * gateway picks the sole live session that is not a ui: the Glyph's) or
 * `?observe=<session id>` binds Vigil as a text-only `vigil` / `ui` skin and
 * asks the gateway to follow that session read only (the Client Core's
 * `observeSession`). Its finals and replies join the
 * transcript as marked lines (`◦ You`, `◦ <persona>`, as the TUI marks them);
 * its dialogs are marked lines too, never a dialog of this page (Vigil never
 * answers another session's question). What the operator types still goes to
 * Vigil's own session.
 *
 * Without the switch nothing changes: Vigil binds as before (`overlay` /
 * `full`, PCM both ways) and asks for nothing.
 */
import { hasLoneSurrogate, type ObservedCoreEvent } from '@voidfab/vulpine-voice-client';
import { hasUnsafeControlOrInvisible } from '../portrait/webpSidecar';
import type { TranscriptLine } from './useVigilSession';

/** the mark for a line of the observed session (the TUI's `OBSERVED_MARK`). */
export const OBSERVED_MARK = '◦';

/** The speaker an observed dialog line carries (not `System`: the drawer drops system lines). */
const OBSERVED_DIALOG = 'Dialog';

/**
 * The switch from the page's query: `?observe` or `?observe=` (true: the
 * gateway picks), `?observe=<id>` (1 to 64 characters, the wire's bound), else
 * null (absent, or an id the gateway would refuse). Pure.
 */
const MAX_OBSERVED_LINES = 500;
const MAX_OBSERVED_TEXT_CHARS = 32_768;

export function observeParam(search: string): string | true | null {
  const params = new URLSearchParams(search);
  if (!params.has('observe')) return null;
  const id = params.get('observe') ?? '';
  if (id === '') return true;
  if (id.length > 64 || id.trim() === '' || hasUnsafeControlOrInvisible(id) || hasLoneSurrogate(id)) return null;
  return id;
}

/** The page's switch, read once (no window: none). */
export function pageObserveSwitch(): string | true | null {
  return typeof window === 'object' && window.location ? observeParam(window.location.search) : null;
}

/**
 * The hello an observer declares: a text-only `vigil` skin in role `ui` (the
 * gateway admits `observe_session` from role ui only, and a ui with no audio
 * opens no STT adapter). Nothing without the switch (the defaults stand).
 */
export function observerDeclaration(observe: string | true | null): { kind: 'vigil'; role: 'ui'; audio: null } | Record<string, never> {
  return observe === null ? {} : { kind: 'vigil', role: 'ui', audio: null };
}

/** An observed line's speaker: the observed session's own, marked. */
function observedSpeaker(who: string): string {
  return `${OBSERVED_MARK} ${who}`;
}

/** The `observeSession` argument for the switch (true: no id, the gateway picks). */
export function observeTarget(observe: string | true): string | undefined {
  return observe === true ? undefined : observe;
}

/**
 * One event of the observed session on the transcript, read only. A final
 * joins as a marked `You` line; a turn opens a marked persona line its deltas
 * grow (found by its turn id, so this page's own reply never takes them) and
 * its completion trims; a dialog and its answer are marked `Dialog` lines.
 * `nameOf` maps a persona id to its display name. Pure.
 */
function appendBounded(lines: readonly TranscriptLine[], line: TranscriptLine): TranscriptLine[] {
  const next = [...lines, line];
  return next.length > MAX_OBSERVED_LINES ? next.slice(next.length - MAX_OBSERVED_LINES) : next;
}

export function reduceObserved(lines: readonly TranscriptLine[], event: ObservedCoreEvent, at: string, nameOf: (character: string) => string): TranscriptLine[] {
  switch (event.type) {
    case 'user_transcript': {
      const text = event.text.trim();
      if (!event.final || !text) return [...lines];
      return appendBounded(lines, { speaker: observedSpeaker('You'), text: text.slice(0, MAX_OBSERVED_TEXT_CHARS), at, observed: true });
    }
    case 'turn_started':
      return appendBounded(lines, { speaker: observedSpeaker(event.character ? nameOf(event.character) : 'Fox'), text: '', at, observed: true, turnId: event.turnId });
    case 'assistant_delta':
      return growTurn(lines, event.turnId, (text) => (text + event.delta).slice(0, MAX_OBSERVED_TEXT_CHARS));
    case 'turn_completed':
      return growTurn(lines, event.turnId, (text) => text.trim());
    case 'brain_ui_request':
      return appendBounded(lines, { speaker: observedSpeaker(OBSERVED_DIALOG), text: `asked (${event.method}): ${event.title}`.slice(0, MAX_OBSERVED_TEXT_CHARS), at, observed: true });
    case 'brain_ui_answered':
      return appendBounded(lines, { speaker: observedSpeaker(OBSERVED_DIALOG), text: `${event.method}: ${event.outcome} by ${event.answeredBy}`.slice(0, MAX_OBSERVED_TEXT_CHARS), at, observed: true });
    default:
      return [...lines];
  }
}

/** The newest observed line of `turnId` with its text changed; the lines as they were when there is none. */
function growTurn(lines: readonly TranscriptLine[], turnId: string, change: (text: string) => string): TranscriptLine[] {
  const next = [...lines];
  for (let i = next.length - 1; i >= 0; i -= 1) {
    const line = next[i]!;
    if (line.observed && line.turnId === turnId) {
      next[i] = { ...line, text: change(line.text) };
      break;
    }
  }
  return next;
}

/** The system line for the start and the end of an observation, and for a lag the gateway
 * resynced: the events this page missed are named, never left as a silent hole. */
export function observeNotice(
  event:
    | { type: 'observe_started'; sessionId: string }
    | { type: 'observe_ended'; sessionId: string; reason: string }
    | { type: 'observe_lagged'; sessionId: string; skipped: number },
): string {
  if (event.type === 'observe_lagged') return observeLagLine(event.sessionId, event.skipped);
  return event.type === 'observe_started'
    ? `Observing session ${event.sessionId} (read only).`
    : `Observation of ${event.sessionId} ended (${event.reason}).`;
}

/** "Fell behind s-1: 300 events missed; caught up to now." (Vigil and the TUI say the same). */
function observeLagLine(sessionId: string, skipped: number): string {
  const safeSkipped = Number.isFinite(skipped) && skipped >= 0 ? Math.floor(skipped) : 0;
  return `Fell behind ${sessionId}: ${safeSkipped} ${safeSkipped === 1 ? 'event' : 'events'} missed; caught up to now.`;
}

/**
 * The system line when Operations → Session → Observe is applied. The page no longer
 * reloads: useVigilSession rebuilds the Client Core with the other hello in place, so the frame, the panel, the look
 * and the transcript stay.
 */
export function observeApplyLine(next: string | true | null): string {
  if (next === null) return 'Observe off: binding again as this page (voice both ways).';
  return `Observe on: binding again as an observer (text only, read only), asking for ${next === true ? "the gateway's pick" : next}.`;
}
