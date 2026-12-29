/**
 * The week's typed wire events as a
 * skin-neutral view-model — what a Vulpine skin shows for
 *
 * - `stt_error {reason, recoverable, session_id?}`: a banner that holds until
 *   `stt_recovered`, the recogniser's words again (a transcript or a dictation
 *   partial) or a different session (the reconnect after a fault that ended
 *   the session). The Mac app's rule, restated here so a
 *   skin without Glyph's native shell reads it from the shared package;
 * - the tool door's receipt: `busy` (the session's runs are all open) reads
 *   "busy", `timeout` reads "timed out", any other refusal "failed";
 * - a read that ended: any gateway `error` whose code starts `read_fetch_`
 *   (`read_fetch_failed`, and `read_fetch_cancelled` / `read_fetch_superseded`
 *   when a stop or a newer read retires a pending page fetch) — the code is
 *   the reason, and it is not a session error;
 * - `dictation_inserted {refused?}`: the insert's outcome, refusal words and
 *   bundle ids only;
 * - `reading_progress`: where the open read stands, as one position line: the gateway's own `position` sentence
 *   and `words_remaining`. The inactive answer (`active: false`, a stop that
 *   found no read open) clears it; a read that ended and the position line
 *   never show together.
 *
 * Codes come from the typed fields first — the `error` event's `code` /
 * `requestId` and `ToolActivityState.code`, carried by the Client Core since
 * the eighth ten — and from the `code: message` prefix only for a frame
 * without them (an older gateway or Client Core).
 *
 * Reason words, codes and ids only; never a transcript or a reply. The input
 * events are structural (the Client Core's `VoiceClientEvent` shapes) so this
 * package stays free of the Client Core.
 */

import type { VoiceChrome, VoiceSessionPhase } from './index';
import { isPlainObj, ownField } from './panels/format';
import { scheduleDefaultTimeout } from './relativeTimeout';
import { safeWallNowMs } from './safeClock';
import { cleanBounded, hasLoneSurrogate, stripControls, stripLoneSurrogates } from './sanitizeText';
import { knownWord, readWord } from './words';

/** How long a door outcome or an ended read stays on the notice line. */
export const WIRE_NOTICE_HOLD_MS = 5000;
/** Upper bound for a single client timer wake when waiting on a wire-notice expiry. */
export const MAX_WIRE_NOTICE_TIMER_MS = 60_000;

const MAX_NOTICE_LINE = 200;
const MAX_REASON_CHARS = 120;
const MAX_LABEL_CHARS = 64;
const MAX_APP_ID_CHARS = 80;
const MAX_WAIT_DURATION_MS = 86_400_000;

function ownOf(obj: unknown, key: string): unknown {
  return isPlainObj(obj) ? ownField(obj, key) : undefined;
}

function safeAtMs(nowMs: number): number {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return 0;
  return nowMs === 0 ? 0 : nowMs;
}

function finiteNonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(value)));
}

function humanizeCode(raw: string, max = MAX_REASON_CHARS): string {
  return cleanBounded(raw.replace(/_/g, ' '), max);
}

function boundedId(value: unknown, max = 128): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const clean = stripLoneSurrogates(value);
  if (clean.length === 0) return null;
  if (clean.length <= max) return clean;
  let cut = max;
  if (cut > 0) {
    const code = clean.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }
  return cut > 0 ? clean.slice(0, cut) : null;
}

export type SttFault = {
  reason: string;
  recoverable: boolean;
  sessionId: string | null;
  atMs: number;
};

const STT_REASON_COPY: Record<string, string> = {
  transport_closed: 'the recogniser closed',
  transport_read_failed: 'the recogniser stopped answering',
  duplicate_ready: 'the recogniser started twice',
  load_failed: 'the recogniser could not load',
  provider_wait: 'waiting for the speech provider',
  provider_timeout: 'the speech provider timed out',
  provider_unavailable: 'the speech provider is unavailable',
  recovering: 'speech recognition is recovering',
  reconnecting: 'reconnecting to speech recognition',
  quiet_hours: 'quiet hours are active',
  quiet_hours_active: 'quiet hours are active',
};

/** The reason as a short phrase; an unknown word is spelled out, not hidden. */
export function sttReasonPhrase(reason: string): string {
  const raw = typeof reason === 'string' ? stripControls(reason).trim() : '';
  return readWord(STT_REASON_COPY, raw, humanizeCode(raw) || 'an unknown issue');
}

function safeText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return '';
}

export function sttFaultFrom(
  event: { reason: string; recoverable?: boolean; session_id?: string | null },
  nowMs: number,
): SttFault {
  return {
    reason: cleanBounded(safeText(ownOf(event, 'reason')), 256),
    recoverable: ownOf(event, 'recoverable') === true,
    sessionId: boundedId(ownOf(event, 'session_id')),
    atMs: safeAtMs(nowMs),
  };
}

/** The banner. `skin` names who reconnects when the fault ends the session. */
export function sttFaultBanner(fault: SttFault, skin = 'the client'): string {
  const why = sttReasonPhrase(safeText(ownOf(fault, 'reason')));
  const cleanSkin = cleanBounded(skin, MAX_LABEL_CHARS) || 'the client';
  return ownOf(fault, 'recoverable') === true
    ? `Speech recognition lost (${why}). Typed turns still work; the mic is off until it returns.`
    : `Speech recognition lost (${why}). This session ends; ${cleanSkin} reconnects for a new one.`;
}

