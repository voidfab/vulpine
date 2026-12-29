// Operations → Diagnostics' presentation rows: the Rig row (the line the Admin's
// avatar card shows, and whether this gateway receives it), the ASCII pass's meter, the camera, the screen wake lock
// as a badge, and the Showcase link (on a dev server).
// The Rig row is @voidfab/vulpine-voice-client/presentation's rig line, the one function
// the Admin's avatar card prints, and the Effect row names how the fox's
// frames are decoded for the pass (at the cell's scale, or full size).
// The showcase is a build page too (src/pages.ts), so its link shows wherever this page
// is served (the gateway's host as well as a dev server), and while the fox is the chosen portrait it carries the
// fox's folder (`?clips=`), so the showcase draws the same fox.
import type { ReactNode } from 'react';
import type { VoiceDiagnosticEntry } from '@voidfab/vulpine-voice-client';
import { rigReportLine } from '@voidfab/vulpine-voice-client/presentation';
import { cleanDisplayText } from '../../displaySanitize';
import { wideValue } from '../../VigilKitChrome';
import { formatFrameStats } from '../../effects/frameStats';
import { sanitizeAssetUrlParam } from '../../portrait/clipRigLoad';
import { hasClipQueryOrFragment } from '../../portrait/rig';
import type { VigilSession } from '../../session/useVigilSession';
import type { VigilOptions } from '../vigilOptions';
import { SHOWCASE_SERVED } from '../../pages';
import type { PortraitChoice } from '../../settings';

export type WakeLockWord = { state: 'held' | 'released' | 'refused' | 'unsupported' | 'idle'; words: string };

const WAKE_WORDS: Record<WakeLockWord['state'], string> = {
  held: 'screen stays on',
  released: 'released (the screen may sleep)',
  refused: 'refused by the browser',
  unsupported: 'unsupported in this browser',
  idle: 'not requested (held while a session talks)',
};

/** The wake lock's last traced state (useSessionWakeLock's `wake_lock` trace), or idle / unsupported before any. */
export function wakeLockWord(entries: readonly VoiceDiagnosticEntry[], supported: boolean): WakeLockWord {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    const state = entry.event === 'wake_lock' ? entry.data?.state : undefined;
    if (state === 'held' || state === 'released' || state === 'refused' || state === 'unsupported') return { state, words: WAKE_WORDS[state] };
  }
  const state = supported ? 'idle' : 'unsupported';
  return { state, words: WAKE_WORDS[state] };
}

const cleanRigWord = (value: string | null | undefined) =>
  (typeof value === 'string' && value.length > 0 ? cleanDisplayText(value) || null : value);

/** The Rig row's line for the last report (the line the Admin prints for it); "no rig reported yet" before the portrait painted. */
export function rigLine(report: VigilOptions['lastRig']): string {
  const cleanReport = report
    ? {
        ...report,
        manifestId: cleanRigWord(report.manifestId),
        state: cleanRigWord(report.state),
        drawnAs: cleanRigWord(report.drawnAs),
      }
    : report;
  const line = rigReportLine(cleanReport);
  return (line ? cleanDisplayText(line) : '') || 'no rig reported yet';
}

/** Where the report goes: the gateway's Admin row, or why it does not (no link; a gateway that does not read it). */
export function rigReportWord(connected: boolean, offered: boolean): string {
  if (!connected) return 'not reported: no link';
  return offered ? 'reported to the gateway (the Admin shows it)' : 'not reported: this gateway does not offer rig_report';
}

/** How the fox's frames are decoded for the pass, as the Effect row says it. */
export function decodeWords(composeAtScale: boolean): string {
  return composeAtScale ? 'frames decoded at the cell\'s scale' : 'frames decoded full size, then scaled';
}

/** The showcase link: /showcase.html, with this page's fox folder as `?clips=` while the fox is the chosen portrait. */
export function showcaseHref(portrait: PortraitChoice): string {
  const raw = typeof portrait?.folder === 'string' ? portrait.folder : '';
  if (portrait?.kind !== 'clip' || !raw || hasClipQueryOrFragment(raw)) return '/showcase.html';
  if (!sanitizeAssetUrlParam(raw, 'https://vulpine.invalid')) return '/showcase.html';
  const folder = raw.replace(/^ +| +$/g, '');
  return folder ? `/showcase.html?${new URLSearchParams({ clips: folder })}` : '/showcase.html';
}

function Row({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  const cleanValue = cleanDisplayText(value);
  return <div data-wide={wideValue(cleanValue) ? 'true' : undefined} data-row={label.toLowerCase().replace(/\s+/g, '-')}><dt>{label}</dt><dd title={cleanValue}>{children ?? cleanValue}</dd></div>;
}

const browserHasWakeLock = () => typeof navigator === 'object' && 'wakeLock' in navigator;

export function DiagnosticsOptions({ options, session, showcaseServed = SHOWCASE_SERVED, wakeLockSupported = browserHasWakeLock() }: {
  options: VigilOptions;
  session: Pick<VigilSession, 'connected' | 'diagnostics' | 'offersControl'>;
  /** Whether this origin serves /showcase.html (a dev server, and a build); the link shows only then. */
  showcaseServed?: boolean;
  wakeLockSupported?: boolean;
}) {
  const rig = rigLine(options.lastRig);
  const reported = rigReportWord(session.connected, session.offersControl('rig_report'));
  const effect = options.settings.effect.kind === 'ascii' ? `ascii · ${formatFrameStats(options.effectStats)} · ${decodeWords(options.settings.decode.composeAtScale)}` : 'none';
  const wake = wakeLockWord(session.diagnostics, wakeLockSupported);
  return <section className="operationsSection vigilOptions" data-options="presentation">
    <h3>Presentation</h3>
    <dl className="operationsGrid">
      <Row label="Rig" value={rig} />
      <Row label="Rig report" value={reported} />
      <Row label="Effect" value={effect} />
      <Row label="Camera" value={options.camera.word} />
      <Row label="Wake lock" value={wake.words}><span className="optionBadge" data-state={wake.state}>{wake.words}</span></Row>
    </dl>
    <p className="operationsHint">The Rig row is the line the Admin&apos;s avatar card prints for this page; an older gateway shows nothing there, and this row says so. The wake lock keeps a phone&apos;s screen on while a session has the mic or playback.</p>
    <div className="operationsActions optionLinks">
      {showcaseServed && <a className="optionLink" href={showcaseHref(options.settings.portrait)} target="_blank" rel="noreferrer">showcase</a>}
    </div>
  </section>;
}
