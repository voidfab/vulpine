// The small pieces every block draws with: a value (figures in the mono class, the unit beside them), a delta
// chip, a state dot, the sky icons and the header's glyph. No piece names a color: each carries a tone the look maps.
import type { ReactElement } from 'react';
import { MINUS, type DeltaTone, type PanelBlockKind, type Sky, type StateTone, type ValueParts } from '@voidfab/vulpine-voice-ui-state';
import { ownProp, sanitizeUiText } from '../textSanitize';

function normalizeDeltaTone(tone: unknown): DeltaTone {
  switch (tone) {
    case 'good':
    case 'bad':
    case 'flat':
      return tone;
    default:
      return 'flat';
  }
}

function normalizeStateTone(tone: unknown): StateTone {
  switch (tone) {
    case 'good':
    case 'warn':
    case 'bad':
    case 'quiet':
    case 'active':
    case 'pending':
      return tone;
    default:
      return 'quiet';
  }
}

/** Format a normalized unit-box fraction as a bounded CSS percentage. */
export function panelPct(fraction: number, digits = 3): string {
  const clamped = typeof fraction === 'number' && Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  const safeDigits = typeof digits === 'number' && Number.isInteger(digits) ? Math.min(20, Math.max(0, digits)) : 3;
  return `${(clamped * 100).toFixed(safeDigits)}%`;
}

/** The figures as drawn: the sign before a currency sign (`−$9`). */
function figures(num: string, prefix: string): string {
  if (!prefix) return num;
  return num.startsWith(MINUS) ? `${MINUS}${prefix}${num.slice(1)}` : `${prefix}${num}`;
}

/** A value: its figures in the mono class (`pnlNum`), its unit after them. */
export function Value({ parts, className }: { parts: ValueParts; className?: string }): ReactElement {
  const num = sanitizeUiText(ownProp(parts, 'number'), true);
  const prefix = sanitizeUiText(ownProp(parts, 'prefix'), true);
  const suffix = sanitizeUiText(ownProp(parts, 'suffix'), true);
  const spaced = ownProp(parts, 'spaced') === true;
  return <span className={className ? `pnlValue ${className}` : 'pnlValue'}>
    <span className="pnlNum">{figures(num, prefix)}</span>
    {suffix ? <span className="pnlUnit" data-spaced={spaced ? 'true' : 'false'}>{suffix}</span> : null}
  </span>;
}

/** A change, tinted good or bad by the card's `better` (flat when it did not move). */
export function DeltaChip({ text, tone }: { text: string; tone: DeltaTone }): ReactElement {
  return <span className="pnlDelta" data-tone={normalizeDeltaTone(tone)}><span className="pnlNum">{sanitizeUiText(text, true)}</span></span>;
}

/** A state's dot (decoration: the state is also in words or in the row's label). */
export function StateDot({ tone }: { tone: StateTone }): ReactElement {
  return <span className="pnlDot" data-tone={normalizeStateTone(tone)} aria-hidden="true" />;
}

const SKY_WORDS: Readonly<Record<Sky, string>> = {
  clear: 'clear', partly: 'partly cloudy', cloudy: 'cloudy', fog: 'fog', drizzle: 'drizzle', rain: 'rain', snow: 'snow', sleet: 'sleet', storm: 'storm', wind: 'wind',
};

const SKY_WORD_MAP: ReadonlyMap<string, string> = new Map(Object.entries(SKY_WORDS));

/** The cloud, at rest or raised for what falls under it. */
const CLOUD = 'M7.4 18.6h9.8a3.6 3.6 0 0 0 .5-7.17A5.6 5.6 0 0 0 6.8 12.2a3.25 3.25 0 0 0 .6 6.4z';
const CLOUD_UP = 'M7.4 14.6h9.8a3.6 3.6 0 0 0 .5-7.17A5.6 5.6 0 0 0 6.8 8.2a3.25 3.25 0 0 0 .6 6.4z';
const SUN_RAYS = 'M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.55 1.55M17.15 17.15l1.55 1.55M5.3 18.7l1.55-1.55M17.15 6.85l1.55-1.55';

