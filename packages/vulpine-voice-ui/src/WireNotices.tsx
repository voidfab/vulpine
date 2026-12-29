import {
  dictationInsertLine,
  formatVoiceProgressNotice,
  resolveVoiceChromeNotices,
  type DictationInsertOutcome,
  type DoorOutcome,
  type VoiceChromePriorityInput,
  type VoiceProgressKind,
  type VoiceProgressNotice,
  type WireNoticeReading,
} from '@voidfab/vulpine-voice-ui-state';
import { cleanUiText, ownProp } from './textSanitize';

/**
 * The shared chrome for the week's
 * wire — the STT fault banner, the door receipt's word, a read that ended,
 * progress/recovery/quiet-hours notices, and the dictation insert's outcome.
 * The words come from the view-model in `@voidfab/vulpine-voice-ui-state`;
 * a skin places and styles them.
 */

const RAW_SNAKE_RE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;

const PROGRESS_META: Readonly<Record<VoiceProgressKind, { label: string; token: string }>> = Object.freeze({
  provider_wait: { label: 'Provider wait status', token: 'provider-wait' },
  tool_progress: { label: 'Tool progress status', token: 'tool-progress' },
  recovery: { label: 'Recovery status', token: 'recovery' },
  quiet_hours: { label: 'Quiet hours status', token: 'quiet-hours' },
});

function isVoiceProgressKind(value: unknown): value is VoiceProgressKind {
  return typeof value === 'string' && Object.hasOwn(PROGRESS_META, value);
}

function normalizeDoorOutcome(value: unknown): DoorOutcome {
  switch (value) {
    case 'done':
    case 'busy':
    case 'timeout':
    case 'quiet':
    case 'failed':
      return value;
    default:
      return 'failed';
  }
}

function normalizeReadingState(value: unknown): 'reading' | 'paused' | 'finished' {
  switch (value) {
    case 'reading':
    case 'paused':
    case 'finished':
      return value;
    default:
      return 'reading';
  }
}

function humanizeInlineCodes(text: string): string {
  return text.replace(RAW_SNAKE_RE, (match) => match.replace(/_/g, ' '));
}

function finiteNonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(value));
}

export type SttFaultBannerProps = {
  reading: Pick<WireNoticeReading, 'sttBanner' | 'micReason' | 'waking'>;
  chrome?: VoiceChromePriorityInput | null;
  className?: string;
};

/** The fault banner while it holds; nothing once it clears. */
export function SttFaultBanner({ reading, chrome, className }: SttFaultBannerProps) {
  const resolved = resolveVoiceChromeNotices(chrome ?? { session: 'idle' }, reading);
  const rawBanner = ownProp(reading, 'sttBanner');
  const rawNonEmpty = typeof rawBanner === 'string' && rawBanner.length > 0;
  const text = resolved.sttBanner
    ? cleanUiText(resolved.sttBanner, 300) || 'Speech recognition fault.'
    : rawNonEmpty
      ? 'Speech recognition fault.'
      : '';
  if (!text) return null;
  return (
    <p
      className={className}
      data-chrome="stt-fault"
      data-banner-slot="error"
      data-recoverable={resolved.micReason ? 'true' : 'false'}
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
    >
      {text}
    </p>
  );
}