/** Why the mic is refused inside a live session: only a recoverable fault
 * keeps the session with no recogniser. */
export function sttFaultMicReason(fault: SttFault | null): string | null {
  if (!isPlainObj(fault) || ownField(fault, 'recoverable') !== true) return null;
  return `Mic refused: no recogniser (${sttReasonPhrase(safeText(ownField(fault, 'reason')))})`;
}

export type SttFaultClearing =
  | { type: 'stt_recovered'; sessionId?: string | null }
  | { type: 'user_transcript' }
  | { type: 'dictation_partial' }
  | { type: 'session'; sessionId?: string | null };

export function sttFaultClearedBy(fault: SttFault | null, event: SttFaultClearing): boolean {
  if (!isPlainObj(fault) || !isPlainObj(event)) return false;
  const faultSession = boundedId(ownField(fault, 'sessionId'));
  const kind = ownField(event, 'type');
  if (kind === 'stt_recovered') {
    const recovered = boundedId(ownField(event, 'sessionId'));
    return recovered === null || faultSession === null || recovered === faultSession;
  }
  if (kind === 'user_transcript' || kind === 'dictation_partial') return true;
  if (kind !== 'session') return false;
  const next = boundedId(ownField(event, 'sessionId'));
  return next !== null && next !== faultSession;
}

/** The untyped twin the gateway sends beside the typed event
 * (`error {code: "stt_error"}`, joined `code: message` by the Client Core):
 * the typed banner carries it, so a skin does not also show a session error. */
export function isSttErrorMessage(message: string): boolean {
  return typeof message === 'string' && /^stt_error(:|$)/.test(message.trim());
}

export type DoorOutcome = 'done' | 'busy' | 'timeout' | 'quiet' | 'failed';

const DOOR_CODE_OUTCOME: Record<string, DoorOutcome> = {
  busy: 'busy',
  provider_wait: 'busy',
  timeout: 'timeout',
  provider_timeout: 'timeout',
  tool_timeout: 'timeout',
  quiet_hours: 'quiet',
  quiet_hours_active: 'quiet',
};

/** A door receipt's outcome: `busy` is its own word, not a failure. */
export function doorReceiptOutcome(receipt: { ok: boolean; code?: string | null }): DoorOutcome {
  if (ownOf(receipt, 'ok') === true) return 'done';
  return readWord(DOOR_CODE_OUTCOME, ownOf(receipt, 'code'), 'failed');
}

const DOOR_WORD: Record<DoorOutcome, string> = {
  done: 'done',
  busy: 'busy',
  timeout: 'timed out',
  quiet: 'held for quiet hours',
  failed: 'failed',
};

export function doorOutcomeWord(outcome: DoorOutcome): string {
  return readWord(DOOR_WORD, outcome, 'failed');
}

export type ReadEnded = {
  /** The wire code, e.g. `read_fetch_cancelled`. */
  code: string;
  /** The code past `read_fetch_` (`cancelled`, `superseded`, `failed`, …). */
  reason: string;
  atMs: number;
  /** The ended fetch's `start_read` request id, when the error carried it. */
  requestId?: string | null;
};

const READ_FETCH_CODE = /^(read_fetch_[a-z0-9_]+)(?::|$)/;

/** The read-fetch code an `error` message opens with (`code: message`), or null. */
export function readFetchCode(message: string): string | null {
  return typeof message === 'string' ? (READ_FETCH_CODE.exec(message.trim())?.[1] ?? null) : null;
}

export function readEndedFrom(message: string, nowMs: number): ReadEnded | null {
  const code = readFetchCode(message)?.slice(0, MAX_LABEL_CHARS) ?? null;
  if (!code) return null;
  return { code, reason: code.slice('read_fetch_'.length), atMs: safeAtMs(nowMs) };
}

/** The structural `error` event: `message` always, the typed `code` /
 * `requestId` from a Client Core that carries them. */
export type WireErrorEvent = { message?: unknown; code?: unknown; requestId?: unknown };

function typedString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && !hasLoneSurrogate(value) ? value : null;
}

/** The error's code: the typed field first, else the `code: message` prefix
 * (an older frame). Only a code-shaped prefix (`snake_case` before `:`) counts. */
export function wireErrorCode(event: WireErrorEvent): string | null {
  if (!isPlainObj(event)) return null;
  const rawCode = ownField(event, 'code');
  if (typeof rawCode === 'string' && rawCode.length > 0) return typedString(rawCode);
  const message = safeText(ownField(event, 'message')).trim();
  return /^([a-z][a-z0-9_]*)(?::|$)/.exec(message)?.[1] ?? null;
}

/** The read that ended, from an `error` event: the typed `code` and
 * `requestId` when present, else the message's prefix (no request id). */
