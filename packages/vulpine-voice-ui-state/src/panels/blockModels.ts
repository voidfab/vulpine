// The DOM-free models of the blocks beside the chart (chartModel.ts): positions in a unit box, the words, the
// tones. The React drawer (packages/vulpine-voice-ui/src/panels) and a native one (the gpuix window) read the same
// numbers. Each throws on a body it cannot draw; the drawer then draws the block's text.
import type { Better, BreakdownBlock, CompareBlock, ForecastBlock, HeatmapSpec, PanelState, ProgressBlock, StatusBlock, TimelineBlock } from './contract';
import { formatDelta, formatShare, formatValue, isDenseArray, isFiniteNum as finite, isPlainObj, ownField } from './format';
import { niceScale, unitY } from './scale';
import { deltaTone, stateTone, stateWord, worstState, type DeltaTone, type StateTone } from './tone';
import { stripControls } from '../sanitizeText';

const cleanZero = (n: number): number => (n === 0 ? 0 : n);
const nonNegInt = (value: unknown): number | null => {
  if (!finite(value) || value < 0) return null;
  return cleanZero(Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(value)));
};
const clampPct = (value: unknown): number => (finite(value) ? Math.min(100, Math.max(0, value)) : 0);
const optText = (value: unknown): string | null => (typeof value === 'string' ? stripControls(value) : null);
const reqText = (value: unknown): string => (typeof value === 'string' ? stripControls(value) : '');
const cleanState = (value: unknown): PanelState => {
  // SAFETY: PanelState is a string union; unknown runtime words degrade via stateTone/stateWord/worstState.
  return (typeof value === 'string' ? stripControls(value).trim() : '') as PanelState;
};

const MAX_BLOCK_ITEMS = 4096;
const MAX_HEATMAP_CELLS = 16384;

function need(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(what);
}

function readDenseStrings(value: unknown, max: number): string[] | null {
  if (!isDenseArray(value, max) || value.length === 0) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    out.push(item);
  }
  return out;
}

function readDenseObjects(value: unknown, max: number): object[] | null {
  if (!isDenseArray(value, max) || value.length === 0) return null;
  const out: object[] = [];
  for (const item of value) {
    if (!isPlainObj(item)) return null;
    out.push(item);
  }
  return out;
}

function readHeatmapRows(raw: unknown, rowCount: number, colCount: number): number[][] | null {
  if (!isDenseArray(raw, rowCount) || raw.length !== rowCount) return null;
  const rows: number[][] = [];
  for (const row of raw) {
    if (!isDenseArray(row, colCount) || row.length !== colCount) return null;
    const nums: number[] = [];
    for (const cell of row) {
      if (!finite(cell)) return null;
      nums.push(cleanZero(cell));
    }
    rows.push(nums);
  }
  return rows;
}

function statusValueText(raw: unknown): string | null {
  if (finite(raw)) return formatValue(cleanZero(raw));
  if (typeof raw === 'string') {
    const cleaned = stripControls(raw);
    return cleaned.trim() !== '' ? cleaned : null;
  }
  return null;
}

function normalizedShares(values: readonly number[], explicitTotal: unknown): { shares: number[]; restShare: number; restValue: number; total: number } {
  let maxVal = 0;
  let sum = 0;
  for (const raw of values) {
    const pos = Math.max(0, raw);
    if (pos > maxVal) maxVal = pos;
    sum += pos;
  }
  if (!Number.isFinite(sum) && maxVal > 0) {
    let scaledSum = 0;
    for (const raw of values) scaledSum += Math.max(0, raw) / maxVal;
    const shares = values.map((raw) => (scaledSum > 0 ? Math.max(0, raw) / maxVal / scaledSum : 0));
    return { shares, restShare: 0, restValue: 0, total: sum };
  }
  const total = finite(explicitTotal) && explicitTotal > sum ? explicitTotal : sum;
  const shareOf = (v: number) => (total > 0 ? Math.max(0, v) / total : 0);
  const restValue = Number.isFinite(total) && Number.isFinite(sum) ? Math.max(0, total - sum) : 0;
  return { shares: values.map(shareOf), restShare: shareOf(restValue), restValue, total };
}

