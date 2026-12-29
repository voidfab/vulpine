/**
 * Voice chrome view-model. Protocol owns semantic interaction phases;
 * connecting/error are local presentation. Presentation is a separate enum:
 * armed/interrupted stay on session and render as listening.
 */

import type { InteractionPhase } from '@voidfab/vulpine-protocol';
import { isPlainObj, ownField } from './panels/format';
import { stripLoneSurrogates } from './sanitizeText';
import { knownWord } from './words';

export type VoiceSessionPhase = InteractionPhase | 'connecting' | 'error';

export type VoicePresentationPhase = 'idle' | 'listening' | 'thinking' | 'speaking' | 'asleep';

export type ReducedMotionMode = 'system' | 'always' | 'never';

export type VoiceChromeEndedReason = 'finished' | 'cancelled' | 'error';

export type VoiceChromeCapabilities = {
  speech: boolean;
  dictation: boolean;
  voice: boolean;
};

export function capabilitiesFromPcm(input: {
  inputPcm?: boolean;
  outputPcm?: boolean;
}): VoiceChromeCapabilities {
  const dictation = isPlainObj(input) && ownField(input, 'inputPcm') === true;
  const speech = isPlainObj(input) && ownField(input, 'outputPcm') === true;
  return {
    speech,
    dictation,
    voice: speech && dictation,
  };
}

export type VoiceChromeError = {
  code?: string;
  message: string;
};

export type VoiceChromeInput = {
  session: VoiceSessionPhase;
  inputLevel?: number;
  outputLevel?: number;
  error?: VoiceChromeError | null;
  reducedMotion?: ReducedMotionMode;
  prefersReducedMotion?: boolean;
  asleep?: boolean;
  capabilities?: Partial<VoiceChromeCapabilities>;
  endedReason?: VoiceChromeEndedReason | null;
};

export type VoiceChrome = {
  presentation: VoicePresentationPhase;
  session: VoiceSessionPhase;
  inputLevel: number;
  outputLevel: number;
  effectiveLevel: number;
  error: VoiceChromeError | null;
  reducedMotion: ReducedMotionMode;
  reducedMotionActive: boolean;
  capabilities: VoiceChromeCapabilities;
  endedReason: VoiceChromeEndedReason | null;
};

const SESSION_PRESENTATION: Record<VoiceSessionPhase, { presentation: VoicePresentationPhase; live: boolean }> = {
  idle: { presentation: 'idle', live: false },
  connecting: { presentation: 'idle', live: true },
  listening: { presentation: 'listening', live: true },
  armed: { presentation: 'listening', live: true },
  thinking: { presentation: 'thinking', live: true },
  speaking: { presentation: 'speaking', live: true },
  interrupted: { presentation: 'listening', live: true },
  error: { presentation: 'idle', live: false },
};

const VALID_REDUCED_MOTION: Record<ReducedMotionMode, true> = {
  system: true,
  always: true,
  never: true,
};

const VALID_ENDED_REASON: Record<VoiceChromeEndedReason, true> = {
  finished: true,
  cancelled: true,
  error: true,
};

