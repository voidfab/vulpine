// Full row headings above horizontal bars. The
// registry calls BarChart inside its guard; only the returned component uses
// hooks. Native SVG metrics, not a frame-specific character-width guess, own
// wrapping. Neither labels nor the frame's typography are shortened to fit.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChartSpec } from '@voidfab/vulpine-protocol';
import { cleanDisplayText } from '../displaySanitize';
import { seriesValues, shortNumber } from './shapes';

const WIDTH = 360;
const PAD = 6;
const CONTENT_W = WIDTH - PAD * 2;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
type Metrics = { x: number; y: number; width: number; height: number };
type Measure = (text: string) => Metrics;
type TextLine = { text: string; x: number; y: number };
type Row = { label: string; value: string; values: number[] };
type RowLayout = { label: TextLine[]; value: TextLine[]; top: number; height: number };
type Layout = { rows: RowLayout[]; height: number };

function wrap(text: string, measure: Measure): string[] {
  if (measure(text).width <= CONTENT_W) return [text];
  const lines: string[] = [];
  let line = '';
  for (const { segment } of graphemes.segment(text)) {
    if (line && measure(line + segment).width > CONTENT_W) {
      lines.push(line);
      line = '';
    }
    line += segment;
  }
  return [...lines, line];
}

function place(text: string, measure: Measure, top: number, end = false) {
  const lines = wrap(text, measure).map((text) => {
    const bounds = measure(text);
    const line = { text, x: (end ? WIDTH - PAD - bounds.width : PAD) - bounds.x, y: top - bounds.y };
    top += Math.max(14, bounds.height) + 2;
    return line;
  });
  return { lines, bottom: top - 2 };
}

function layoutRows(rows: Row[], label: Measure, value: Measure): Layout {
  let top = PAD;
  const placed = rows.map((row) => {
    const shared = label(row.label).width + value(row.value).width + PAD * 2 <= CONTENT_W;
    const heading = place(row.label, label, top);
    const total = place(row.value, value, shared ? top : heading.bottom + PAD, true);
    const plot = { label: heading.lines, value: total.lines, top: Math.max(heading.bottom, total.bottom) + PAD, height: Math.max(16, row.values.length * 3) };
    top = plot.top + plot.height + PAD;
    return plot;
  });
  return { rows: placed, height: rows.length ? top : PAD * 2 };
}

// A conservative server/first-render layout; the mounted SVG is measured in a
// layout effect before paint, then again when local fonts or its metrics change.
const fallbackMeasure: Measure = (text) => ({ x: 0, y: -11, width: Array.from(text).length * 11, height: 15 });

function svgMeasure(parent: SVGGElement, className: string) {
  const probe = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  probe.setAttribute('class', className);
  probe.setAttribute('xml:space', 'preserve');
  probe.style.visibility = 'hidden';
  parent.append(probe);
  const cache = new Map<string, Metrics>();
  const measure: Measure = (text) => {
    let bounds = cache.get(text);
    if (!bounds) {
      probe.textContent = text;
      const box = probe.getBBox();
      bounds = { x: box.x, y: box.y, width: box.width, height: box.height };
      cache.set(text, bounds);
    }
    return bounds;
  };
  return { measure, remove: () => probe.remove() };
}

function BarChartSvg({ spec }: { spec: ChartSpec }) {
  const svg = useRef<SVGSVGElement>(null);
  const unit = spec.unit ? cleanDisplayText(spec.unit) : '';
  const title = spec.title ? cleanDisplayText(spec.title) : '';
  const rows = useMemo(() => spec.series.map((series, index) => {
    const values = seriesValues(series);
    const total = values.reduce((sum, value) => sum + value, 0);
    return { label: cleanDisplayText(series.label), values, value: `${shortNumber(total)}${unit && index === 0 ? ` ${unit}` : ''}` };
  }), [spec, unit]);
  const initial = useMemo(() => layoutRows(rows, fallbackMeasure, fallbackMeasure), [rows]);
  const [measured, setMeasured] = useState<{ source: Row[]; layout: Layout; key: string } | null>(null);
  const layout = measured?.source === rows ? measured.layout : initial;
  const max = Math.max(1, ...rows.flatMap((row) => row.values.map((value) => Math.max(0, value))));

  useLayoutEffect(() => {
    const element = svg.current;
    const firstRow = element?.querySelector<SVGGElement>('.renderBarRow');
    if (!element || !firstRow || typeof firstRow.querySelector('text')?.getBBox !== 'function') return;
    let active = true;
    const update = () => {
      if (!active || !element.isConnected) return;
      const label = svgMeasure(firstRow, 'renderLabel');
      const value = svgMeasure(firstRow, 'renderValue');
      try {
        const next = layoutRows(rows, label.measure, value.measure);
        const key = JSON.stringify(next);
        setMeasured((previous) => previous?.source === rows && previous.key === key ? previous : { source: rows, layout: next, key });
      } finally {
        label.remove();
        value.remove();
      }
    };
    update();
    const fonts = element.ownerDocument.fonts;
    void fonts?.ready.then(update);
    fonts?.addEventListener('loadingdone', update);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(element);
    for (const text of firstRow.querySelectorAll('text')) observer?.observe(text);
    return () => {
      active = false;
      observer?.disconnect();
      fonts?.removeEventListener('loadingdone', update);
    };
  }, [rows]);

  return <svg ref={svg} className="renderBar" data-kind="bar.v1" viewBox={`0 0 ${WIDTH} ${layout.height}`} role="img" aria-label={title || 'Bar chart'}>
    {rows.map((row, index) => {
      const placed = layout.rows[index]!;
      const band = placed.height / Math.max(1, row.values.length);
      return <g key={`${index}-${row.label}`} className="renderBarRow">
        <text className="renderLabel" x={placed.label[0]!.x} y={placed.label[0]!.y} xmlSpace="preserve">
          {placed.label.map((line, slot) => <tspan key={slot} x={line.x} y={line.y}>{line.text}</tspan>)}
        </text>
        <text className="renderValue" x={placed.value[0]!.x} y={placed.value[0]!.y} xmlSpace="preserve">
          {placed.value.map((line, slot) => <tspan key={slot} x={line.x} y={line.y}>{line.text}</tspan>)}
        </text>
        <rect className="renderTrack" x={PAD} y={placed.top} width={CONTENT_W} height={placed.height} />
        {row.values.map((value, slot) => <rect
          key={slot}
          className="renderBarFill"
          x={PAD}
          y={placed.top + slot * band}
          width={Math.max(0, (Math.max(0, value) / max) * CONTENT_W)}
          height={Math.max(1, band - 1)}
        />)}
      </g>;
    })}
  </svg>;
}

/** Remains callable by the registry outside React's hook dispatcher. */
export function BarChart({ spec }: { spec: ChartSpec }) {
  return <BarChartSvg spec={spec} />;
}
