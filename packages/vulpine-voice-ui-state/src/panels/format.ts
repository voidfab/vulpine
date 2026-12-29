// The panel kit's number formatting. The producer sends finite numbers; the client formats them (compact above
// ten thousand, grouped below, two significant digits under one), puts the unit where it belongs and draws them in
// tabular mono. A text value (a duration, a name) is drawn as given.
import type { PanelValue } from './contract';
import { clip, stripControls } from '../sanitizeText';

export { clip };

export function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isPlainObj(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function ownField(obj: object, key: string): unknown {
  return Object.hasOwn(obj, key) ? Reflect.get(obj, key) : undefined;
}

export function isDenseArray(value: unknown, max?: number): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  if (max !== undefined && value.length > max) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) return false;
  }
  return true;
}

/** The true minus sign: a hyphen is shorter than the figures in a tabular face. */
export const MINUS = '−';

/** Units drawn before the number, with no space. */
const PREFIX_UNITS = new Set(['$', '€', '£']);

/** A unit drawn right after the number, with no space: `%` and the degree units. */
function attaches(unit: string): boolean {
  return unit === '%' || unit.startsWith('°') || unit === '×';
}

function trimZeros(text: string): string {
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

function grouped(integer: number): string {
  return String(integer).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const COMPACT: readonly [number, string][] = [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']];

/** The magnitude of a number as drawn (no sign). */
function magnitude(abs: number): string {
  if (abs === 0) return '0';
  if (abs >= 1e15) return abs.toExponential(1);
  if (abs >= 10_000) {
    for (let i = 0; i < COMPACT.length; i += 1) {
      const [size, suffix] = COMPACT[i]!;
      if (abs < size) continue;
      const scaled = Number((abs / size).toFixed(1));
      // 999,999 rounds to 1000.0k: that is 1M
      if (scaled >= 1000 && i > 0) return `${trimZeros((abs / COMPACT[i - 1]![0]).toFixed(1))}${COMPACT[i - 1]![1]}`;
      return `${trimZeros(scaled.toFixed(1))}${suffix}`;
    }
  }
  if (abs >= 1000) return grouped(Math.round(abs));
  if (abs >= 100) {
    const rounded = Math.round(abs);
    return rounded >= 1000 ? grouped(rounded) : String(rounded);
  }
  if (abs >= 10) return trimZeros(abs.toFixed(1));
  if (abs >= 1) return trimZeros(abs.toFixed(2));
  const decimals = Math.min(8, 1 - Math.floor(Math.log10(abs)));
  return trimZeros(abs.toFixed(decimals));
}

/** A number as drawn: compact, grouped, the true minus. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '–';
  const text = magnitude(Math.abs(value));
  return value < 0 && text !== '0' ? `${MINUS}${text}` : text;
}

/** A value split for drawing: the sign-and-currency prefix, the figures, the unit and whether a space parts them. */
export type ValueParts = {
  prefix: string;
  number: string;
  suffix: string;
  /** A space between the number and the suffix (`212 GB`), none for `%` and degrees (`61%`, `18°C`). */
  spaced: boolean;
  /** False for a text value (`6d 4h`), which is drawn as given. */
  numeric: boolean;
  text: string;
};

function join(parts: Omit<ValueParts, 'text'>): string {
  const sign = parts.number.startsWith(MINUS) ? MINUS : '';
  const figures = sign ? parts.number.slice(1) : parts.number;
  const head = parts.prefix ? `${sign}${parts.prefix}${figures}` : parts.number;
  if (!parts.suffix) return head;
  return parts.spaced ? `${head} ${parts.suffix}` : `${head}${parts.suffix}`;
}

/** A value's parts, its unit placed: currency before, `%` and degrees attached after, any other unit after a space. */
export function valueParts(value: PanelValue, unit?: string | null): ValueParts {
  const u = typeof unit === 'string' ? stripControls(unit).trim() : '';
  const numeric = typeof value === 'number';
  if (numeric && !Number.isFinite(value)) {
    return { prefix: '', number: '–', suffix: '', spaced: false, numeric: true, text: '–' };
  }
  const number = numeric
    ? formatNumber(value)
    : typeof value === 'string'
      ? stripControls(value)
      : typeof value === 'boolean' || typeof value === 'bigint'
        ? String(value)
        : '';
  const prefix = numeric && PREFIX_UNITS.has(u) ? u : '';
  const suffix = prefix ? '' : u;
  const parts = { prefix, number, suffix, spaced: suffix !== '' && !attaches(suffix), numeric };
  return { ...parts, text: join(parts) };
}

/** A value with its unit, as one string. */
export function formatValue(value: PanelValue, unit?: string | null): string {
  return valueParts(value, unit).text;
}

/** A change with its sign always shown (`+3`, `−14 GB`, `±0`). */
export function formatDelta(delta: number, unit?: string | null): string {
  if (!Number.isFinite(delta)) return '–';
  const parts = valueParts(Math.abs(delta), unit);
  const sign = parts.number === '0' ? '±' : delta > 0 ? '+' : delta < 0 ? MINUS : '±';
  const head = `${sign}${parts.prefix}${parts.number}`;
  if (!parts.suffix) return head;
  return parts.spaced ? `${head} ${parts.suffix}` : `${head}${parts.suffix}`;
}

/** A share of one as a whole percent (`0.42` → `42%`). */
export function formatShare(fraction: number): string {
  if (!Number.isFinite(fraction)) return '–';
  const pct = Math.round(Math.max(0, fraction) * 100);
  if (!Number.isFinite(pct)) return '–';
  return `${pct}%`;
}
