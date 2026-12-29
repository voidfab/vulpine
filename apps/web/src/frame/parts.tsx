import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PluginReading, ToolActivityReading } from '@voidfab/vulpine-voice-client/presentation';
import { doorNoticeText } from '@voidfab/vulpine-voice-ui';
import type { WireNoticeReading } from '@voidfab/vulpine-voice-ui-state';
import { cleanDisplayText } from '../displaySanitize';
import type { TranscriptLine } from '../session/useVigilSession';
import { vigilChromeNotices } from '../voiceChrome';

const MAX_TIMEOUT_MS = 2_147_483_647;

function safeTimeoutMs(ms: number, fallback: number): number {
  return Number.isFinite(ms) && ms > 0 ? Math.min(MAX_TIMEOUT_MS, Math.round(ms)) : fallback;
}

/** The last `count` dialogue lines, oldest first: what a subtitle frame shows. */
export function lastLines(lines: TranscriptLine[], count: number): TranscriptLine[] {
  if (!Array.isArray(lines) || !Number.isFinite(count) || count <= 0) return [];
  return lines.filter((line) => typeof line?.text === 'string' && cleanDisplayText(line.text)).slice(-Math.floor(count));
}

/** A receipt's peek while it is fresh: the line shows for `holdMs` after the glance count rises. */
export function useFreshPeek(reading: PluginReading, holdMs = 5000): string {
  const [line, setLine] = useState('');
  const seen = useRef(reading.count);
  useEffect(() => {
    if (reading.count <= seen.current) {
      seen.current = reading.count;
      return;
    }
    seen.current = reading.count;
    const cleaned = cleanDisplayText(reading.line);
    setLine(cleaned);
    if (!cleaned) return;
    const timer = window.setTimeout(() => setLine(''), safeTimeoutMs(holdMs, 5000));
    return () => window.clearTimeout(timer);
  }, [reading.count, reading.line, holdMs]);
  return line;
}

/** Markdown-free one-line form of a reply for tickers and plates. */
export function plainLine(text: string): string {
  return cleanDisplayText(text).replace(/[`*_#>|]/g, '').replace(/\s+/g, ' ').trim();
}

/** How long a linked press echoes. */
const ARMED_ECHO_MS = 300;

/**
 * A press that reached the gateway and changes nothing else on screen
 * echoes for ~300 ms (`data-armed` on the button: a ring and a glow, a still ring under reduced motion). `fire`
 * starts or restarts it; a no-link press never fires (the toast answers those).
 */
function useArmedEcho(ms = ARMED_ECHO_MS): [boolean, () => void] {
  const [presses, setPresses] = useState(0);
  useEffect(() => {
    if (!presses) return;
    const timer = window.setTimeout(() => setPresses(0), safeTimeoutMs(ms, ARMED_ECHO_MS));
    return () => window.clearTimeout(timer);
  }, [presses, ms]);
  return [presses > 0, () => setPresses((n) => n + 1)];
}

/** `echo`: the press goes to the gateway now (the link is up), so it echoes. */
export function SoftKey({ label, onClick, hot = false, className = '', title, echo = false }: { label: string; onClick: () => void; hot?: boolean; className?: string; title?: string; echo?: boolean }) {
  const [armed, fire] = useArmedEcho();
  const press = () => {
    if (echo) fire();
    onClick();
  };
  return <button type="button" className={`softKey ${hot ? 'hot' : ''} ${className}`} onClick={press} title={title} data-armed={armed ? '' : undefined}>{label}</button>;
}

/** A plain button with the linked press's echo (Operations' INTERRUPT). */
export function EchoButton({ echo, onClick, className, children }: { echo: boolean; onClick: () => void; className?: string; children: ReactNode }) {
  const [armed, fire] = useArmedEcho();
  const press = () => {
    if (echo) fire();
    onClick();
  };
  return <button type="button" className={className} onClick={press} data-armed={armed ? '' : undefined}>{children}</button>;
}

/**
 * The page bound as an observer, in every frame's words: "observing <id> · read only" once the
 * gateway has said observe_started, else what the observer asked for (the id, or the gateway's pick); '' when the
 * page binds as itself. The transcript drawer's line says the same.
 */
export function observingLine(session: { observing?: string | null; observeSwitch?: string | true | null }): string {
  if (session.observing) {
    const target = cleanDisplayText(session.observing);
    return target ? `observing ${target} · read only` : 'observing · read only';
  }
  const asked = session.observeSwitch;
  if (asked === undefined || asked === null) return '';
  if (asked === true) return "observer · read only · asking for the gateway's pick";
  const cleanedAsked = cleanDisplayText(asked);
  return `observer · read only · asking for ${cleanedAsked || "the gateway's pick"}`;
}

/** The observing chip a frame draws beside its notice line (nothing while the page binds as itself). */
export function ObservingChip({ session, className = '' }: { session: { observing?: string | null; observeSwitch?: string | true | null }; className?: string }) {
  const line = observingLine(session);
  if (!line) return null;
  return <span className={`observeChip ${className}`} role="status" title={line} data-observing={session.observing ? 'observing' : 'asking'}>
    <i aria-hidden="true">◦</i>{line}
  </span>;
}

/** Whether the gateway link is up, the same words on every frame. */
export function LinkLamp({ connected, className = '' }: { connected: boolean; className?: string }) {
  return <span className={`linkLamp ${className}`} data-linked={connected ? 'true' : 'false'} role="status">
    <i aria-hidden="true" />{connected ? 'linked' : 'no link'}
  </span>;
}

/** The session's error in plain words, or nothing. */
export function errorLine(error: string | null | undefined): string {
  return error ? plainLine(error) : '';
}

/** The gateway's live chip as a sentence, else a read that
 * ended ("Read cancelled."), else the brain's tool activity, when no error outranks them. A refused door receipt reads
 * its own word — `busy`, `timed out` — not "it failed". */
export function noticeLine(session: { error: string | null; notice?: { text: string } | null; toolActivity?: ToolActivityReading; wire?: WireNoticeReading }): string {
  if (session.error) return '';
  if (session.notice) {
    const text = cleanDisplayText(session.notice.text);
    if (text) return text;
  }
  if (session.wire?.read) {
    const read = cleanDisplayText(session.wire.read);
    if (read) return read;
  }
  const tool = session.toolActivity;
  const toolWord = tool?.word ? cleanDisplayText(tool.word) : '';
  if (toolWord) {
    if (tool?.tone === 'error') {
      const door = session.wire?.door;
      return cleanDisplayText(
        door && (door.outcome === 'busy' || door.outcome === 'timeout') ? doorNoticeText(door, toolWord) : `${toolWord}: it failed`,
      );
    }
    return tool?.tone === 'success' ? `${toolWord}: done` : `${toolWord}…`;
  }
  const notices = vigilChromeNotices({ sessionError: session.error }, session.wire);
  return notices.waking ?? '';
}

/** The portrait's tool tint: a busy door is not a failure, so it does not tint red. */
export function toolTint(session: { toolActivity: ToolActivityReading; wire?: WireNoticeReading }): ToolActivityReading['tone'] {
  const tone = session.toolActivity.tone;
  return tone === 'error' && session.wire?.door?.outcome === 'busy' ? null : tone;
}