/** The heatmap's intensity steps (0 empty, 1..HEAT_LEVELS); the look colors each. */
export const HEAT_LEVELS = 4;

export type HeatmapModel = {
  columns: number;
  rows: { label: string; cells: { value: number; level: number; peak: boolean; text: string }[] }[];
  xTicks: { index: number; label: string }[];
  maxText: string;
  unit: string | null;
};

export function heatmapModel(spec: HeatmapSpec): HeatmapModel {
  need(isPlainObj(spec), 'a heatmap needs labels and cells');
  const xLabels = readDenseStrings(ownField(spec, 'x_labels'), MAX_HEATMAP_CELLS);
  const yLabels = readDenseStrings(ownField(spec, 'y_labels'), MAX_HEATMAP_CELLS);
  need(xLabels !== null && yLabels !== null, 'a heatmap needs labels and cells');
  need(xLabels.length * yLabels.length <= MAX_HEATMAP_CELLS, 'a heatmap exceeds cell limit');
  const cells = readHeatmapRows(ownField(spec, 'cells'), yLabels.length, xLabels.length);
  need(cells !== null, 'a heatmap row per label, as wide as the columns');
  let max = 0;
  for (const row of cells) {
    for (const v of row) if (v > max) max = v;
  }
  const unit = optText(ownField(spec, 'unit'));
  let peakSeen = false;
  const rows = cells.map((row, r) => ({
    label: stripControls(yLabels[r]!),
    cells: row.map((value) => {
      const peak = !peakSeen && max > 0 && value === max;
      if (peak) peakSeen = true;
      const level = value <= 0 || max <= 0 ? 0 : Math.min(HEAT_LEVELS, 1 + Math.floor((value / max) * (HEAT_LEVELS - 0.001)));
      return { value, level, peak, text: formatValue(value, unit) };
    }),
  }));
  const columns = xLabels.length;
  const indices = columns <= 8 ? Array.from({ length: columns }, (_, i) => i) : [...new Set([0, 1, 2, 3, 4].map((i) => Math.round((i * (columns - 1)) / 4)))];
  return { columns, rows, xTicks: indices.map((index) => ({ index, label: stripControls(xLabels[index]!) })), maxText: formatValue(max, unit), unit };
}

export type BreakdownModel = {
  parts: { label: string; value: number; share: number; text: string; shareText: string; cat: number }[];
  rest: { share: number; text: string; shareText: string } | null;
  totalText: string;
};

export function breakdownModel(block: BreakdownBlock): BreakdownModel {
  need(isPlainObj(block), 'a breakdown needs parts');
  const rawParts = readDenseObjects(ownField(block, 'parts'), MAX_BLOCK_ITEMS);
  need(rawParts !== null, 'a breakdown needs parts');
  const parsed = rawParts.map((part) => {
    const label = ownField(part, 'label');
    const value = ownField(part, 'value');
    need(typeof label === 'string' && finite(value), 'a breakdown needs parts');
    return { label: stripControls(label), value: cleanZero(value) };
  });
  const unit = optText(ownField(block, 'unit'));
  const { shares, restShare, restValue, total } = normalizedShares(
    parsed.map((part) => part.value),
    ownField(block, 'total'),
  );
  return {
    parts: parsed.map((part, cat) => ({
      label: part.label,
      value: part.value,
      share: shares[cat]!,
      text: formatValue(part.value, unit),
      shareText: formatShare(shares[cat]!),
      cat,
    })),
    rest: restValue > 0 ? { share: restShare, text: formatValue(restValue, unit), shareText: formatShare(restShare) } : null,
    totalText: formatValue(total, unit),
  };
}

export type CompareModel = {
  aLabel: string;
  bLabel: string;
  rows: { label: string; a: { x: number; text: string }; b: { x: number; text: string }; delta: { text: string; tone: DeltaTone } }[];
  ticks: { x: number; label: string }[];
};

