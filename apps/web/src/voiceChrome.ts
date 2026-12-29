import {
  capabilitiesFromPcm,
  deriveVoiceChrome,
  resolveVoiceChromeNotices,
  type VoiceChrome,
  type VoiceChromeError,
  type VoiceChromeNoticePriority,
  type VoiceChromePriorityInput,
  type VoicePresentationPhase,
  type VoiceSessionPhase,
  type WireNoticeReading,
} from '@voidfab/vulpine-voice-ui-state';
import {
  agentRuntimeStatus,
  clientTransportStatus,
  phaseLedMode,
} from '@voidfab/vulpine-voice-ui';
import { cleanDisplayText } from './displaySanitize';
import { micRetryable, talkBlocked } from './session/actionGate';

export { phaseLedMode };
export const clientTransportFromVigil = clientTransportStatus;
export const agentRuntimeFromVigil = agentRuntimeStatus;

export type { VoiceChrome, VoicePresentationPhase, VoiceSessionPhase };

function finiteLevel(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(1, Math.max(0, value));
}

export function vigilVoiceChrome(input: {
  session: VoiceSessionPhase;
  inputLevel?: number;
  outputLevel?: number;
  error?: VoiceChromeError | null;
  prefersReducedMotion?: boolean;
}): VoiceChrome {
  return deriveVoiceChrome({
    session: input.session,
    inputLevel: finiteLevel(input.inputLevel),
    outputLevel: finiteLevel(input.outputLevel),
    error: input.error,
    reducedMotion: 'system',
    prefersReducedMotion: input.prefersReducedMotion === true,
    capabilities: capabilitiesFromPcm({ inputPcm: true, outputPcm: true }),
  });
}

export function vigilPortraitActivity(presentation: VoicePresentationPhase): {
  support: boolean;
  operator: boolean;
} {
  return {
    support: presentation === 'speaking',
    operator: presentation === 'listening',
  };
}

export type VigilWireNoticeSlice = Pick<WireNoticeReading, 'sttBanner' | 'micReason' | 'waking'>;

function cleanOptionalText(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value) return null;
  const cleaned = cleanDisplayText(value);
  return cleaned || null;
}

function cleanWireSlice(wire?: VigilWireNoticeSlice | null): VigilWireNoticeSlice | null {
  if (!wire) return null;
  return {
    sttBanner: cleanOptionalText(wire.sttBanner),
    micReason: cleanOptionalText(wire.micReason),
    waking: cleanOptionalText(wire.waking),
  };
}

export function vigilChromeNotices(
  input: {
    chrome?: VoiceChromePriorityInput | null;
    sessionError?: string | null;
    connected?: boolean;
  },
  wire?: VigilWireNoticeSlice | null,
): VoiceChromeNoticePriority {
  const cleanedError = cleanOptionalText(input.sessionError);
  const baseSession: VoiceSessionPhase = input.chrome?.session ?? 'idle';
  const session: VoiceSessionPhase = cleanedError
    ? 'error'
    : input.connected === false && baseSession === 'idle'
      ? 'connecting'
      : baseSession;
  const fallbackError = input.chrome?.error
    ? { ...input.chrome.error, message: cleanDisplayText(input.chrome.error.message) }
    : null;
  return resolveVoiceChromeNotices(
    {
      session,
      capabilities: { dictation: input.chrome?.capabilities?.dictation ?? true },
      error: cleanedError ? { message: cleanedError } : fallbackError,
    },
    cleanWireSlice(wire),
  );
}

export type VigilMicGate = {
  notices: VoiceChromeNoticePriority;
  blocked: string;
  wireReason: string;
  retry: boolean;
  hasMicIssue: boolean;
};

export function vigilMicGate(
  session: {
    connected: boolean;
    micFault: string;
    error: string | null;
    wire?: VigilWireNoticeSlice | null;
  },
  chrome?: VoiceChromePriorityInput | null,
  options?: { readOnlyReason?: string; allowOfflineRetry?: boolean },
): VigilMicGate {
  const notices = vigilChromeNotices(
    { chrome, sessionError: session.error, connected: session.connected },
    session.wire,
  );
  const micNotices = vigilChromeNotices({ chrome, connected: session.connected }, session.wire);
  const micFault = cleanDisplayText(session.micFault);
  const wireReason = micNotices.micReason ?? '';
  const rawWireReason = typeof session.wire?.micReason === 'string' && session.wire.micReason.length > 0;
  const rawSttBanner = typeof session.wire?.sttBanner === 'string' && session.wire.sttBanner.length > 0;
  const wireBlock =
    wireReason ||
    (micNotices.sttBanner ?? '') ||
    (rawWireReason || rawSttBanner ? 'Microphone unavailable.' : '');
  const chromeBlock = !micNotices.micCtaEnabled && micNotices.bannerSlot === 'error'
    ? (micNotices.bannerText ?? 'Microphone unavailable.')
    : '';
  const blocked = options?.readOnlyReason
    ? options.readOnlyReason
    : talkBlocked(session.connected, micFault || wireBlock || chromeBlock);
  const canRetryConnection = options?.allowOfflineRetry === true || session.connected;
  const retry =
    !options?.readOnlyReason &&
    canRetryConnection &&
    !rawWireReason &&
    !rawSttBanner &&
    micNotices.sttBanner === null &&
    micRetryable(micFault);
  return {
    notices,
    blocked,
    wireReason,
    retry,
    hasMicIssue: Boolean(micFault || wireBlock),
  };
}