export function clampUnit(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function reducedMotionActive(
  mode: ReducedMotionMode,
  prefersReducedMotion: boolean,
): boolean {
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  return prefersReducedMotion === true;
}

export function presentationFor(
  session: VoiceSessionPhase,
  asleep: boolean,
): VoicePresentationPhase {
  const phase = knownWord(SESSION_PRESENTATION, session);
  if (phase === null) throw new Error('Unsupported voice phase');
  if (phase === 'idle' && asleep === true) return 'asleep';
  return SESSION_PRESENTATION[phase].presentation;
}

function sanitizeChromeError(raw: unknown): VoiceChromeError | null {
  if (!isPlainObj(raw)) return null;
  const message = ownField(raw, 'message');
  if (typeof message !== 'string') return null;
  const code = ownField(raw, 'code');
  return typeof code === 'string'
    ? { code: stripLoneSurrogates(code), message: stripLoneSurrogates(message) }
    : { message: stripLoneSurrogates(message) };
}

export function deriveVoiceChrome(input: VoiceChromeInput): VoiceChrome {
  const session = knownWord(SESSION_PRESENTATION, isPlainObj(input) ? ownField(input, 'session') : undefined);
  if (session === null || !isPlainObj(input)) throw new Error('Unsupported voice phase');
  const reducedMotion = knownWord(VALID_REDUCED_MOTION, ownField(input, 'reducedMotion')) ?? 'system';
  const motionActive = reducedMotionActive(reducedMotion, ownField(input, 'prefersReducedMotion') === true);
  const rawInputLevel = ownField(input, 'inputLevel');
  const rawOutputLevel = ownField(input, 'outputLevel');
  const inputLevel = motionActive ? 0 : clampUnit(typeof rawInputLevel === 'number' ? rawInputLevel : undefined);
  const outputLevel = motionActive ? 0 : clampUnit(typeof rawOutputLevel === 'number' ? rawOutputLevel : undefined);
  const presentation = presentationFor(session, ownField(input, 'asleep') === true);
  const effectiveLevel =
    presentation === 'listening' ? inputLevel : presentation === 'speaking' ? outputLevel : 0;
  const live = SESSION_PRESENTATION[session].live;
  const endedReason = live
    ? null
    : session === 'error'
      ? 'error'
      : knownWord(VALID_ENDED_REASON, ownField(input, 'endedReason'));
  const rawCaps = ownField(input, 'capabilities');
  const caps = isPlainObj(rawCaps) ? rawCaps : null;

  return {
    presentation,
    session,
    inputLevel,
    outputLevel,
    effectiveLevel,
    error: sanitizeChromeError(ownField(input, 'error')),
    reducedMotion,
    reducedMotionActive: motionActive,
    capabilities: {
      speech: caps !== null && ownField(caps, 'speech') === true,
      dictation: caps !== null && ownField(caps, 'dictation') === true,
      voice: caps !== null && ownField(caps, 'voice') === true,
    },
    endedReason,
  };
}

export {
  describeVoiceChrome,
  phaseLedMode,
  type PhaseLedMode,
  type VoiceChromeRow,
  type VoiceChromeRowId,
} from './describe';

export {
  MAX_WIRE_NOTICE_TIMER_MS,
  OWN_READS_KEPT,
  WIRE_NOTICE_HOLD_MS,
  boundedExpiryDelayMs,
  createBoundedExpiryController,
  dictationInsertLine,
  type BoundedExpiryClock,
  type BoundedExpiryController,
  doorFromToolActivity,
  formatVoiceProgressNotice,
  readEndedFromError,
  readEndedIsOwn,
  readPositionFrom,
  readPositionLine,
  readRequested,
  wireErrorCode,
  type ReadPosition,
  type ReadPositionReading,
  type VoiceProgressKind,
  type VoiceProgressNotice,
  type WireErrorEvent,
  doorOutcomeWord,
  doorReceiptOutcome,
  initialWireNotices,
  isSttErrorMessage,
  isWireNoticeError,
  nextWireNoticeExpiryMs,
  readEndedFrom,
  readEndedLine,
  readFetchCode,
  readWireNotices,
  reduceWireNotices,
  resolveVoiceChromeNotices,
  sttFaultBanner,
  sttFaultClearedBy,
  sttFaultFrom,
  sttFaultMicReason,
  sttReasonPhrase,
  STT_WAKING_WORDS,
  type DictationInsertOutcome,
  type DoorOutcome,
  type ReadEnded,
  type SttFault,
  type SttFaultClearing,
  type VoiceChromeBannerSlot,
  type VoiceChromeNoticePriority,
  type VoiceChromePriorityInput,
  type WireNoticeReading,
  type WireNotices,
} from './wireNotices';

// The panel kit's view-model (`card.v1`): ./panels
export * from './panels';

// "a word this build does not know", the one lookup every reader of a gateway word uses
export { isWordShape, knownWord, NOT_UNDERSTOOD, readWord } from './words';
export {
  NOTHING_SENT_YET,
  nextWriteStep,
  planWords,
  refusedReceipt,
  WRITE_IDLE,
  writeOpen,
  type WriteEvent,
  type WritePlan,
  type WriteReceipt,
  type WriteStep,
} from './writeConfirm';

// The ask-back dialogs answered by tap or key (lifted from the TUI): ./dialogs
export {
  askAnswerText,
  askButtons,
  askItems,
  askMethod,
  MAX_ASK_CHARS,
  MAX_ASK_ITEMS,
  type AskButton,
  type AskChoice,
  type AskDialog,
  type AskMethod,
  type AskTextOptions,
} from './dialogs';

export {
  cleanBounded,
  hasLoneSurrogate,
  hasUnsafeControl,
  stripControls,
  type StripControlsOptions,
} from './sanitizeText';

export {
  effectiveLinkClockMs,
  initialLinkClockAnchor,
  reconcileLinkClockAnchor,
  type LinkClockAnchor,
} from './linkClock';

export {
  createRelativeTimeoutController,
  scheduleDefaultTimeout,
  type RelativeTimeoutClock,
  type RelativeTimeoutController,
} from './relativeTimeout';

export { safeMonoNowMs, safeWallNowMs } from './safeClock';
