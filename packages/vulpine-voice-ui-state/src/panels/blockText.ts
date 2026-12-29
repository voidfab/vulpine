// One line of text per block (at most 160 characters): what a card draws when a block cannot be drawn, and the
// block's part of the card's accessible description. The gateway's own projection (`panel_block_text` in
// libs/gateway/gateway-protocol) is the one a frontend that declared no blocks receives; this is the client's, for a block
// that throws while it draws.
import {
  isPanelBlockKind,
  type PanelBlock,
  type PanelBlockKind,
  type PanelState,
} from './contract';
import { clip, formatShare, formatValue, isFiniteNum as finite, isPlainObj, ownField } from './format';
import { stateWord, worstState } from './tone';
import { stripControls } from '../sanitizeText';

export const BLOCK_TEXT_MAX = 160;

const list = (items: readonly string[]) => items.filter(Boolean).join(', ');
const ownStr = (obj: object, key: string): string => {
  const value = ownField(obj, key);
  return typeof value === 'string' ? value : '';
};
const ownUnit = (obj: object, key = 'unit'): string | null => {
  const value = ownField(obj, key);
  return typeof value === 'string' ? value : null;
};
const nonNegCount = (value: unknown): number | null => {
  if (!finite(value) || value < 0) return null;
  const n = Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(value));
  return n === 0 ? 0 : n;
};
const cleanState = (value: unknown): PanelState => {
  // SAFETY: PanelState is a string union; unknown runtime words degrade via stateWord/worstState.
  return (typeof value === 'string' ? stripControls(value).trim() : '') as PanelState;
};

function ownObjects(value: unknown): object[] {
  if (!Array.isArray(value)) return [];
  const out: object[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (Object.hasOwn(value, i) && isPlainObj(value[i])) out.push(value[i]);
  }
  return out;
}

function formatPanelField(value: unknown, unit: string | null): string {
  if (typeof value === 'number' || typeof value === 'string') return formatValue(value, unit);
  return '';
}

function countsByState(states: readonly PanelState[]): string {
  const counts = new Map<PanelState, number>();
  for (const state of states) counts.set(state, (counts.get(state) ?? 0) + 1);
  return [...counts.entries()].map(([state, n]) => `${n} ${stateWord(state)}`).join(', ');
}

/** The next item: the one after the NOW line, else the first that is not done. */
function timelineText(block: object): string {
  const items = ownObjects(ownField(block, 'items'));
  if (items.length === 0) return '';
  const rawNow = ownField(block, 'now_after');
  const validNow = typeof rawNow === 'number' && Number.isInteger(rawNow) && rawNow >= 0 && rawNow < items.length;
  const after = validNow ? rawNow + 1 : items.findIndex((item) => cleanState(ownField(item, 'state')) !== 'done');
  const next = items[after >= 0 ? after : 0];
  if (!next) return '';
  const label = ownStr(next, 'label');
  const at = ownStr(next, 'at');
  return label && at ? `next: ${label} at ${at}` : '';
}

/** The step in hand, and how many are done. */
function progressText(block: object): string {
  const steps = ownObjects(ownField(block, 'steps'));
  const states = steps.map((step) => cleanState(ownField(step, 'state')));
  const parsedTotal = nonNegCount(ownField(block, 'total'));
  const total = parsedTotal !== null && parsedTotal > 0 ? parsedTotal : steps.length;
  const fallbackDone = states.filter((state) => state === 'done').length;
  const done = Math.min(nonNegCount(ownField(block, 'done')) ?? fallbackDone, total);
  const currentIdx = states.findIndex((state) => state === 'active' || state === 'failed');
  const current = currentIdx >= 0 ? steps[currentIdx] : undefined;
  const currentLabel = current ? ownStr(current, 'label') : '';
  const head = currentLabel ? `${currentLabel} ${stateWord(states[currentIdx]!)}, ` : '';
  return `${head}${done} of ${total} done`;
}

/** The counts per state, and the worst item when something is wrong. */
function statusText(block: object): string {
  const items = ownObjects(ownField(block, 'items'));
  const states = items.map((item) => cleanState(ownField(item, 'state')));
  const counts = countsByState(states);
  const worst = worstState(states);
  if (worst === 'ok' || worst === 'done') return counts;
  const idx = states.findIndex((state) => state === worst);
  const item = idx >= 0 ? items[idx] : undefined;
  if (!item) return counts;
  const label = ownStr(item, 'label');
  const detail = ownStr(item, 'detail');
  return label ? `${counts}: ${label}${detail ? ` ${detail}` : ''}` : counts;
}

function safeDiffMag(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return -1;
  const d = Math.abs(b - a);
  return Number.isFinite(d) ? d : Number.MAX_VALUE;
}

/** The row that changed most. */
function compareText(block: object): string {
  const rows = ownObjects(ownField(block, 'rows'))
    .map((row) => ({
      label: ownStr(row, 'label'),
      a: ownField(row, 'a'),
      b: ownField(row, 'b'),
    }))
    .filter((row) => row.label !== '');
  const largest = [...rows].sort((p, q) => {
    const pa = typeof p.a === 'number' ? p.a : Number.NaN;
    const pb = typeof p.b === 'number' ? p.b : Number.NaN;
    const qa = typeof q.a === 'number' ? q.a : Number.NaN;
    const qb = typeof q.b === 'number' ? q.b : Number.NaN;
    return safeDiffMag(qa, qb) - safeDiffMag(pa, pb);
  })[0];
  if (!largest) return '';
  const unit = ownUnit(block);
  const aLabel = ownStr(block, 'a_label');
  const bLabel = ownStr(block, 'b_label');
  const aText = formatPanelField(largest.a, unit) || '–';
  const bText = formatPanelField(largest.b, unit) || '–';
  const suffix = aLabel && bLabel ? ` (${aLabel} to ${bLabel})` : '';
  return `${largest.label} ${aText} to ${bText}${suffix}`;
}