export function compareModel(block: CompareBlock): CompareModel {
  need(isPlainObj(block), 'a comparison needs rows of two numbers');
  const rawRows = readDenseObjects(ownField(block, 'rows'), MAX_BLOCK_ITEMS);
  need(rawRows !== null, 'a comparison needs rows of two numbers');
  const parsed = rawRows.map((row) => {
    const label = ownField(row, 'label');
    const a = ownField(row, 'a');
    const b = ownField(row, 'b');
    need(typeof label === 'string' && finite(a) && finite(b), 'a comparison needs rows of two numbers');
    return { label: stripControls(label), a: cleanZero(a), b: cleanZero(b) };
  });
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const row of parsed) {
    const rowMin = Math.min(row.a, row.b);
    const rowMax = Math.max(row.a, row.b);
    if (rowMin < lo) lo = rowMin;
    if (rowMax > hi) hi = rowMax;
  }
  const scale = niceScale(lo >= 0 && lo <= hi * 0.25 ? 0 : lo, hi, 3);
  const x = (value: number) => unitY(value, scale);
  const unit = optText(ownField(block, 'unit'));
  const rawBetter = ownField(block, 'better');
  const better: Better | undefined = rawBetter === 'up' || rawBetter === 'down' ? rawBetter : undefined;
  return {
    aLabel: reqText(ownField(block, 'a_label')),
    bLabel: reqText(ownField(block, 'b_label')),
    rows: parsed.map((row) => {
      const diff = row.b - row.a;
      const direction = Number.isFinite(diff) ? diff : row.b > row.a ? 1 : row.b < row.a ? -1 : 0;
      const rounded = Number.isFinite(diff) ? Number(diff.toFixed(6)) : diff;
      return {
        label: row.label,
        a: { x: x(row.a), text: formatValue(row.a, unit) },
        b: { x: x(row.b), text: formatValue(row.b, unit) },
        delta: { text: formatDelta(rounded, unit), tone: deltaTone(direction, better) },
      };
    }),
    ticks: [scale.min, scale.max].map((value) => ({ x: x(value), label: formatValue(value, unit) })),
  };
}

export type ForecastModel = {
  rows: { label: string; sky: string; highText: string; lowText: string; from: number; to: number; precipText: string | null; wet: boolean; today: boolean }[];
};

export function forecastModel(block: ForecastBlock): ForecastModel {
  need(isPlainObj(block), 'a forecast needs days');
  const rawDays = readDenseObjects(ownField(block, 'days'), MAX_BLOCK_ITEMS);
  need(rawDays !== null, 'a forecast needs days');
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  let wettest = 0;
  const parsed = rawDays.map((day) => {
    const label = ownField(day, 'label');
    const high = ownField(day, 'high');
    const low = ownField(day, 'low');
    need(typeof label === 'string' && finite(high) && finite(low), 'a forecast needs days');
    const minT = Math.min(low, high);
    const maxT = Math.max(low, high);
    if (minT < lo) lo = minT;
    if (maxT > hi) hi = maxT;
    const pct = clampPct(ownField(day, 'precip_pct'));
    if (pct > wettest) wettest = pct;
    return { label: stripControls(label), sky: reqText(ownField(day, 'sky')), high: cleanZero(high), low: cleanZero(low), minT, maxT, pct };
  });
  const range = { min: lo, max: hi };
  const unit = optText(ownField(block, 'unit'));
  return {
    rows: parsed.map((day, i) => ({
      label: day.label,
      sky: day.sky,
      highText: formatValue(Math.round(day.high), unit),
      lowText: formatValue(Math.round(day.low), unit),
      from: unitY(day.minT, range),
      to: unitY(day.maxT, range),
      precipText: day.pct > 0 ? `${Math.round(day.pct)}%` : null,
      wet: wettest > 0 && day.pct === wettest,
      today: i === 0,
    })),
  };
}

export type ProgressModel = {
  done: number;
  total: number;
  countText: string;
  steps: { label: string; detail: string | null; tone: StateTone; word: string; state: string }[];
};