export function readEndedFromError(event: WireErrorEvent, nowMs: number): ReadEnded | null {
  if (!isPlainObj(event)) return null;
  const rawCode = ownField(event, 'code');
  if (typeof rawCode === 'string' && rawCode.length > 0) {
    const typed = typedString(rawCode);
    if (!typed || !/^read_fetch_[a-z0-9_]+$/.test(typed)) return null;
    const code = typed.slice(0, MAX_LABEL_CHARS);
    return {
      code,
      reason: code.slice('read_fetch_'.length),
      atMs: safeAtMs(nowMs),
      requestId: boundedId(ownField(event, 'requestId')),
    };
  }
  return readEndedFrom(safeText(ownField(event, 'message')), nowMs);
}

const READ_ENDED_COPY: Record<string, string> = {
  cancelled: 'Read cancelled.',
  superseded: 'Read replaced by a newer one.',
  failed: 'Read failed: the page did not load.',
  timeout: 'Read timed out.',
  provider_timeout: 'Read timed out.',
  quiet_hours: 'Read held for quiet hours.',
  quiet_hours_active: 'Read held for quiet hours.',
};

export function readEndedLine(ended: ReadEnded): string {
  const raw = ownOf(ended, 'reason');
  const reason = typeof raw === 'string' ? stripControls(raw).trim() : '';
  const clean = humanizeCode(reason);
  return readWord(READ_ENDED_COPY, reason, clean ? `Read ended: ${clean}.` : 'Read ended.');
}

export type DictationInsertOutcome = {
  refused?: { reason: string; expected?: string | null; actual?: string | null } | null;
};

const INSERT_REASON_COPY: Record<string, string> = {
  target_changed_app: 'the app in front changed',
  insert_failed: 'the insert failed',
  quiet_hours: 'quiet hours are active',
  quiet_hours_active: 'quiet hours are active',
  timeout: 'the insert timed out',
};

/** The insert's outcome line: typed, or refused with its reason (and, for a
 * moved target, the two bundle ids). */
export function dictationInsertLine(outcome: DictationInsertOutcome): string {
  const refused = ownOf(outcome, 'refused');
  if (!isPlainObj(refused)) return 'Inserted.';
  const reasonField = ownField(refused, 'reason');
  const rawReason = typeof reasonField === 'string' ? stripControls(reasonField).trim() : '';
  const why = readWord(INSERT_REASON_COPY, rawReason, humanizeCode(rawReason) || 'an unknown issue');
  const expected = cleanBounded(ownField(refused, 'expected'), MAX_APP_ID_CHARS);
  const actual = cleanBounded(ownField(refused, 'actual'), MAX_APP_ID_CHARS);
  const apps = expected && actual ? ` (${expected} → ${actual})` : '';
  return `Not typed: ${why}${apps}.`;
}

export type VoiceProgressKind = 'provider_wait' | 'tool_progress' | 'recovery' | 'quiet_hours';

export type VoiceProgressNotice = {
  kind: VoiceProgressKind;
  subject?: string | null;
  detail?: string | null;
  elapsedMs?: number | null;
  percent?: number | null;
  until?: string | null;
};

