// `heatmap.v1` — one cell per (row, column), its
// strength the value's place between the body's min and max (fill-opacity;
// the theme owns the color through CSS). Row labels down the left, the first
// and last column labels under the grid, every value in a <title>. Plain SVG;
// pure, no hooks (see BarChart). The gateway bounds the grid (≤ 48 columns,
// ≤ 24 rows, ≤ 600 cells).
import type { HeatmapSpec } from '@voidfab/vulpine-protocol';
import { cleanDisplayText } from '../displaySanitize';
import { shortNumber } from './shapes';

const WIDTH = 360;
const LABEL_W = 72;
const PAD = 4;
const FOOT = 14;

export function HeatmapChart({ spec }: { spec: HeatmapSpec }) {
  const xLabels = spec.x_labels.map(cleanDisplayText);
  const yLabels = spec.y_labels.map(cleanDisplayText);
  const columns = xLabels.length;
  const rows = yLabels.length;
  const values = spec.cells.flat();
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const cellW = (WIDTH - LABEL_W - PAD * 2) / columns;
  const cellH = Math.max(8, Math.min(22, cellW));
  const height = PAD * 2 + rows * cellH + FOOT;
  const cleanUnit = spec.unit ? cleanDisplayText(spec.unit) : '';
  const unit = cleanUnit ? ` ${cleanUnit}` : '';
  const title = spec.title ? cleanDisplayText(spec.title) : '';
  return <svg
    className="renderHeatmap"
    data-kind="heatmap.v1"
    viewBox={`0 0 ${WIDTH} ${height}`}
    role="img"
    aria-label={title || 'Heatmap'}
  >
    {yLabels.map((label, row) => <g key={`${row}-${label}`} className="renderHeatRow">
      <text className="renderLabel" x={LABEL_W - 6} y={PAD + row * cellH + cellH / 2} textAnchor="end" dominantBaseline="middle">{label}</text>
      {spec.cells[row]!.map((value, column) => <rect
        key={column}
        className="renderHeatCell"
        x={LABEL_W + PAD + column * cellW}
        y={PAD + row * cellH}
        width={Math.max(1, cellW - 1)}
        height={Math.max(1, cellH - 1)}
        fillOpacity={(0.08 + 0.92 * ((value - min) / span)).toFixed(2)}
      >
        <title>{`${label}, ${xLabels[column]}: ${shortNumber(value)}${unit}`}</title>
      </rect>)}
    </g>)}
    <text className="renderValue" x={LABEL_W + PAD} y={height - 3} textAnchor="start">{xLabels[0]}</text>
    <text className="renderValue" x={WIDTH - PAD} y={height - 3} textAnchor="end">{xLabels[columns - 1]}</text>
  </svg>;
}