export function progressModel(block: ProgressBlock): ProgressModel {
  need(isPlainObj(block), 'progress needs steps');
  const rawSteps = readDenseObjects(ownField(block, 'steps'), MAX_BLOCK_ITEMS);
  need(rawSteps !== null, 'progress needs steps');
  const steps = rawSteps.map((step) => {
    const label = ownField(step, 'label');
    need(typeof label === 'string', 'progress needs steps');
    const state = cleanState(ownField(step, 'state'));
    return {
      label: stripControls(label),
      detail: optText(ownField(step, 'detail')),
      tone: stateTone(state),
      word: stateWord(state),
      state,
    };
  });
  const parsedTotal = nonNegInt(ownField(block, 'total'));
  const total = parsedTotal !== null && parsedTotal > 0 ? parsedTotal : steps.length;
  const fallbackDone = steps.filter((step) => step.state === 'done').length;
  const done = Math.min(nonNegInt(ownField(block, 'done')) ?? fallbackDone, total);
  return {
    done,
    total,
    countText: `${done} of ${total} done`,
    steps,
  };
}

export type StatusModel = {
  summary: { tone: StateTone; text: string }[];
  worst: StateTone;
  items: { label: string; tone: StateTone; word: string; valueText: string | null; detail: string | null; state: string }[];
};

export function statusModel(block: StatusBlock): StatusModel {
  need(isPlainObj(block), 'a status board needs items');
  const rawItems = readDenseObjects(ownField(block, 'items'), MAX_BLOCK_ITEMS);
  need(rawItems !== null, 'a status board needs items');
  const counts = new Map<string, { tone: StateTone; n: number; word: string }>();
  const states: PanelState[] = [];
  const items = rawItems.map((item) => {
    const label = ownField(item, 'label');
    need(typeof label === 'string', 'a status board needs items');
    const state = cleanState(ownField(item, 'state'));
    states.push(state);
    const tone = stateTone(state);
    const word = stateWord(state);
    const entry = counts.get(state) ?? { tone, n: 0, word };
    entry.n += 1;
    counts.set(state, entry);
    return {
      label: stripControls(label),
      tone,
      word,
      valueText: statusValueText(ownField(item, 'value')),
      detail: optText(ownField(item, 'detail')),
      state,
    };
  });
  return {
    summary: [...counts.values()].map((entry) => ({ tone: entry.tone, text: `${entry.n} ${entry.word}` })),
    worst: stateTone(worstState(states)),
    items,
  };
}

export type TimelineModel = {
  items: { at: string; label: string; detail: string | null; tone: StateTone; word: string | null; past: boolean }[];
  /** The index after which the NOW line is drawn, or null. */
  nowAfter: number | null;
};

export function timelineModel(block: TimelineBlock): TimelineModel {
  need(isPlainObj(block), 'a timeline needs items');
  const rawItems = readDenseObjects(ownField(block, 'items'), MAX_BLOCK_ITEMS);
  need(rawItems !== null, 'a timeline needs items');
  const parsed = rawItems.map((item) => {
    const at = ownField(item, 'at');
    const label = ownField(item, 'label');
    need(typeof at === 'string' && typeof label === 'string', 'a timeline needs items');
    return {
      at: stripControls(at),
      label: stripControls(label),
      detail: optText(ownField(item, 'detail')),
      state: cleanState(ownField(item, 'state')),
    };
  });
  const rawNow = ownField(block, 'now_after');
  const nowAfter =
    typeof rawNow === 'number' && Number.isInteger(rawNow) && rawNow >= 0 && rawNow < parsed.length
      ? cleanZero(rawNow)
      : null;
  return {
    items: parsed.map((item, i) => ({
      at: item.at,
      label: item.label,
      detail: item.detail,
      tone: item.state ? stateTone(item.state) : nowAfter !== null && i <= nowAfter ? 'quiet' : 'pending',
      word: item.state ? stateWord(item.state) : null,
      past: nowAfter !== null && i <= nowAfter,
    })),
    nowAfter,
  };
}
