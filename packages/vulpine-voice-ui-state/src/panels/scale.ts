// Round ticks for a chart's value axis, and the unit-box position of a value (0 at the bottom, 1 at the top).

import { isPlainObj, ownField } from './format';

export type NiceScale = { min: number; max: number; step: number; ticks: number[] };

const NICE = [1, 2, 2.5, 5, 10] as const;

function niceStep(span: number, count: number): number {
  const raw = span / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  if (!Number.isFinite(magnitude) || magnitude <= 0) return raw;
  const fraction = raw / magnitude;
  const nice = NICE.find((n) => n >= fraction - 1e-9) ?? 10;
  const step = nice * magnitude;
  return Number.isFinite(step) && step > 0 ? step : raw;
}

function decimalsOf(step: number): number {
  const text = String(step);
  if (text.includes('e') || text.includes('E')) return 0;
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : Math.min(10, text.length - dot - 1);
}

function roundTick(value: number, step: number, decimals: number): number {
  const rounded = step >= 1e-6 && step < 1e15 ? Number(value.toFixed(decimals)) : value;
  return rounded === 0 ? 0 : rounded;
}

function widenFlat(value: number, originalMin: number): [number, number] {
  const pad = Math.abs(value) * 0.2 || 1;
  let lo = Number.isFinite(value - pad) ? value - pad : -Number.MAX_VALUE;
  const hi = Number.isFinite(value + pad) ? value + pad : Number.MAX_VALUE;
  if (originalMin >= 0 && lo < 0) lo = 0;
  return [lo, hi];
}

function extremeScale(lo: number, hi: number): NiceScale {
  const mid = lo / 2 + hi / 2;
  const step = hi / 2 - lo / 2;
  const ticks = [lo === 0 ? 0 : lo, mid === 0 ? 0 : mid, hi === 0 ? 0 : hi];
  return { min: ticks[0]!, max: ticks[2]!, step: Number.isFinite(step) && step > 0 ? step : 1, ticks };
}

function buildTicks(start: number, end: number, step: number, decimals: number): number[] {
  const ticks: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    const next = start + i * step;
    if (!Number.isFinite(next) || next > end + step * 1e-6) break;
    const tick = roundTick(next, step, decimals);
    if (ticks.length === 0 || tick > ticks.at(-1)!) ticks.push(tick);
  }
  return ticks;
}

function normalizeBounds(min: number, max: number): [number, number] {
  let lo = Number.isFinite(min) ? min : 0;
  let hi = Number.isFinite(max) ? max : 1;
  if (hi < lo) [lo, hi] = [hi, lo];
  return hi === lo ? widenFlat(lo, min) : [lo, hi];
}

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function targetCount(count: number): number {
  return Number.isFinite(count) && count >= 1 ? Math.min(20, Math.floor(count)) : 4;
}

/** About `count` round intervals covering `min..max` (a flat range is widened so it still has a span). */
export function niceScale(min: number, max: number, count = 4): NiceScale {
  const [lo, hi] = normalizeBounds(min, max);
  const span = hi - lo;
  if (!Number.isFinite(span) || span <= 0) return extremeScale(lo, hi);
  const step = niceStep(span, targetCount(count));
  const decimals = decimalsOf(step);
  const start = Math.floor(lo / step + 1e-9) * step;
  const end = Math.ceil(hi / step - 1e-9) * step;
  const ticks = Number.isFinite(start) && Number.isFinite(end) ? buildTicks(start, end, step, decimals) : [];
  if (ticks.length < 2) return { min: cleanZero(lo), max: cleanZero(hi), step: span, ticks: [cleanZero(lo), cleanZero(hi)] };
  return { min: ticks[0]!, max: ticks.at(-1)!, step, ticks };
}

function allFinite(a: number, b: number, c: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c);
}

/** A value's height in the unit box of `scale` (clamped to 0..1). */
export function unitY(value: number, scale: Pick<NiceScale, 'min' | 'max'>): number {
  if (!isPlainObj(scale)) return 0;
  const min = ownField(scale, 'min');
  const max = ownField(scale, 'max');
  if (typeof value !== 'number' || typeof min !== 'number' || typeof max !== 'number') return 0;
  if (!allFinite(value, min, max) || max <= min) return 0;
  const span = max - min;
  const ratio = Number.isFinite(span)
    ? (value - min) / span
    : (value / 2 - min / 2) / (max / 2 - min / 2);
  if (!Number.isFinite(ratio)) return value >= max ? 1 : 0;
  return ratio <= 0 ? 0 : ratio >= 1 ? 1 : ratio;
}