function isNonArrayObject(value: unknown): value is object {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The door receipt as `<tool>: <word>`; `busy` reads busy, not failed. */
export function doorNoticeText(door: WireNoticeReading['door'], toolWord?: string | null): string {
  if (!isNonArrayObject(door)) return '';
  const name = cleanUiText(toolWord, 64) || cleanUiText(ownProp(door, 'tool'), 64) || 'tool';
  const word = cleanUiText(ownProp(door, 'word'), 64) || 'failed';
  return `${name}: ${word}`;
}

export function voiceProgressLabel(kind?: VoiceProgressKind | null): string {
  if (typeof kind === 'string' && Object.hasOwn(PROGRESS_META, kind)) {
    return PROGRESS_META[kind].label;
  }
  return 'Voice progress status';
}

export function voiceProgressText(
  notice?: VoiceProgressNotice | null,
  reading?: Pick<WireNoticeReading, 'progress'> | null,
): string {
  if (isNonArrayObject(notice)) {
    const kind = ownProp(notice, 'kind');
    if (typeof kind !== 'string' || !Object.hasOwn(PROGRESS_META, kind)) return '';
    return humanizeInlineCodes(cleanUiText(formatVoiceProgressNotice(notice), 200));
  }
  return humanizeInlineCodes(cleanUiText(ownProp(reading, 'progress'), 200));
}

export type VoiceProgressLineProps = {
  notice?: VoiceProgressNotice | null;
  reading?: Pick<WireNoticeReading, 'progress'> | null;
  className?: string;
};

export function VoiceProgressLine({ notice, reading, className }: VoiceProgressLineProps) {
  const kind = ownProp(notice, 'kind');
  const meta = isVoiceProgressKind(kind) ? PROGRESS_META[kind] : null;
  const text = voiceProgressText(notice, reading);
  if (!text) return null;
  const label = meta ? meta.label : 'Voice progress status';
  return (
    <span
      className={className}
      data-chrome="voice-progress"
      data-progress-kind={meta?.token}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label={`${label}: ${text}`}
    >
      {text}
    </span>
  );
}

export type WireNoticeLineProps = {
  reading: WireNoticeReading;
  chrome?: VoiceChromePriorityInput | null;
  /** The skin's word for the tool (its activity vocabulary), else the tool's name. */
  toolWord?: string | null;
  className?: string;
};

/** The transient line: an ended read outranks the door's word, which outranks progress, which outranks waking (error > waking > none). */
export function wireNoticeText(
  reading: WireNoticeReading,
  toolWord?: string | null,
  chrome?: VoiceChromePriorityInput | null,
): string {
  const read = ownProp(reading, 'read');
  if (read) return cleanUiText(read, 200) || 'Read notice.';
  const door = ownProp(reading, 'door');
  if (isNonArrayObject(door)) {
    // SAFETY: doorNoticeText inspects own fields defensively at runtime.
    return doorNoticeText(door as WireNoticeReading['door'], toolWord);
  }
  const progress = voiceProgressText(null, reading);
  if (progress) return progress;
  const resolved = resolveVoiceChromeNotices(chrome ?? { session: 'idle' }, reading);
  return resolved.waking ? cleanUiText(resolved.waking, 200) : '';
}

export function WireNoticeLine({ reading, chrome, toolWord, className }: WireNoticeLineProps) {
  const text = wireNoticeText(reading, toolWord, chrome);
  if (!text) return null;
  const read = ownProp(reading, 'read');
  const door = ownProp(reading, 'door');
  const noticeKind = read
    ? 'read'
    : isNonArrayObject(door)
      ? 'door'
      : voiceProgressText(null, reading)
        ? 'progress'
        : 'waking';
  return (
    <span
      className={className}
      data-chrome="wire-notice"
      data-notice={noticeKind}
      data-outcome={noticeKind === 'door' ? normalizeDoorOutcome(ownProp(door, 'outcome')) : undefined}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {text}
    </span>
  );
}

export type ReadingPositionLineProps = {
  reading: Pick<WireNoticeReading, 'read' | 'position'>;
  className?: string;
};

/** The open read's position line, or '' while a read that ended has the
 * notice line (the two never show together) or no read is open. */
export function readingPositionText(reading: Pick<WireNoticeReading, 'read' | 'position'>): string {
  const read = ownProp(reading, 'read');
  const position = ownProp(reading, 'position');
  if (read || !isNonArrayObject(position)) return '';
  return cleanUiText(ownProp(position, 'line'), 200);
}

/** Where the open read stands (`reading_progress`): the gateway's sentence,
 * with the words left and the read's state as data for a skin's styling.
 * The inactive answer (`active: false`) takes it down. */
export function ReadingPositionLine({ reading, className }: ReadingPositionLineProps) {
  const text = readingPositionText(reading);
  const position = ownProp(reading, 'position');
  if (!text || !isNonArrayObject(position)) return null;
  const state = normalizeReadingState(ownProp(position, 'state'));
  return (
    <span
      className={className}
      data-chrome="reading-position"
      data-state={state}
      data-words-remaining={finiteNonNegInt(ownProp(position, 'wordsRemaining'))}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {text}
    </span>
  );
}

export type DictationInsertNoticeProps = {
  outcome: DictationInsertOutcome;
  className?: string;
};

/** The insert's outcome, for a skin that types dictation into another app. */
export function DictationInsertNotice({ outcome, className }: DictationInsertNoticeProps) {
  const refused = ownProp(outcome, 'refused') ?? null;
  const refusedReason =
    isNonArrayObject(refused) ? cleanUiText(ownProp(refused, 'reason'), 64) || undefined : undefined;
  return (
    <span
      className={className}
      data-chrome="dictation-insert"
      data-refused={refusedReason}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {cleanUiText(dictationInsertLine(outcome), 310)}
    </span>
  );
}
