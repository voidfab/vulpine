// A `chart.v1` block laid out in a unit box: x 0..1 left to right, y 0..1 bottom to top. A drawer scales it to
// any size (the line paths are in a 1000 x 1000 box with y down, for an SVG viewBox drawn without keeping the aspect).
// Bars and steps take one slot per value; lines run edge to edge. Exactly one element is highlighted when the block
// names one (a single-series bar chart without one lights its last value that is not a forecast).
import type { ChartBlock, ChartMark } from './contract';
import { formatNumber, formatValue, isPlainObj, MINUS, ownField, valueParts } from './format';
import { niceScale, unitY, type NiceScale } from './scale';
import { stripControls } from '../sanitizeText';

export type ChartPointXY = { x: number; y: number };

export type ChartBar = {
  index: number;
  series: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  value: number;
  highlighted: boolean;
  forecast: boolean;
  /** The top segment of its column (the one with the rounded cap). */
  top: boolean;
};

export type ChartLine = {
  series: number;
  label: string;
  points: ChartPointXY[];
  /** The path up to the forecast (all of it when there is none). */
  solid: string;
  /** The path from the forecast on ('' when there is none). */
  dashed: string;
  /** The filled area under the line (area marks only). */
  area: string | null;
  lastText: string;
};

export type ChartYTick = { value: number; label: string; y: number };
export type ChartXTick = { index: number; label: string; x: number; first: boolean; last: boolean };
export type ChartLegendRow = { series: number; label: string; kind: 'total' | 'last'; text: string };

export type ChartModel = {
  mark: ChartMark;
  stacked: boolean;
  unit: string | null;
  count: number;
  yMin: number;
  yMax: number;
  yTicks: ChartYTick[];
  xTicks: ChartXTick[];
  bars: ChartBar[];
  lines: ChartLine[];
  threshold: {
    y: number;
    label: string | null;
    text: string;
    labelX: number;
    labelAlign: 'start' | 'middle' | 'end';
    labelSide: 'above' | 'below';
  } | null;
  band: { y0: number; y1: number; label: string | null } | null;
  forecast: { x: number; index: number } | null;
  highlight: {
    index: number;
    x: number;
    y: number;
    text: string;
    align: 'start' | 'middle' | 'end';
    place: 'above' | 'inside';
  } | null;
  legend: ChartLegendRow[];
};

const MARKS: readonly ChartMark[] = ['bar', 'line', 'area', 'step'];
const MAX_X_TICKS = 6;
const MAX_CHART_SERIES = 32;
const MAX_CHART_POINTS = 2048;

