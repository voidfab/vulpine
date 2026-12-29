// Shape guards for the render frame's bodies. The gateway has
// already checked a body against its kind (the protocol crate `validate_render`);
// these guards keep a renderer from drawing a body of the wrong shape (a newer
// gateway, a hand-built frame) — the registry shows the fallback card instead.
import type { ChartPoint, ChartSeries, ChartSpec, HeatmapSpec, RenderData, TableSpec } from '@voidfab/vulpine-protocol';
import { isPlainObject, ownProp } from '../portrait/webpSidecar';

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isOptionalString = (value: unknown): boolean => value == null || typeof value === 'string';

function isDenseArrayOf(value: unknown, check: (item: unknown) => boolean): value is unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) return false;
    let item: unknown;
    try {
      item = value[i];
    } catch {
      // REASON: Poisoned array index getters on untrusted render payloads fail closed.
      return false;
    }
    if (!check(item)) return false;
  }
  return true;
}

function isChartPoint(value: unknown): value is ChartPoint {
  return isPlainObject(value) && isFiniteNumber(ownProp(value, 'x')) && isFiniteNumber(ownProp(value, 'y'));
}

function isSeries(value: unknown): value is ChartSeries {
  if (!isPlainObject(value) || typeof ownProp(value, 'label') !== 'string') return false;
  const values = ownProp(value, 'values');
  const points = ownProp(value, 'points');
  const hasValues = isDenseArrayOf(values, isFiniteNumber);
  const hasPoints = isDenseArrayOf(points, isChartPoint);
  return (hasValues && points == null) || (hasPoints && values == null);
}

export function isChartSpec(data: RenderData): data is ChartSpec {
  if (!isPlainObject(data)) return false;
  return isDenseArrayOf(ownProp(data, 'series'), isSeries)
    && isOptionalString(ownProp(data, 'title'))
    && isOptionalString(ownProp(data, 'unit'));
}

export function isTableSpec(data: RenderData): data is TableSpec {
  if (!isPlainObject(data)) return false;
  const columns = ownProp(data, 'columns');
  if (!isDenseArrayOf(columns, isString)) return false;
  const width = columns.length;
  return isDenseArrayOf(
    ownProp(data, 'rows'),
    (row) => Array.isArray(row) && row.length === width && isDenseArrayOf(row, isString),
  );
}

/** A `heatmap.v1` body: labels on both axes, one row of finite cells
 * per row label, every row as wide as the column labels. */
export function isHeatmapSpec(data: RenderData): data is HeatmapSpec {
  if (!isPlainObject(data)) return false;
  const xLabels = ownProp(data, 'x_labels');
  const yLabels = ownProp(data, 'y_labels');
  if (!isDenseArrayOf(xLabels, isString) || xLabels.length === 0) return false;
  if (!isDenseArrayOf(yLabels, isString) || yLabels.length === 0) return false;
  const cells = ownProp(data, 'cells');
  return isDenseArrayOf(
    cells,
    (row) => Array.isArray(row) && row.length === xLabels.length && isDenseArrayOf(row, isFiniteNumber),
  )
    && cells.length === yLabels.length
    && isOptionalString(ownProp(data, 'title'))
    && isOptionalString(ownProp(data, 'unit'));
}

/** A series' points: its `points`, or its `values` at x = index. */
export function seriesPoints(series: ChartSeries): ChartPoint[] {
  if (series.points) return series.points;
  return (series.values ?? []).map((y, x) => ({ x, y }));
}

/** A series' y values. */
export function seriesValues(series: ChartSeries): number[] {
  return series.values ?? (series.points ?? []).map((point) => point.y);
}

/** A compact number label: 1234 → "1.2k". */
export function shortNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${Math.round(value / 1000)}k`;
  if (abs >= 1_000) return `${(value / 1000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