function skyPaths(sky: Sky | string): ReactElement {
  switch (sky) {
    case 'clear':
      return <><circle cx="12" cy="12" r="4.2" /><path d={SUN_RAYS} /></>;
    case 'partly':
      return <><circle cx="8.6" cy="8.4" r="3" /><path d="M8.6 2.6v1.4M2.8 8.4h1.4M4.5 4.3l1 1M12.7 4.3l-1 1" /><path d="M9.4 19.4h8.4a3.1 3.1 0 0 0 .4-6.17 4.8 4.8 0 0 0-9.2.6 2.8 2.8 0 0 0 .4 5.57z" /></>;
    case 'cloudy':
      return <path d={CLOUD} />;
    case 'fog':
      return <><path d={CLOUD_UP} /><path d="M5 17.5h14M7 20.5h10" /></>;
    case 'drizzle':
      return <><path d={CLOUD_UP} /><path d="M8.5 18v.6M12 19v.6M15.5 18v.6" /></>;
    case 'rain':
      return <><path d={CLOUD_UP} /><path d="M8.6 17.2l-1 3.2M12.4 17.2l-1 3.2M16.2 17.2l-1 3.2" /></>;
    case 'snow':
      return <><path d={CLOUD_UP} /><path d="M8.5 17.5v3M7.2 19h2.6M15.5 17.5v3M14.2 19h2.6M12 19.5v.4" /></>;
    case 'sleet':
      return <><path d={CLOUD_UP} /><path d="M8.8 17.2l-.9 3M15.4 17.2l-.9 3M12 18.6v.6" /></>;
    case 'storm':
      return <><path d={CLOUD_UP} /><path d="M12.8 15.2l-2.4 3.6h3l-2.2 3.4" /></>;
    case 'wind':
      return <path d="M3.5 9.5h11a2.6 2.6 0 1 0-2.6-2.6M3.5 13.5h15a2.6 2.6 0 1 1-2.6 2.6M3.5 17h7" />;
    default:
      return <circle cx="12" cy="12" r="1.2" />;
  }
}

/** A day's sky as a line icon, named for a screen reader. */
export function SkyIcon({ sky }: { sky: Sky | string }): ReactElement {
  const cleanSky = typeof sky === 'string' ? sanitizeUiText(sky, true) : '';
  const word = typeof sky === 'string' ? (SKY_WORD_MAP.get(sky) ?? cleanSky) : '';
  return <svg className="pnlSky" data-sky={cleanSky} viewBox="0 0 24 24" role="img" aria-label={word} focusable="false"><title>{word}</title>{skyPaths(typeof sky === 'string' ? sky : '')}</svg>;
}

/** The header tile's glyph: what the card's first block is. */
const GLYPHS: Readonly<Record<PanelBlockKind, string>> = {
  'text.v1': 'M4 6h16M4 10h16M4 14h11M4 18h7',
  'stats.v1': 'M4 18a8 8 0 0 1 16 0M12 18l4-5M4 21h16',
  'list.v1': 'M8 6h12M8 12h12M8 18h12M4 6h.5M4 12h.5M4 18h.5',
  'chart.v1': 'M5 20V12M10 20V6M15 20V10M20 20V15M3 20h18',
  'table.v1': 'M4 5h16v14H4zM4 10h16M4 15h16M10 5v14',
  'heatmap.v1': 'M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 16h4v4h-4zM4 16h4v4H4z',
  'timeline.v1': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3.5 2',
  'progress.v1': 'M4 12h3M10.5 12h3M17 12h3M5.5 12a1.5 1.5 0 1 0 0-.01M12 12a1.5 1.5 0 1 0 0-.01M18.5 12a1.5 1.5 0 1 0 0-.01',
  'status.v1': 'M6 6h.5M12 6h.5M18 6h.5M6 12h.5M12 12h.5M18 12h.5M6 18h.5M12 18h.5M18 18h.5',
  'compare.v1': 'M4 8h16M4 16h16M7 8a1.6 1.6 0 1 0 0-.01M16 8a1.6 1.6 0 1 0 0-.01M9 16a1.6 1.6 0 1 0 0-.01M18 16a1.6 1.6 0 1 0 0-.01',
  'breakdown.v1': 'M12 3a9 9 0 1 0 9 9h-9zM15 3.5A9 9 0 0 1 20.5 9H15z',
  'forecast.v1': 'M12 3v2M12 19v2M3 12h2M19 12h2M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  'template.v1': 'M4 4h16v16H4zM4 9h16M9 9v11M12 13h5M12 16h4',
};

const GLYPH_MAP: ReadonlyMap<string, string> = new Map(Object.entries(GLYPHS));

export function KindGlyph({ kind }: { kind: string }): ReactElement {
  const d = GLYPH_MAP.get(kind) ?? GLYPHS['text.v1'];
  return <svg className="pnlGlyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={d} /></svg>;
}