function finiteList(values: unknown): values is number[] {
  if (!Array.isArray(values) || values.length === 0 || values.length > MAX_CHART_POINTS) return false;
  for (let i = 0; i < values.length; i += 1) {
    if (!Object.hasOwn(values, i)) return false;
    const v: unknown = values[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  }
  return true;
}

function minMaxOf(values: readonly number[], extras: readonly number[]): [number, number] {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  for (const v of extras) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/** A path point in the 1000 box, y down. */
function boxPoint(p: ChartPointXY): string {
  return `${(p.x * 1000).toFixed(1)} ${((1 - p.y) * 1000).toFixed(1)}`;
}

function path(points: readonly ChartPointXY[]): string {
  if (points.length === 0) return '';
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${boxPoint(p)}`).join(' ');
}

/** A tick's figures: compact (`5k`) on an axis that reaches ten thousand, so every tick reads at one magnitude. */
function tickFigures(value: number, compact: boolean): string {
  if (!Number.isFinite(value) || !compact || Math.abs(value) < 1000 || Math.abs(value) >= 1e15) return formatNumber(value);
  const abs = Math.abs(value);
  const tiers: readonly [number, string][] = [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']];
  for (let i = 0; i < tiers.length; i += 1) {
    const [size, suffix] = tiers[i]!;
    if (abs < size) continue;
    const scaled = Number((abs / size).toFixed(1));
    if (scaled >= 1000 && i > 0) {
      const text = `${Number((abs / tiers[i - 1]![0]).toFixed(1))}${tiers[i - 1]![1]}`;
      return value < 0 ? `${MINUS}${text}` : text;
    }
    const text = `${scaled}${suffix}`;
    return value < 0 ? `${MINUS}${text}` : text;
  }
  return formatNumber(value);
}

/** A tick's label: the figures, with the unit only where it attaches (a currency, %, degrees). */
function tickLabel(value: number, unit: string | null, compact: boolean): string {
  if (!Number.isFinite(value)) return '–';
  const figures = tickFigures(value, compact);
  if (!unit) return figures;
  const parts = valueParts(value, unit);
  if (parts.prefix) return figures.startsWith(MINUS) ? `${MINUS}${parts.prefix}${figures.slice(1)}` : `${parts.prefix}${figures}`;
  return parts.suffix && !parts.spaced ? `${figures}${parts.suffix}` : figures;
}

/** The characters an x axis holds on a phone-width card (a plot about 260 px wide, a mono figure about 6.5 px). */
const AXIS_CHARS = 38;

/**
 * Which x labels to draw (the stated rule): all n of them when they fit a phone-width axis side by
 * side, one character between neighbours (n x widest + n - 1 <= AXIS_CHARS, n at most seven); else a thinned axis
 * of at most min(MAX_X_TICKS, AXIS_CHARS / (widest + 2)) labels (two characters of air each, never under two),
 * evenly spaced when the count allows, the first and the last always among them. Bug 2034: the old all-fit test
 * (two characters a label) dropped one of four eight-character regions.
 */
function tickIndices(labels: readonly string[]): number[] {
  const count = labels.length;
  let widest = 1;
  for (const label of labels) {
    const len = [...label].length;
    if (len > widest) widest = len;
  }
  if (count <= 7 && count * (widest + 1) - 1 <= AXIS_CHARS) return Array.from({ length: count }, (_, i) => i);
  const fits = Math.max(2, Math.min(7, Math.floor(AXIS_CHARS / (widest + 2))));
  if (count <= fits) return Array.from({ length: count }, (_, i) => i);
  const most = Math.min(fits, MAX_X_TICKS);
  let k = most;
  for (let candidate = most; candidate >= 3; candidate -= 1) {
    if ((count - 1) % (candidate - 1) === 0) { k = candidate; break; }
  }
  return [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (count - 1)) / (k - 1))))];
}

/** The chart's frame: its mark, unit, value count and the x position of a value. */
type Frame = {
  block: ChartBlock;
  mark: ChartMark;
  unit: string | null;
  count: number;
  stacked: boolean;
  slotted: boolean;
  valueAt: (series: number, index: number) => number;
  columnSum: (index: number) => number;
  centerX: (index: number) => number;
};

function clampFinite(value: number): number {
  if (Number.isFinite(value)) return value;
  return value > 0 ? Number.MAX_VALUE : -Number.MAX_VALUE;
}

function isChartMark(value: unknown): value is ChartMark {
  return typeof value === 'string' && MARKS.some((m) => m === value);
}

function checked(block: ChartBlock): void {
  if (!isPlainObj(block)) throw new Error('a chart needs an object');
  const mark = ownField(block, 'mark');
  if (!isChartMark(mark)) throw new Error(`unknown chart mark ${String(mark)}`);
  const seriesList = ownField(block, 'series');
  if (!Array.isArray(seriesList) || seriesList.length === 0 || seriesList.length > MAX_CHART_SERIES) {
    throw new Error('a chart needs a bounded series list');
  }
  for (let i = 0; i < seriesList.length; i += 1) {
    if (!Object.hasOwn(seriesList, i) || !isPlainObj(seriesList[i])) throw new Error('a series needs a label and finite values');
    const series: object = seriesList[i];
    if (typeof ownField(series, 'label') !== 'string' || !finiteList(ownField(series, 'values'))) {
      throw new Error('a series needs a label and finite values');
    }
  }
}

function frameOf(block: ChartBlock): Frame {
  const rawMark = ownField(block, 'mark');
  const mark: ChartMark = isChartMark(rawMark) ? rawMark : 'bar';
  let count = 0;
  for (const s of block.series) if (s.values.length > count) count = s.values.length;
  const slotted = mark === 'bar' || mark === 'step';
  const valueAt = (s: number, i: number): number => {
    const vals = block.series[s]!.values;
    return i < vals.length ? vals[i]! : 0;
  };
  const edge = (i: number) => (count === 1 ? 0.5 : i / (count - 1));
  const rawUnit = ownField(block, 'unit');
  return {
    block,
    mark,
    unit: typeof rawUnit === 'string' ? stripControls(rawUnit) : null,
    count,
    stacked: ownField(block, 'stacked') === true && (mark === 'bar' || mark === 'area'),
    slotted,
    valueAt,
    columnSum: (i) => clampFinite(block.series.reduce((sum, _, s) => sum + valueAt(s, i), 0)),
    centerX: (i) => (slotted ? (i + 0.5) / count : edge(i)),
  };
}

function stackedValues(f: Frame): number[] {
  const out: number[] = [];
  for (let i = 0; i < f.count; i += 1) {
    let sum = 0;
    for (let s = 0; s < f.block.series.length; s += 1) {
      sum = clampFinite(sum + f.valueAt(s, i));
      out.push(sum);
    }
  }
  return out;
}

/** The value axis: the values (or the stacks' sums), the threshold and the band; bars, areas and steps keep zero. */
function scaleOf(f: Frame): NiceScale {
  const { block, mark } = f;
  const all = f.stacked ? stackedValues(f) : block.series.flatMap((s) => s.values);
  const rawThresh = ownField(block, 'threshold');
  const rawBand = ownField(block, 'band');
  const extras = [
    isPlainObj(rawThresh) ? ownField(rawThresh, 'value') : undefined,
    isPlainObj(rawBand) ? ownField(rawBand, 'from') : undefined,
    isPlainObj(rawBand) ? ownField(rawBand, 'to') : undefined,
  ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  let [lo, hi] = minMaxOf(all, extras);
  const nearZero = lo >= 0 && lo <= hi * 0.25;
  if (mark !== 'line' || nearZero) lo = Math.min(lo, 0);
  if (mark !== 'line') hi = Math.max(hi, 0);
  return niceScale(lo, hi, 4);
}

function yTicksOf(scale: NiceScale, unit: string | null): ChartYTick[] {
  const ticks = scale.ticks.length > 5 ? scale.ticks.filter((_, i) => i % 2 === 0 || i === scale.ticks.length - 1) : scale.ticks;
  const compact = ticks.some((value) => Math.abs(value) >= 10_000);
  return ticks.map((value) => ({ value, label: tickLabel(value, unit, compact), y: unitY(value, scale) }));
}

/** An index into the values, or null. */
function indexIn(value: unknown, count: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < count ? value : null;
}

/** The highlighted index: the block's, else (a single-series bar chart) its last value that is not a forecast. */
function highlightIndexOf(f: Frame, forecastIndex: number | null): number | null {
  const named = indexIn(ownField(f.block, 'highlight'), f.count);
  if (named !== null || f.mark !== 'bar' || f.block.series.length !== 1) return named;
  const actual = forecastIndex ?? f.count;
  return actual > 0 ? actual - 1 : null;
}

/** Bars: one slot per value; grouped series side by side, stacked ones on each other. */
function barsOf(f: Frame, scale: NiceScale, highlight: number | null, forecastIndex: number | null): ChartBar[] {
  if (f.mark !== 'bar') return [];
  const share = f.count <= 12 ? 0.56 : f.count <= 40 ? 0.7 : 0.8;
  const width = share / f.count;
  const seriesCount = f.block.series.length;
  const floor = unitY(Math.max(0, scale.min), scale);
  const bars: ChartBar[] = [];
  for (let i = 0; i < f.count; i += 1) {
    const left = (i + 0.5) / f.count - width / 2;
    let base = 0;
    for (let s = 0; s < seriesCount; s += 1) {
      const value = f.valueAt(s, i);
      const common = { index: i, series: s, value, highlighted: i === highlight, forecast: forecastIndex !== null && i >= forecastIndex };
      if (f.stacked) {
        const nextBase = clampFinite(base + value);
        bars.push({ ...common, x0: left, x1: left + width, y0: unitY(base, scale), y1: unitY(nextBase, scale), top: s === seriesCount - 1 });
        base = nextBase;
      } else {
        const sub = width / seriesCount;
        bars.push({ ...common, x0: left + s * sub, x1: left + (s + 1) * sub, y0: floor, y1: unitY(value, scale), top: true });
      }
    }
  }
  return bars;
}

/** The points a series' path runs through (a step holds each value across its slot). */
function drawnPoints(f: Frame, tops: readonly number[], scale: NiceScale): ChartPointXY[] {
  if (f.mark !== 'step') return tops.map((value, i) => ({ x: f.centerX(i), y: unitY(value, scale) }));
  return tops.flatMap((value, i) => [{ x: i / f.count, y: unitY(value, scale) }, { x: (i + 1) / f.count, y: unitY(value, scale) }]);
}

/** A path split at the forecast: the solid part up to it, the dashed tail from it ('' when there is none). */
function splitPaths(f: Frame, drawn: readonly ChartPointXY[], forecastIndex: number | null): { solid: string; dashed: string } {
  if (forecastIndex === null) return { solid: path(drawn), dashed: '' };
  const step = f.mark === 'step';
  const split = step ? forecastIndex * 2 : forecastIndex;
  const solid = split === 0 ? '' : path(drawn.slice(0, step ? split : split + 1));
  const dashed = path(drawn.slice(step && split > 0 ? split - 1 : split));
  return { solid, dashed };
}

/** Lines, areas and steps: a path per series, split at the forecast. */
function linesOf(f: Frame, scale: NiceScale, forecastIndex: number | null): ChartLine[] {
  if (f.mark === 'bar') return [];
  const lines: ChartLine[] = [];
  let below = Array.from({ length: f.count }, () => 0);
  const base = unitY(Math.max(0, scale.min), scale);
  f.block.series.forEach((series, s) => {
    const tops = Array.from({ length: f.count }, (_, i) => clampFinite((f.stacked ? below[i]! : 0) + f.valueAt(s, i)));
    const points = tops.map((value, i) => ({ x: f.centerX(i), y: unitY(value, scale) }));
    const { solid, dashed } = splitPaths(f, drawnPoints(f, tops, scale), forecastIndex);
    const floor = f.stacked ? below.map((value, i) => ({ x: f.centerX(i), y: unitY(value, scale) })) : points.map((p) => ({ x: p.x, y: base }));
    const area = f.mark === 'area' ? `${path(points)} ${[...floor].reverse().map((p) => `L${boxPoint(p)}`).join(' ')} Z` : null;
    lines.push({ series: s, label: stripControls(series.label), points, solid, dashed, area, lastText: formatValue(series.values.at(-1)!, f.unit) });
    if (f.stacked) below = tops;
  });
  return lines;
}

function xTicksOf(f: Frame): ChartXTick[] {
  const rawX = ownField(f.block, 'x');
  if (!Array.isArray(rawX) || rawX.length === 0 || rawX.length > MAX_CHART_POINTS) return [];
  const limit = Math.min(rawX.length, f.count);
  const labels: string[] = [];
  for (let i = 0; i < rawX.length; i += 1) {
    if (!Object.hasOwn(rawX, i)) return [];
    const item: unknown = rawX[i];
    if (typeof item !== 'string') return [];
    if (i < limit) labels.push(stripControls(item));
  }
  if (labels.length === 0) return [];
  return tickIndices(labels).map((index, i, list) => ({
    index, label: labels[index]!, x: f.centerX(index), first: i === 0, last: i === list.length - 1,
  }));
}

function legendOf(f: Frame): ChartLegendRow[] {
  return f.block.series.map((series, s): ChartLegendRow => (f.mark === 'bar'
    ? { series: s, label: stripControls(series.label), kind: 'total', text: formatValue(series.values.reduce((sum, v) => sum + v, 0), f.unit) }
    : { series: s, label: stripControls(series.label), kind: 'last', text: formatValue(series.values.at(-1)!, f.unit) }));
}

const LABEL_HEIGHT_Y = 0.16;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function labelWidthX(text: string): number {
  return Math.min(0.65, Math.max(0.14, [...text].length * 0.024 + 0.05));
}

function spanFor(x: number, width: number, align: 'start' | 'middle' | 'end'): [number, number] {
  if (align === 'start') return [x, x + width];
  if (align === 'end') return [x - width, x];
  return [x - width / 2, x + width / 2];
}

function intervalOverlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

function mergeIntervals(intervals: readonly [number, number][]): [number, number][] {
  const clipped = intervals
    .map(([a, b]): [number, number] => [clamp01(Math.min(a, b)), clamp01(Math.max(a, b))])
    .filter(([a, b]) => b > a)
    .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const merged: [number, number][] = [];
  for (const [a, b] of clipped) {
    const last = merged.at(-1);
    if (!last || a > last[1]) merged.push([a, b]);
    else if (b > last[1]) last[1] = b;
  }
  return merged;
}

function clearGaps(obstacles: readonly [number, number][]): [number, number][] {
  const merged = mergeIntervals(obstacles);
  const gaps: [number, number][] = [];
  let cursor = 0;
  for (const [a, b] of merged) {
    if (a > cursor) gaps.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < 1) gaps.push([cursor, 1]);
  return gaps;
}

function highlightBox(h: NonNullable<ChartModel['highlight']>): { x0: number; x1: number; y0: number; y1: number } {
  const w = labelWidthX(h.text);
  const [rawX0, rawX1] = spanFor(h.x, w, h.align);
  const y0 = h.place === 'inside' ? Math.max(0, h.y - LABEL_HEIGHT_Y) : h.y;
  const y1 = h.place === 'inside' ? h.y : Math.min(1, h.y + LABEL_HEIGHT_Y);
  return { x0: clamp01(rawX0), x1: clamp01(rawX1), y0, y1 };
}

type ThresholdCandidate = {
  x: number;
  align: 'start' | 'middle' | 'end';
  side: 'above' | 'below';
  outOfBounds: number;
  highlightOverlap: number;
  barOverlap: number;
  sideRank: number;
  gapWidth: number;
  anchorRank: number;
};

function compareThresholdCandidates(a: ThresholdCandidate, b: ThresholdCandidate): number {
  if (a.outOfBounds !== b.outOfBounds) return a.outOfBounds - b.outOfBounds;
  const aHi = a.highlightOverlap > 1e-6 ? 1 : 0;
  const bHi = b.highlightOverlap > 1e-6 ? 1 : 0;
  if (aHi !== bHi) return aHi - bHi;
  if (a.highlightOverlap !== b.highlightOverlap) return a.highlightOverlap - b.highlightOverlap;
  const aBar = a.barOverlap > 1e-6 ? 1 : 0;
  const bBar = b.barOverlap > 1e-6 ? 1 : 0;
  if (aBar !== bBar) return aBar - bBar;
  if (a.barOverlap !== b.barOverlap) return a.barOverlap - b.barOverlap;
  if (a.sideRank !== b.sideRank) return a.sideRank - b.sideRank;
  if (a.gapWidth !== b.gapWidth) return b.gapWidth - a.gapWidth;
  if (a.anchorRank !== b.anchorRank) return a.anchorRank - b.anchorRank;
  return a.x - b.x;
}

function scoreThresholdCandidate(
  x: number,
  align: 'start' | 'middle' | 'end',
  side: 'above' | 'below',
  width: number,
  outOfBounds: number,
  mergedBars: readonly [number, number][],
  hSpan: readonly [number, number] | null,
  gapWidth: number,
  anchorRank: number,
): ThresholdCandidate {
  const [rawX0, rawX1] = spanFor(x, width, align);
  const clampedX0 = clamp01(rawX0);
  const clampedX1 = clamp01(rawX1);
  let barOverlap = Math.max(0, -rawX0) + Math.max(0, rawX1 - 1);
  for (const [b0, b1] of mergedBars) barOverlap += intervalOverlap(clampedX0, clampedX1, b0, b1);
  const highlightOverlap = hSpan ? intervalOverlap(clampedX0, clampedX1, hSpan[0], hSpan[1]) : 0;
  return {
    x: clamp01(x),
    align,
    side,
    outOfBounds,
    highlightOverlap,
    barOverlap,
    sideRank: side === 'above' ? 0 : 1,
    gapWidth,
    anchorRank,
  };
}

function collectSideThresholdCandidates(
  side: 'above' | 'below',
  y: number,
  width: number,
  bars: readonly ChartBar[],
  hBox: { x0: number; x1: number; y0: number; y1: number } | null,
): ThresholdCandidate[] {
  const bandY0 = side === 'above' ? y : y - LABEL_HEIGHT_Y;
  const bandY1 = side === 'above' ? y + LABEL_HEIGHT_Y : y;
  const outOfBounds = bandY0 < -1e-6 || bandY1 > 1 + 1e-6 ? 1 : 0;
  const barObstacles: [number, number][] = [];
  for (const bar of bars) {
    if (bar.y1 > bandY0 + 0.005 && bar.y0 < bandY1 - 0.005) barObstacles.push([bar.x0, bar.x1]);
  }
  const hSpan: [number, number] | null =
    hBox !== null && intervalOverlap(bandY0, bandY1, hBox.y0, hBox.y1) > 0.005 ? [hBox.x0, hBox.x1] : null;
  const allObstacles: [number, number][] = hSpan ? [...barObstacles, hSpan] : barObstacles;
  const gaps = clearGaps(allObstacles);
  const mergedBars = mergeIntervals(barObstacles);
  const out: ThresholdCandidate[] = [];
  const add = (x: number, align: 'start' | 'middle' | 'end', gapWidth: number, anchorRank: number): void => {
    out.push(scoreThresholdCandidate(x, align, side, width, outOfBounds, mergedBars, hSpan, gapWidth, anchorRank));
  };
  for (const [g0, g1] of gaps) {
    const gw = g1 - g0;
    if (g0 <= 1e-6) add(0, 'start', gw, 0);
    else if (g1 >= 1 - 1e-6) add(1, 'end', gw, 1);
    else add((g0 + g1) / 2, 'middle', gw, 2);
  }
  add(0, 'start', 0, 0);
  add(1, 'end', 0, 1);
  add(0.5, 'middle', 0, 2);
  return out;
}

function thresholdOf(
  f: Frame,
  scale: NiceScale,
  bars: readonly ChartBar[],
  highlight: ChartModel['highlight'],
): ChartModel['threshold'] {
  const threshold = ownField(f.block, 'threshold');
  if (!isPlainObj(threshold)) return null;
  const val = ownField(threshold, 'value');
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  const y = unitY(val, scale);
  const rawLabel = ownField(threshold, 'label');
  const label = typeof rawLabel === 'string' ? stripControls(rawLabel) : null;
  const text = formatValue(val, f.unit);
  const width = labelWidthX(label ? `${label} ${text}` : text);
  const hBox = highlight ? highlightBox(highlight) : null;
  const candidates = [
    ...collectSideThresholdCandidates('above', y, width, bars, hBox),
    ...collectSideThresholdCandidates('below', y, width, bars, hBox),
  ];
  candidates.sort(compareThresholdCandidates);
  const best = candidates[0]!;
  return { y, label, text, labelX: best.x, labelAlign: best.align, labelSide: best.side };
}

function bandOf(f: Frame, scale: NiceScale): ChartModel['band'] {
  const band = ownField(f.block, 'band');
  if (!isPlainObj(band)) return null;
  const from = ownField(band, 'from');
  const to = ownField(band, 'to');
  if (typeof from !== 'number' || !Number.isFinite(from) || typeof to !== 'number' || !Number.isFinite(to)) return null;
  const rawLabel = ownField(band, 'label');
  return {
    y0: unitY(Math.min(from, to), scale),
    y1: unitY(Math.max(from, to), scale),
    label: typeof rawLabel === 'string' ? stripControls(rawLabel) : null,
  };
}

type HorizontalAlign = 'start' | 'middle' | 'end';

const HIGHLIGHT_ALIGN_ORDER: Readonly<Record<HorizontalAlign, readonly HorizontalAlign[]>> = {
  start: ['start', 'middle', 'end'],
  middle: ['middle', 'start', 'end'],
  end: ['end', 'middle', 'start'],
};

function scoreHighlightAlign(
  x: number,
  width: number,
  align: HorizontalAlign,
  obstacles: readonly [number, number][],
): number {
  const [rawX0, rawX1] = spanFor(x, width, align);
  const overflow = Math.max(0, -rawX0) + Math.max(0, rawX1 - 1);
  const x0 = clamp01(rawX0);
  const x1 = clamp01(rawX1);
  let overlap = 0;
  for (const [b0, b1] of obstacles) overlap += intervalOverlap(x0, x1, b0, b1);
  return overlap + overflow * 2;
}

function chooseHighlightAlign(
  x: number,
  y: number,
  width: number,
  index: number,
  edgeAlign: HorizontalAlign,
  bars: readonly ChartBar[],
): HorizontalAlign {
  const bandY0 = y + 0.01;
  const bandY1 = y + LABEL_HEIGHT_Y;
  const obstacles: [number, number][] = [];
  for (const bar of bars) {
    if (bar.index !== index && bar.y1 > bandY0 && bar.y0 < bandY1) obstacles.push([bar.x0, bar.x1]);
  }
  if (obstacles.length === 0) return edgeAlign;
  const merged = mergeIntervals(obstacles);
  let bestAlign = edgeAlign;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const align of HIGHLIGHT_ALIGN_ORDER[edgeAlign]) {
    const score = scoreHighlightAlign(x, width, align, merged);
    if (score + 1e-6 < bestScore) {
      bestScore = score;
      bestAlign = align;
    }
  }
  return bestAlign;
}

function highlightOf(
  f: Frame,
  scale: NiceScale,
  index: number | null,
  bars: readonly ChartBar[],
): ChartModel['highlight'] {
  if (index === null) return null;
  const value = f.stacked ? f.columnSum(index) : f.valueAt(0, index);
  const x = f.centerX(index);
  const y = unitY(value, scale);
  const text = formatValue(value, f.unit);
  const edgeAlign: HorizontalAlign = x < 0.08 ? 'start' : x > 0.92 ? 'end' : 'middle';
  const place: 'above' | 'inside' =
    f.mark === 'bar' && y > 1 - LABEL_HEIGHT_Y && y >= LABEL_HEIGHT_Y + 0.06 ? 'inside' : 'above';
  const align =
    f.mark === 'bar' && place === 'above'
      ? chooseHighlightAlign(x, y, labelWidthX(text), index, edgeAlign, bars)
      : edgeAlign;
  return { index, x, y, text, align, place };
}

/** Lay out a chart block. Throws on a body it cannot draw (the drawer then draws the block's text). */
export function chartModel(block: ChartBlock): ChartModel {
  checked(block);
  const f = frameOf(block);
  const scale = scaleOf(f);
  const forecastIndex = indexIn(ownField(block, 'forecast_from'), f.count);
  const forecastX = forecastIndex === null ? 0 : f.slotted ? forecastIndex / f.count : f.centerX(forecastIndex);
  const highlightIndex = highlightIndexOf(f, forecastIndex);
  const bars = barsOf(f, scale, highlightIndex, forecastIndex);
  const highlight = highlightOf(f, scale, highlightIndex, bars);
  return {
    mark: f.mark,
    stacked: f.stacked,
    unit: f.unit,
    count: f.count,
    yMin: scale.min,
    yMax: scale.max,
    yTicks: yTicksOf(scale, f.unit),
    xTicks: xTicksOf(f),
    bars,
    lines: linesOf(f, scale, forecastIndex),
    threshold: thresholdOf(f, scale, bars, highlight),
    band: bandOf(f, scale),
    forecast: forecastIndex === null ? null : { index: forecastIndex, x: forecastX },
    highlight,
    legend: legendOf(f),
  };
}
