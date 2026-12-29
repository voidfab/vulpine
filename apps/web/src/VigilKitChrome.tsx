import { describeVoiceChrome, type VoiceChromePriorityInput } from '@voidfab/vulpine-voice-ui-state';
import { ClientAgentStatus, PhaseLed, ReadingPositionLine, SttFaultBanner } from '@voidfab/vulpine-voice-ui';
import type { WireNoticeReading } from '@voidfab/vulpine-voice-ui-state';
import { cleanDisplayText } from './displaySanitize';
import {
  agentRuntimeFromVigil,
  clientTransportFromVigil,
  phaseLedMode,
  vigilChromeNotices,
  type VoiceChrome,
} from './voiceChrome';

/**
 * The words being heard, under the conversation's dialogue. A partial is
 * never a speaker bubble: no badge, the log's dim live-caption row, `data-kind="partial"`.
 */
export function VigilLiveCaption({ text }: { text: string }) {
  const words = cleanDisplayText(text);
  if (!words) return null;
  return <div className="line liveCaption systemRow" data-chrome="caption" data-kind="partial" role="status"><div className="textCol"><span>{words}</span></div></div>;
}

export function VigilPhaseLamp({ chrome }: { chrome: VoiceChrome }) {
  return (
    <PhaseLed
      mode={phaseLedMode(chrome.session)}
      reducedMotionActive={chrome.reducedMotionActive}
    />
  );
}

/**
 * A grid value longer than one cell holds (a 13rem cell fits about 24 characters of the grid's
 * monospace) takes the grid's whole row and wraps, so a microphone error or a workspace path reads in full on every
 * width, the phone included, where no title shows.
 */
export function wideValue(value: string): boolean {
  return value.length > 24;
}

export function VigilChromeDescribe({ chrome }: { chrome: VoiceChrome }) {
  return (
    <dl data-chrome="describe" className="operationsGrid">
      {describeVoiceChrome(chrome).map((row) => {
        const label = cleanDisplayText(row.label);
        const value = cleanDisplayText(row.value) || 'none';
        return (
          <div key={row.id} data-row-id={row.id} data-wide={wideValue(value) ? 'true' : undefined}>
            <dt>{label}</dt>
            <dd title={value}>{value}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export function VigilOperationsStatus({
  chrome,
  connected,
}: {
  chrome: VoiceChrome;
  connected: boolean;
}) {
  return (
    <ClientAgentStatus
      client={clientTransportFromVigil(connected, chrome.session)}
      agent={agentRuntimeFromVigil(connected, chrome.session)}
    />
  );
}

/** The STT fault banner on every frame; it clears
 * on `stt_recovered`, the next transcript or a new session. */
export function VigilSttFaultBanner({
  wire,
  chrome,
}: {
  wire: Pick<WireNoticeReading, 'sttBanner' | 'micReason' | 'waking'>;
  chrome?: VoiceChromePriorityInput | null;
}) {
  const resolved = vigilChromeNotices({ chrome }, wire);
  return <SttFaultBanner reading={resolved} chrome={chrome} className="vigilSttFault" />;
}

/** Where the open read stands, on every
 * frame (`reading_progress`'s position and words left); the inactive answer
 * takes it down, and it never shows beside a read that ended. */
export function VigilReadingPosition({ wire }: { wire: Pick<WireNoticeReading, 'read' | 'position'> }) {
  const read = wire.read ? cleanDisplayText(wire.read) || null : null;
  const position = wire.position
    ? {
        ...wire.position,
        line: cleanDisplayText(wire.position.line),
        state: cleanDisplayText(wire.position.state) || 'reading',
      }
    : null;
  return <ReadingPositionLine reading={{ read, position }} className="vigilReadingPosition" />;
}
