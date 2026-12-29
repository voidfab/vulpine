// `line.v1` (axes: the min and max of each axis as text) and
// `sparkline.v1` (the trend alone). Plain SVG polylines; the gateway has
// already downsampled a long series (LTTB), so every point is drawn. Pure: no
// hooks (see BarChart).
import type { ChartSpec } from '@voidfab/vulpine-protocol';
import { cleanDisplayText } from '../displaySanitize';
import { seriesPoints, shortNumber } from './shapes';

export function LineChart({ spec, sparkline = false }: { spec: ChartSpec; sparkline?: boolean }) {
  const width = sparkline ? 160 : 360;
  const height = sparkline ? 36 : 180;
  const pad = sparkline ? 2 : 24;
  const all = spec.series.map(seriesPoints);
  const xs = all.flat().map((point) => point.x);
  const ys = all.flat().map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  const sx = (x: number) => pad + ((x - minX) / spanX) * (width - pad * 2);
  const sy = (y: number) => height - pad - ((y - minY) / spanY) * (height - pad * 2);
  const kind = sparkline ? 'sparkline.v1' : 'line.v1';
  const title = spec.title ? cleanDisplayText(spec.title) : '';
  return <svg className={sparkline ? 'renderSparkline' : 'renderLine'} data-kind={kind} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title || (sparkline ? 'Sparkline' : 'Line chart')}>
    {!sparkline && <g className="renderAxes">
      <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} />
      <line x1={pad} y1={pad} x2={pad} y2={height - pad} />
      <text className="renderValue" x={pad - 3} y={pad} textAnchor="end" dominantBaseline="middle">{shortNumber(maxY)}</text>
      <text className="renderValue" x={pad - 3} y={height - pad} textAnchor="end" dominantBaseline="middle">{shortNumber(minY)}</text>
      <text className="renderValue" x={pad} y={height - pad + 12} textAnchor="start">{shortNumber(minX)}</text>
      <text className="renderValue" x={width - pad} y={height - pad + 12} textAnchor="end">{shortNumber(maxX)}</text>
    </g>}
    {all.map((points, index) => <polyline
      key={index}
      className="renderLinePath"
      data-series={index}
      fill="none"
      points={points.map((point) => `${sx(point.x).toFixed(1)},${sy(point.y).toFixed(1)}`).join(' ')}
    >
      <title>{cleanDisplayText(spec.series[index]!.label)}</title>
    </polyline>)}
  </svg>;
}