function formatWaitDuration(ms: unknown): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 1000) return null;
  const sec = Math.floor(Math.min(ms, MAX_WAIT_DURATION_MS) / 1000);
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`;
  }
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  return mins === 0 ? `${hrs}h` : `${hrs}h ${mins}m`;
}

function formatProgressPercent(pct: unknown): string | null {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return null;
  return `${Math.min(100, Math.max(0, Math.round(pct)))}%`;
}

function progressBase(kind: VoiceProgressKind, subject: string): string {
  if (kind === 'provider_wait') return subject ? `Waiting on ${subject}` : 'Waiting on provider';
  if (kind === 'tool_progress') return subject ? `Running ${subject}` : 'Running tool';
  if (kind === 'recovery') return subject ? `Recovering ${subject}` : 'Recovering connection';
  return '';
}

function progressMetrics(notice: object, kind: VoiceProgressKind): string {
  const parts: string[] = [];
  if (kind === 'tool_progress') {
    const pct = formatProgressPercent(ownField(notice, 'percent'));
    if (pct) parts.push(pct);
  }
  const dur = formatWaitDuration(ownField(notice, 'elapsedMs'));
  if (dur) parts.push(dur);
  return parts.join(', ');
}

function formatQuietHoursNotice(notice: object): string {
  const until = cleanBounded(ownField(notice, 'until'), 32);
  const detail = humanizeCode(safeText(ownField(notice, 'detail')), 80);
  const head = until ? `Quiet hours active until ${until}` : 'Quiet hours active';
  return cleanBounded(detail ? `${head}: ${detail}.` : `${head}; spoken replies are held.`, MAX_NOTICE_LINE);
}

/** Format a long-running wait, tool progress, recovery, or quiet-hours notice as calm plain English. */
export function formatVoiceProgressNotice(notice: VoiceProgressNotice): string {
  if (!isPlainObj(notice)) return '';
  const kind = ownField(notice, 'kind');
  if (kind === 'quiet_hours') return formatQuietHoursNotice(notice);
  if (kind !== 'provider_wait' && kind !== 'tool_progress' && kind !== 'recovery') return '';
  const base = progressBase(kind, humanizeCode(safeText(ownField(notice, 'subject')), 48));
  if (!base) return '';
  const metrics = progressMetrics(notice, kind);
  const detail = humanizeCode(safeText(ownField(notice, 'detail')), 80);
  const suffix = `${metrics ? ` (${metrics})` : ''}${detail ? `: ${detail}` : ''}.`;
  return cleanBounded(`${base}${suffix}`, MAX_NOTICE_LINE);
}

/** Where the open read stands (`reading_progress` with no `active: false`). */
export type ReadPosition = {
  /** The gateway's own sentence ("<title>, part 2 of 9, about 340 words left."). */
  position: string;
  wordsRemaining: number;
  /** `reading`, `paused` or `finished`. */
  state: string;
  atMs: number;
};

/** The plain line a skin shows, calmly and small, while the gateway's
 * recogniser loads (about 10 s after each gateway start). What is said meanwhile is kept and recognised when it is up. */
export const STT_WAKING_WORDS = 'Fox is waking up';

export type WireNotices = {
  sttFault: SttFault | null;
  /** `stt_loading` seen and not yet ended by `stt_ready`, `stt_error`, the recogniser's own words, another
   * session or a dropped connection; `sessionId` is the loading frame's, when it carried one. Absent from a state
   * built before it. */
  sttLoading?: { sessionId: string | null } | null;
  door: { tool: string; outcome: DoorOutcome; atMs: number } | null;
  readEnded: ReadEnded | null;
  /** The open read's position; absent from a state built before it. */
  reading?: ReadPosition | null;
  /** The `start_read` request ids this skin sent that the gateway has not yet
   * answered (`readRequested`). Empty for a skin with no read command: then
   * a `read_fetch_*` error is the session's read, whoever started it. */
  ownReads?: readonly string[];
  /** Long-running wait, tool progress, recovery, or quiet-hours notice. */
  progress?: (VoiceProgressNotice & { atMs: number }) | null;
};

export const initialWireNotices: WireNotices = { sttFault: null, door: null, readEnded: null };

type AnyEvent = {
  type: string;
  sessionId?: string | null;
  sttRecovered?: { session_id?: string | null };
  sttReady?: { session_id?: string | null };
  sttLoading?: { session_id?: string | null };
  sttError?: { reason: string; recoverable?: boolean; session_id?: string | null };
  tool?: unknown;
  ok?: unknown;
  code?: unknown;
  requestId?: unknown;
  message?: unknown;
  active?: unknown;
  position?: unknown;
  wordsRemaining?: unknown;
  state?: unknown;
  subject?: unknown;
  detail?: unknown;
  elapsedMs?: unknown;
  percent?: unknown;
  until?: unknown;
};

function clearingFrom(event: object): SttFaultClearing | null {
  const type = ownField(event, 'type');
  if (type === 'stt_recovered') {
    return { type: 'stt_recovered', sessionId: boundedId(ownOf(ownField(event, 'sttRecovered'), 'session_id')) };
  }
  if (type === 'user_transcript' || type === 'dictation_partial') return { type };
  if (type === 'session') return { type: 'session', sessionId: boundedId(ownField(event, 'sessionId')) };
  return null;
}

/** Whether `event` ends the recogniser's wait: `stt_ready` (the loading session's, or one with no id either way),
 * `stt_error`, the recogniser's own words (it is up), a different session or a dropped connection. */
function sttLoadingEndedBy(loading: { sessionId: string | null }, event: object): boolean {
  const loadingSession = boundedId(ownOf(loading, 'sessionId'));
  switch (ownField(event, 'type')) {
    case 'stt_ready': {
      const ready = boundedId(ownOf(ownField(event, 'sttReady'), 'session_id'));
      return ready === null || loadingSession === null || ready === loadingSession;
    }
    case 'stt_error':
    case 'user_transcript':
    case 'dictation_partial':
    case 'disconnected':
      return true;
    case 'session': {
      const next = boundedId(ownField(event, 'sessionId'));
      return next !== null && loadingSession !== null && next !== loadingSession;
    }
    default:
      return false;
  }
}

/** How many unanswered `start_read` ids a skin keeps (oldest dropped). */
export const OWN_READS_KEPT = 8;

const MAX_OWN_READS_SCAN = 1024;

function ownReadIds(state: unknown): string[] {
  const raw = ownOf(state, 'ownReads');
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const limit = Math.min(raw.length, MAX_OWN_READS_SCAN);
  for (let i = 0; i < limit; i += 1) {
    if (!Object.hasOwn(raw, i)) continue;
    const id = boundedId(raw[i]);
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Record a `start_read` this skin sent with `requestId`, so its
 * `read_fetch_*` answer is matched to it and another client's is not. */
export function readRequested(state: WireNotices, requestId: string): WireNotices {
  const base = isPlainObj(state) ? state : initialWireNotices;
  const id = boundedId(requestId);
  if (!id) return base;
  const own = ownReadIds(base).filter((item) => item !== id);
  return { ...base, ownReads: [...own, id].slice(-OWN_READS_KEPT) };
}

function withoutOwnRead(state: WireNotices, requestId: string | null | undefined): readonly string[] | undefined {
  const raw = ownOf(state, 'ownReads');
  if (!Array.isArray(raw)) return undefined;
  const id = boundedId(requestId);
  const ids = ownReadIds(state);
  if (!id || !ids.includes(id)) return ids;
  return ids.filter((item) => item !== id);
}

/** Whether a read that ended is this skin's read. With own reads on record, a
 * typed `requestId` must be one of them; an error without one (an older
 * frame) is taken as the session's. With none on record (a skin with no read
 * command), every `read_fetch_*` answers the session's one read. */
export function readEndedIsOwn(state: WireNotices, ended: ReadEnded): boolean {
  const own = ownReadIds(state);
  const id = boundedId(ownOf(ended, 'requestId'));
  if (own.length === 0 || !id) return true;
  return own.includes(id);
}

/** The position from a `reading_progress` event (the Client Core's camelCase
 * shape), or null for the inactive answer (`active: false`). */
export function readPositionFrom(
  event: { active?: unknown; position?: unknown; wordsRemaining?: unknown; state?: unknown },
  nowMs: number,
): ReadPosition | null {
  if (!isPlainObj(event) || ownField(event, 'active') === false) return null;
  const position = cleanBounded(ownField(event, 'position'), MAX_NOTICE_LINE);
  const wordsRemaining = finiteNonNegInt(ownField(event, 'wordsRemaining'));
  const state = cleanBounded(ownField(event, 'state'), 32) || 'reading';
  if (!position && wordsRemaining === 0) return null;
  return { position, wordsRemaining, state, atMs: safeAtMs(nowMs) };
}

/** The position line: the gateway's sentence ("Paused." before it while
 * paused), or the word count when the sentence is missing. */
export function readPositionLine(reading: ReadPosition): string {
  const pos = cleanBounded(ownOf(reading, 'position'), MAX_NOTICE_LINE);
  const words = finiteNonNegInt(ownOf(reading, 'wordsRemaining'));
  const sentence = pos || (words === 1 ? 'About 1 word left.' : `About ${words} words left.`);
  return ownOf(reading, 'state') === 'paused' ? `Paused. ${sentence}` : sentence;
}

function reduceReadError(state: WireNotices, event: AnyEvent, nowMs: number): WireNotices {
  const ended = readEndedFromError(event, nowMs);
  if (!ended || !readEndedIsOwn(state, ended)) return state;
  return { ...state, readEnded: ended, reading: null, ownReads: withoutOwnRead(state, ended.requestId) };
}

function reduceReadingProgress(state: WireNotices, event: AnyEvent, nowMs: number): WireNotices {
  const ownReads = withoutOwnRead(state, boundedId(ownField(event, 'requestId')));
  if (ownField(event, 'active') === false) return { ...state, reading: null, ownReads };
  const reading = readPositionFrom(event, nowMs);
  return { ...state, readEnded: null, reading, ownReads };
}

function reduceToolReceipt(state: WireNotices, event: AnyEvent, nowMs: number): WireNotices {
  const outcome = doorReceiptOutcome({ ok: ownField(event, 'ok') === true, code: typedString(ownField(event, 'code')) });
  const rawProgress = ownOf(state, 'progress');
  const progress = isPlainObj(rawProgress) && ownField(rawProgress, 'kind') === 'tool_progress' ? null : (isPlainObj(rawProgress) ? state.progress : undefined);
  return { ...state, door: { tool: cleanBounded(safeText(ownField(event, 'tool')), MAX_LABEL_CHARS), outcome, atMs: safeAtMs(nowMs) }, ...(progress !== undefined ? { progress } : {}) };
}

function reduceProgressEvent(state: WireNotices, kind: VoiceProgressKind, event: AnyEvent, nowMs: number): WireNotices {
  if (ownField(event, 'active') === false) return ownOf(state, 'progress') ? { ...state, progress: null } : state;
  const rawSubject =
    kind === 'tool_progress'
      ? (typedString(ownField(event, 'subject')) ?? typedString(ownField(event, 'tool')))
      : typedString(ownField(event, 'subject'));
  const subject = cleanBounded(rawSubject, MAX_LABEL_CHARS) || null;
  const detail = cleanBounded(ownField(event, 'detail'), MAX_REASON_CHARS) || null;
  const until = cleanBounded(ownField(event, 'until'), 32) || null;
  const rawElapsed = ownField(event, 'elapsedMs');
  const elapsedMs =
    typeof rawElapsed === 'number' && Number.isFinite(rawElapsed)
      ? Math.min(MAX_WAIT_DURATION_MS, Math.max(0, rawElapsed))
      : null;
  const rawPercent = ownField(event, 'percent');
  const percent =
    typeof rawPercent === 'number' && Number.isFinite(rawPercent)
      ? Math.min(100, Math.max(0, rawPercent))
      : null;
  return {
    ...state,
    progress: {
      kind,
      subject,
      detail,
      elapsedMs,
      percent,
      until,
      atMs: safeAtMs(nowMs),
    },
  };
}

function reduceSttError(state: WireNotices, event: AnyEvent, nowMs: number): WireNotices {
  const body = ownField(event, 'sttError');
  if (!isPlainObj(body)) return state;
  return {
    ...state,
    sttFault: sttFaultFrom(
      {
        reason: safeText(ownField(body, 'reason')),
        recoverable: ownField(body, 'recoverable') === true,
        session_id: boundedId(ownField(body, 'session_id')),
      },
      nowMs,
    ),
  };
}

function reduceDefaultWireNotice(state: WireNotices, event: AnyEvent): WireNotices {
  const clearing = clearingFrom(event);
  const rawFault = ownOf(state, 'sttFault');
  const clearFault = Boolean(clearing && isPlainObj(rawFault) && sttFaultClearedBy(state.sttFault, clearing));
  const eventType = ownField(event, 'type');
  const rawProgress = ownOf(state, 'progress');
  const clearRecovery =
    isPlainObj(rawProgress) &&
    ownField(rawProgress, 'kind') === 'recovery' &&
    (eventType === 'stt_recovered' || eventType === 'stt_ready');
  if (!clearFault && !clearRecovery) return state;
  return {
    ...state,
    ...(clearFault ? { sttFault: null } : {}),
    ...(clearRecovery ? { progress: null } : {}),
  };
}

function reduceOtherWireNotice(state: WireNotices, event: AnyEvent, nowMs: number): WireNotices {
  const eventType = ownField(event, 'type');
  switch (eventType) {
    case 'stt_error':
      return reduceSttError(state, event, nowMs);
    case 'tool_receipt':
      return reduceToolReceipt(state, event, nowMs);
    case 'read_requested':
      return readRequested(state, safeText(ownField(event, 'requestId')));
    case 'error':
      return reduceReadError(state, event, nowMs);
    case 'reading_progress':
      return reduceReadingProgress(state, event, nowMs);
    case 'provider_wait':
    case 'tool_progress':
    case 'recovery':
    case 'quiet_hours':
      return reduceProgressEvent(state, eventType, event, nowMs);
    case 'disconnected':
      return { ...state, door: null, readEnded: null, reading: null, ownReads: [], progress: null };
    default:
      return reduceDefaultWireNotice(state, event);
  }
}

/** The notices after one Client Core event (its `VoiceClientEvent` shape), or
 * a skin's own `{type: 'read_requested', requestId}` (see `readRequested`). */
export function reduceWireNotices<E extends AnyEvent>(state: WireNotices, event: E, nowMs: number): WireNotices {
  const base = isPlainObj(state) ? state : initialWireNotices;
  if (!isPlainObj(event)) return base;
  const rawFault = ownOf(base, 'sttFault');
  const rawLoading = ownOf(base, 'sttLoading');
  if (ownField(event, 'type') === 'stt_loading') {
    const sessionId = boundedId(ownOf(ownField(event, 'sttLoading'), 'session_id'));
    const clearFault = isPlainObj(rawFault) && sttFaultClearedBy(base.sttFault, { type: 'session', sessionId });
    return { ...base, sttLoading: { sessionId }, ...(clearFault ? { sttFault: null } : {}) };
  }
  const next = isPlainObj(rawLoading) && base.sttLoading && sttLoadingEndedBy(base.sttLoading, event) ? { ...base, sttLoading: null } : base;
  return reduceOtherWireNotice(next, event, nowMs);
}

export type WireNoticeReading = {
  /** The STT fault banner, while the fault holds. */
  sttBanner: string | null;
  /** The mic's refusal reason under a recoverable fault. */
  micReason: string | null;
  /** The last door receipt's word, for the hold. */
  door: { tool: string; outcome: DoorOutcome; word: string } | null;
  /** The ended read's line, for the hold. */
  read: string | null;
  /** The open read's position line, never beside `read`; a finished read's
   * line lapses after the hold. Absent from a reading built before it. */
  position?: ReadPositionReading | null;
  /** "Fox is waking up" while the gateway's recogniser loads; `null` (or absent from a reading built before it)
   * otherwise. A calm status line, never an error: the mic and typed turns work, and what is said is kept. */
  waking?: string | null;
  /** Calm plain-English line for provider-wait, tool-progress, recovery, or quiet-hours state. */
  progress?: string | null;
};

export type ReadPositionReading = { line: string; wordsRemaining: number; state: string };

export function readWireNotices(state: WireNotices, nowMs: number, skin?: string): WireNoticeReading {
  const fresh = (atMs: unknown) =>
    typeof nowMs === 'number' && Number.isFinite(nowMs) && typeof atMs === 'number' && Number.isFinite(atMs) && nowMs - atMs < WIRE_NOTICE_HOLD_MS;
  const sttFault = isPlainObj(ownOf(state, 'sttFault')) ? state.sttFault : null;
  const door = isPlainObj(ownOf(state, 'door')) ? state.door : null;
  const readEnded = isPlainObj(ownOf(state, 'readEnded')) ? state.readEnded : null;
  const reading = isPlainObj(ownOf(state, 'reading')) ? state.reading : null;
  const sttLoading = isPlainObj(ownOf(state, 'sttLoading')) ? state.sttLoading : null;
  const progress = isPlainObj(ownOf(state, 'progress')) ? state.progress : null;
  const read = readEnded && fresh(ownOf(readEnded, 'atMs')) ? readEndedLine(readEnded) : null;
  const readingState = reading ? cleanBounded(ownOf(reading, 'state'), 32) || 'reading' : '';
  const position =
    !read && reading && (readingState !== 'finished' || fresh(ownOf(reading, 'atMs')))
      ? { line: readPositionLine(reading), wordsRemaining: finiteNonNegInt(ownOf(reading, 'wordsRemaining')), state: readingState }
      : null;
  const doorOutcomeKey: DoorOutcome = door ? knownWord(DOOR_WORD, ownOf(door, 'outcome')) ?? 'failed' : 'failed';
  return {
    sttBanner: sttFault ? sttFaultBanner(sttFault, skin) : null,
    micReason: sttFaultMicReason(sttFault),
    door: door && fresh(ownOf(door, 'atMs'))
      ? { tool: cleanBounded(ownOf(door, 'tool'), MAX_LABEL_CHARS), outcome: doorOutcomeKey, word: DOOR_WORD[doorOutcomeKey] }
      : null,
    read,
    position,
    waking: sttLoading ? STT_WAKING_WORDS : null,
    progress: progress ? formatVoiceProgressNotice(progress) || null : null,
  };
}

export function nextWireNoticeExpiryMs(state: WireNotices, nowMs: number): number | null {
  if (!isPlainObj(state) || typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return null;
  let earliest: number | null = null;
  const consider = (atMs: unknown) => {
    if (typeof atMs !== 'number' || !Number.isFinite(atMs)) return;
    const expiry = atMs + WIRE_NOTICE_HOLD_MS;
    if (!Number.isFinite(expiry) || expiry <= nowMs) return;
    if (earliest === null || expiry < earliest) earliest = expiry;
  };
  const door = ownField(state, 'door');
  if (isPlainObj(door)) consider(ownField(door, 'atMs'));
  const readEnded = ownField(state, 'readEnded');
  const readEndedAt = isPlainObj(readEnded) ? ownField(readEnded, 'atMs') : undefined;
  const readActive =
    typeof readEndedAt === 'number' &&
    Number.isFinite(readEndedAt) &&
    nowMs - readEndedAt < WIRE_NOTICE_HOLD_MS;
  if (typeof readEndedAt === 'number') consider(readEndedAt);
  const reading = ownField(state, 'reading');
  if (!readActive && isPlainObj(reading) && cleanBounded(ownField(reading, 'state'), 32) === 'finished') consider(ownField(reading, 'atMs'));
  return earliest;
}

export function boundedExpiryDelayMs(
  expiryMs: number | null,
  nowMs: number,
  maxDelayMs = MAX_WIRE_NOTICE_TIMER_MS,
): number | null {
  if (expiryMs === null || !Number.isFinite(expiryMs) || !Number.isFinite(nowMs)) return null;
  if (expiryMs <= nowMs) return null;
  const ceiling =
    Number.isFinite(maxDelayMs) && maxDelayMs >= 1 ? Math.floor(maxDelayMs) : MAX_WIRE_NOTICE_TIMER_MS;
  const remaining = expiryMs - nowMs;
  if (!Number.isFinite(remaining) || remaining >= ceiling) return ceiling;
  return Math.max(1, Math.ceil(remaining));
}

export type BoundedExpiryClock = Readonly<{
  now: () => number;
  schedule: (fn: () => void, ms: number) => () => void;
}>;

export type BoundedExpiryController = Readonly<{
  sync: (expiryMs: number | null, nowMs?: number) => void;
  clear: () => void;
  dispose: () => void;
}>;

const DEFAULT_BOUNDED_EXPIRY_CLOCK: BoundedExpiryClock = {
  now: () => safeWallNowMs(undefined, Number.NaN),
  schedule: scheduleDefaultTimeout,
};

export function createBoundedExpiryController(
  onExpire: () => void,
  clock: BoundedExpiryClock = DEFAULT_BOUNDED_EXPIRY_CLOCK,
  maxDelayMs = MAX_WIRE_NOTICE_TIMER_MS,
): BoundedExpiryController {
  let cancelTimer: (() => void) | null = null;
  let targetExpiryMs: number | null = null;
  let seq = 0;
  let disposed = false;

  const clear = () => {
    seq = seq >= Number.MAX_SAFE_INTEGER ? 1 : seq + 1;
    const cancel = cancelTimer;
    cancelTimer = null;
    targetExpiryMs = null;
    cancel?.();
  };

  return {
    sync: (expiryMs, nowMs) => {
      if (disposed || typeof onExpire !== 'function' || !clock || typeof clock.schedule !== 'function') {
        clear();
        return;
      }
      const currentMs = nowMs === undefined ? (typeof clock.now === 'function' ? clock.now() : Number.NaN) : nowMs;
      const delayMs = boundedExpiryDelayMs(expiryMs, currentMs, maxDelayMs);
      if (expiryMs === null || delayMs === null) {
        clear();
        return;
      }
      if (cancelTimer !== null && targetExpiryMs === expiryMs) return;
      clear();
      const armSeq = seq;
      let fired = false;
      targetExpiryMs = expiryMs;
      const cancel = clock.schedule(() => {
        fired = true;
        if (disposed || seq !== armSeq) return;
        cancelTimer = null;
        targetExpiryMs = null;
        onExpire();
      }, delayMs);
      if (!fired && !disposed && seq === armSeq && targetExpiryMs === expiryMs && typeof cancel === 'function') {
        cancelTimer = cancel;
      }
    },
    clear,
    dispose: () => {
      disposed = true;
      clear();
    },
  };
}

/** The door's word from the Client Core's tool activity (`ToolActivityState`,
 * structural): its typed `code` on a refused receipt, while the error holds.
 * A brain tool's error carries no code and gives no door word. */
export function doorFromToolActivity(
  activity: { activity?: string | null; outcome: string | null; errorUntil: number; code?: string | null },
  nowMs: number,
): WireNoticeReading['door'] {
  if (!isPlainObj(activity) || ownField(activity, 'outcome') !== 'error') return null;
  const code = typedString(ownField(activity, 'code'));
  const errorUntil = ownField(activity, 'errorUntil');
  if (!code || typeof nowMs !== 'number' || !Number.isFinite(nowMs) || typeof errorUntil !== 'number' || !Number.isFinite(errorUntil) || nowMs >= errorUntil) {
    return null;
  }
  const outcome = doorReceiptOutcome({ ok: false, code });
  return { tool: cleanBounded(ownField(activity, 'activity'), MAX_LABEL_CHARS), outcome, word: doorOutcomeWord(outcome) };
}

/** Whether a gateway `error` is a wire notice rather than a session error:
 * the STT fault's untyped twin, or a read that ended. A skin keeps its phase
 * and its error line for these. Takes the message (an older frame) or the
 * event, whose typed `code` is read first. */
export function isWireNoticeError(error: string | WireErrorEvent): boolean {
  if (!error) return false;
  if (typeof error === 'string') return isSttErrorMessage(error) || readFetchCode(error) !== null;
  if (!isPlainObj(error)) return false;
  const rawCode = ownField(error, 'code');
  if (typeof rawCode === 'string' && rawCode.length > 0) {
    const typed = typedString(rawCode);
    return typed !== null && (typed === 'stt_error' || /^read_fetch_[a-z0-9_]+$/.test(typed));
  }
  return isWireNoticeError(safeText(ownField(error, 'message')));
}

export type VoiceChromeBannerSlot = 'none' | 'waking' | 'error';

export type VoiceChromePriorityInput = {
  session: VoiceSessionPhase;
  capabilities?: Partial<Pick<VoiceChrome['capabilities'], 'dictation'>> | null;
  error?: VoiceChrome['error'] | null;
};

export type VoiceChromeNoticePriority = {
  bannerSlot: VoiceChromeBannerSlot;
  bannerText: string | null;
  sttBanner: string | null;
  waking: string | null;
  micCtaEnabled: boolean;
  micReason: string | null;
};

const VALID_VOICE_SESSIONS: Record<VoiceSessionPhase, true> = {
  idle: true,
  connecting: true,
  listening: true,
  armed: true,
  thinking: true,
  speaking: true,
  interrupted: true,
  error: true,
};

function resolveChromeSession(chrome: object | null): VoiceSessionPhase {
  return knownWord(VALID_VOICE_SESSIONS, chrome ? ownField(chrome, 'session') : undefined) ?? 'error';
}

function resolveBannerSlot(
  session: VoiceSessionPhase,
  rawSttBanner: string | null,
  rawWaking: string | null,
  sessionError: string | null,
): Pick<VoiceChromeNoticePriority, 'bannerSlot' | 'bannerText' | 'sttBanner' | 'waking'> {
  if (session === 'error' || rawSttBanner !== null) {
    return { bannerSlot: 'error', bannerText: rawSttBanner ?? sessionError, sttBanner: rawSttBanner, waking: null };
  }
  if (rawWaking !== null) {
    return { bannerSlot: 'waking', bannerText: rawWaking, sttBanner: null, waking: rawWaking };
  }
  return { bannerSlot: 'none', bannerText: null, sttBanner: null, waking: null };
}

export function resolveVoiceChromeNotices(
  chrome: VoiceChromePriorityInput,
  reading?: Pick<WireNoticeReading, 'sttBanner' | 'micReason' | 'waking'> | null,
): VoiceChromeNoticePriority {
  const safeChrome = isPlainObj(chrome) ? chrome : null;
  const session = resolveChromeSession(safeChrome);
  const safeReading = isPlainObj(reading) ? reading : null;
  const rawSttBanner = cleanBounded(ownOf(safeReading, 'sttBanner'), 300) || null;
  const rawWaking = cleanBounded(ownOf(safeReading, 'waking'), MAX_NOTICE_LINE) || null;
  const micReason = cleanBounded(ownOf(safeReading, 'micReason'), MAX_NOTICE_LINE) || null;
  const sessionError =
    session === 'error' ? cleanBounded(ownOf(ownOf(safeChrome, 'error'), 'message'), 300) || null : null;
  const banner = resolveBannerSlot(session, rawSttBanner, rawWaking, sessionError);
  const micCtaEnabled =
    ownOf(ownOf(safeChrome, 'capabilities'), 'dictation') === true &&
    session !== 'error' &&
    session !== 'connecting' &&
    rawSttBanner === null &&
    micReason === null;

  return { ...banner, micCtaEnabled, micReason };
}
