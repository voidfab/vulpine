import type { ReactNode } from 'react';
import { cleanUiText, denseOwn, ownProp } from './textSanitize';

/** One recent-diagnostics entry as the skins' logs show it: Client Core's
 * `VoiceDiagnosticEntry`, read structurally. */
export type DiagnosticRowEntry = {
  id: string;
  at: number;
  source: string;
  event: string;
  data?: object;
};

export type DiagnosticEntryRowsProps = {
  entries: readonly DiagnosticRowEntry[];
  /** The skin's clock: Vigil and Glyph format the time differently. */
  formatTime: (at: number) => string;
};

const MAX_DIAGNOSTIC_JSON = 2048;

/** An event name with a line-break chance after each underscore: a skin whose event column
 * wraps breaks gateway_mic_stopped_refused between its words, never inside one. The words are unchanged, and a skin
 * that keeps the name on one line draws it as before. */
function eventText(event: string): ReactNode {
  const clean = cleanUiText(event, 128);
  const parts = clean.split(/(?<=_)/);
  return parts.length === 1 ? clean : parts.flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));
}

function safeFormatTime(formatTime: (at: number) => string, at: unknown): string {
  if (typeof at !== 'number' || !Number.isFinite(at)) return '—';
  try {
    return cleanUiText(formatTime(at), 64) || '—';
  } catch (err) {
    // REASON: Diagnostic clock formatting must never crash UI rendering.
    void err;
    return '—';
  }
}

function sparseSafeReplacer(this: unknown, key: string, value: unknown): unknown {
  if (Array.isArray(this) && key !== '' && !Object.hasOwn(this, key)) return null;
  return value;
}

function safeStringify(data: object): string {
  try {
    return cleanUiText(JSON.stringify(data, sparseSafeReplacer), MAX_DIAGNOSTIC_JSON);
  } catch (error) {
    // REASON: Diagnostic log rendering must never crash the UI on circular or BigInt payloads.
    const name = error instanceof Error ? cleanUiText(error.name, 48) : '';
    return name ? `[unserializable: ${name}]` : '[unserializable]';
  }
}

/** The recent-diagnostics rows, newest first. The surrounding log, its
 * heading and its empty line stay the skin's. */
export function DiagnosticEntryRows({ entries, formatTime }: DiagnosticEntryRowsProps) {
  const rows = denseOwn(entries)
    .filter((entry) => entry !== null && typeof entry === 'object')
    .reverse();
  return (
    <>
      {rows.map((entry, index) => {
        const rawData = ownProp(entry, 'data');
        const hasData = rawData !== null && typeof rawData === 'object' && Object.keys(rawData).length > 0;
        const id = cleanUiText(ownProp(entry, 'id'), 128);
        const rawEvent = ownProp(entry, 'event');
        return (
          <article key={`${id}-${index}`}>
            <time>{safeFormatTime(formatTime, ownProp(entry, 'at'))}</time>
            <strong>{cleanUiText(ownProp(entry, 'source'), 64)}</strong>
            <span>{eventText(typeof rawEvent === 'string' ? rawEvent : '')}</span>
            {hasData && <code>{safeStringify(rawData)}</code>}
          </article>
        );
      })}
    </>
  );
}