/** Each part's share of the whole (the total when it is larger than the parts). */
function breakdownText(block: object): string {
  const parts = ownObjects(ownField(block, 'parts'))
    .map((part) => ({ label: ownStr(part, 'label'), value: ownField(part, 'value') }))
    .filter((part) => part.label !== '');
  let maxVal = 0;
  let sum = 0;
  for (const part of parts) {
    const pos = finite(part.value) ? Math.max(0, part.value) : 0;
    if (pos > maxVal) maxVal = pos;
    sum += pos;
  }
  if (!Number.isFinite(sum) && maxVal > 0) {
    let scaledSum = 0;
    for (const part of parts) {
      scaledSum += finite(part.value) ? Math.max(0, part.value) / maxVal : 0;
    }
    return list(
      parts.map((part) => {
        if (!finite(part.value)) return `${part.label} –`;
        return `${part.label} ${scaledSum > 0 ? formatShare(Math.max(0, part.value) / maxVal / scaledSum) : '0%'}`;
      }),
    );
  }
  const rawTotal = ownField(block, 'total');
  const total = finite(rawTotal) && rawTotal > sum ? rawTotal : sum;
  return list(
    parts.map((part) => {
      if (!finite(part.value)) return `${part.label} –`;
      return `${part.label} ${total > 0 ? formatShare(Math.max(0, part.value) / total) : '0%'}`;
    }),
  );
}

/** Today, and the wettest day when any day has rain. */
function forecastText(block: object): string {
  const days = ownObjects(ownField(block, 'days')).filter((day) => ownStr(day, 'label') !== '');
  const today = days[0];
  if (!today) return '';
  const unit = ownUnit(block);
  const label = ownStr(today, 'label');
  const sky = ownStr(today, 'sky');
  const high = formatPanelField(ownField(today, 'high'), unit) || '–';
  const low = formatPanelField(ownField(today, 'low'), unit) || '–';
  const head = `${label}${sky ? ` ${sky}` : ''}, ${high} / ${low}`;
  const precipOf = (day: object) => {
    const value = ownField(day, 'precip_pct');
    return finite(value) ? Math.min(100, Math.max(0, value)) : 0;
  };
  const wettest = [...days].sort((p, q) => precipOf(q) - precipOf(p))[0];
  const rain = wettest ? precipOf(wettest) : 0;
  return wettest && rain > 0 ? `${head}; wettest ${ownStr(wettest, 'label')} ${Math.round(rain)}%` : head;
}

function statsText(block: object): string {
  const tiles = ownObjects(ownField(block, 'tiles'));
  const parts: string[] = [];
  for (const tile of tiles) {
    const label = ownStr(tile, 'label');
    if (!label) continue;
    const formatted = formatPanelField(ownField(tile, 'value'), ownUnit(tile));
    parts.push(formatted ? `${label} ${formatted}` : label);
  }
  return list(parts);
}

function listText(block: object): string {
  const rows = ownObjects(ownField(block, 'rows'));
  const shown = rows.slice(0, 3).map((row) => ownStr(row, 'label')).filter(Boolean);
  const rest = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, rows.length - 3) + (nonNegCount(ownField(block, 'more')) ?? 0));
  return rest > 0 ? `${list(shown)} and ${rest} more` : list(shown);
}

function chartText(block: object): string {
  const unit = ownUnit(block);
  const series = ownObjects(ownField(block, 'series'));
  const parts: string[] = [];
  for (const entry of series) {
    const label = ownStr(entry, 'label');
    if (!label) continue;
    const values = ownField(entry, 'values');
    const last = Array.isArray(values) && values.length > 0 && Object.hasOwn(values, values.length - 1)
      ? values[values.length - 1]
      : 0;
    const formatted = formatPanelField(last, unit) || '–';
    parts.push(`${label} ${formatted}`);
  }
  return list(parts);
}

function tableText(block: object): string {
  const rows = ownField(block, 'rows');
  const count = Array.isArray(rows) ? rows.length : 0;
  return `a table of ${count} row${count === 1 ? '' : 's'}`;
}

function heatmapText(block: object): string {
  const x = ownField(block, 'x_labels');
  const y = ownField(block, 'y_labels');
  if (!Array.isArray(x) || !Array.isArray(y)) return '';
  return `a grid of ${y.length} by ${x.length}`;
}

/** One projection per block kind (the Record keeps it exhaustive). */
const PROJECTIONS: { readonly [K in PanelBlockKind]: (block: object) => string } = {
  'text.v1': (block) => ownStr(block, 'text'),
  'stats.v1': statsText,
  'list.v1': listText,
  'chart.v1': chartText,
  'table.v1': tableText,
  'heatmap.v1': heatmapText,
  'timeline.v1': timelineText,
  'progress.v1': progressText,
  'status.v1': statusText,
  'compare.v1': compareText,
  'breakdown.v1': breakdownText,
  'forecast.v1': forecastText,
  // A template block carries its own line (the producer's, as the gateway's degrade does).
  'template.v1': (block) => ownStr(block, 'text'),
};

/** The block as one line (≤ 160 characters); an empty string when even that cannot be made. */
export function blockText(block: PanelBlock): string {
  try {
    if (!isPlainObj(block)) return '';
    const kind = ownField(block, 'type');
    if (!isPanelBlockKind(kind)) return '';
    return clip(stripControls(PROJECTIONS[kind](block)).replace(/\s+/g, ' ').trim(), BLOCK_TEXT_MAX);
  } catch {
    /* REASON: blockText is total; malformed block shapes degrade to an empty fallback line */
    return '';
  }
}
