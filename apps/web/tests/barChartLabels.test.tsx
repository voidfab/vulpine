import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Window } from 'happy-dom';
import type { ChartSpec } from '@voidfab/vulpine-protocol';
import { BarChart } from '../src/render/BarChart';
import { drawRenderReceipt } from '../src/render/registry';
import { installDom, waitFor } from './dom/harness';

const sample: ChartSpec = {
  unit: 'events',
  series: [
    { label: 'gateway.owner-capacity', values: [6, 3, 1] },
    { label: 'gateway.room_speakers', values: [0] },
    { label: 'gateway.enrolled_gate', points: [{ x: 0, y: -2 }, { x: 1, y: 4 }] },
  ],
};

function chart(spec: ChartSpec) {
  const window = new Window();
  window.document.body.innerHTML = renderToStaticMarkup(BarChart({ spec }));
  return window.document.querySelector('svg')!;
}

describe('bar chart complete label layout', () => {
  test('puts full labels and totals above a full-width plot, not in guessed font-width columns', () => {
    const svg = chart(sample);
    const rows = [...svg.querySelectorAll('.renderBarRow')];
    expect(rows.length).toBe(3);
    for (const [index, row] of rows.entries()) {
      const label = row.querySelector('.renderLabel')!;
      const value = row.querySelector('.renderValue')!;
      const track = row.querySelector('.renderTrack')!;
      expect(label.textContent).toBe(sample.series[index]!.label);
      expect(Number(label.getAttribute('x'))).toBeGreaterThanOrEqual(6);
      expect(Number(track.getAttribute('x'))).toBe(6);
      expect(Number(track.getAttribute('width'))).toBe(348);
      expect(Number(label.getAttribute('y'))).toBeLessThan(Number(track.getAttribute('y')));
      expect(Number(value.getAttribute('y'))).toBeLessThan(Number(track.getAttribute('y')));
    }
    expect(rows.map(row => row.querySelector('.renderValue')!.textContent)).toEqual(['10 events', '0', '2']);
    expect(svg.querySelectorAll('.renderBarFill').length).toBe(6);
  });

  test('preserves literal long Unicode/markup-like labels and the complete unit', () => {
    const labels = ['gateway.部屋の話者_é_dé_👩🏽‍💻_محطة_' + 'W'.repeat(80), '<script>not markup</script>'];
    const unit = 'sustained events per interval';
    const svg = chart({ unit, series: labels.map(label => ({ label, values: [4] })) });
    expect([...svg.querySelectorAll('.renderLabel')].map(label => label.textContent)).toEqual(labels);
    expect(svg.querySelectorAll('script').length).toBe(0);
    expect(svg.querySelector('.renderValue')!.textContent).toBe(`4 ${unit}`);
    expect(svg.querySelectorAll('[textLength], [lengthAdjust], clipPath').length).toBe(0);
  });

  test('keeps empty charts finite and preserves the registry empty-body fallback', () => {
    const svg = chart({ series: [] });
    expect(svg.querySelectorAll('.renderBarRow').length).toBe(0);
    expect(svg.getAttribute('viewBox')).toBe('0 0 360 12');
    expect(drawRenderReceipt({ kind: 'bar.v1', data: { series: [] } }).receipt).toEqual({ outcome: 'refused', reason: 'bad_body' });
    expect(drawRenderReceipt({ kind: 'bar.v1', data: { series: [{ label: 'empty', values: [] }] } }).receipt).toEqual({ outcome: 'refused', reason: 'bad_body' });
  });

  test('keeps grouped bars inside their track and numeric proportions unchanged', () => {
    const svg = chart({ series: [{ label: 'group', values: [0, -3, 4, 8, ...Array.from({ length: 16 }, () => 2)] }] });
    const track = svg.querySelector('.renderTrack')!;
    const fills = [...svg.querySelectorAll('.renderBarFill')];
    const top = Number(track.getAttribute('y'));
    const bottom = top + Number(track.getAttribute('height'));
    expect(fills.length).toBe(20);
    expect(fills.slice(0, 4).map(fill => Number(fill.getAttribute('width')))).toEqual([0, 0, 174, 348]);
    for (const fill of fills) {
      expect(Number(fill.getAttribute('y'))).toBeGreaterThanOrEqual(top);
      expect(Number(fill.getAttribute('y')) + Number(fill.getAttribute('height'))).toBeLessThanOrEqual(bottom);
      expect(Number(fill.getAttribute('height'))).toBeGreaterThanOrEqual(1);
    }
  });

  test('keeps native text measurement and resize cleanup when FontFaceSet is unavailable', async () => {
    const dom = await installDom();
    const prototype = dom.window.SVGTextElement.prototype;
    const savedBounds = Object.getOwnPropertyDescriptor(prototype, 'getBBox');
    const savedObserver = globalThis.ResizeObserver;
    let resized: ResizeObserverCallback = () => {};
    let disconnected = 0;
    Object.defineProperty(dom.document, 'fonts', { configurable: true, value: undefined });
    Object.defineProperty(prototype, 'getBBox', { configurable: true, value: function (this: SVGTextElement) {
      return { x: -2, y: -12, width: (this.textContent ?? '').length * 8, height: 18 };
    } });
    class ObservedSize implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) { resized = callback; }
      observe() {}
      unobserve() {}
      disconnect() { disconnected++; }
    }
    globalThis.ResizeObserver = ObservedSize;
    try {
      const page = await dom.render(BarChart({ spec: sample }));
      await waitFor(() => page.host.querySelector('.renderLabel tspan')?.getAttribute('x') === '8');
      expect([...page.host.querySelectorAll('.renderLabel')].map(node => node.textContent)).toEqual(sample.series.map(series => series.label));
      resized([], /* SAFETY: test fixture narrows runtime value to asserted type */ {} as ResizeObserver);
      page.unmount();
      expect(disconnected).toBe(1);
      resized([], /* SAFETY: test fixture narrows runtime value to asserted type */ {} as ResizeObserver);
    } finally {
      await dom.uninstall();
      globalThis.ResizeObserver = savedObserver;
      if (savedBounds) Object.defineProperty(prototype, 'getBBox', savedBounds);
      else Reflect.deleteProperty(prototype, 'getBBox');
    }
  });

  test('remeasures native SVG text on font/size changes, keeps graphemes, and retires observers', async () => {
    const dom = await installDom();
    const prototype = dom.window.SVGTextElement.prototype;
    const savedBounds = Object.getOwnPropertyDescriptor(prototype, 'getBBox');
    const savedObserver = globalThis.ResizeObserver;
    const resize: ResizeObserverCallback[] = [];
    let width = 20;
    let measured = 0;
    let disconnected = 0;
    const segments = (text: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(part => part.segment);
    Object.defineProperty(prototype, 'getBBox', { configurable: true, value: function (this: SVGTextElement) {
      measured++;
      return { x: -2, y: -12, width: segments(this.textContent ?? '').length * width, height: 18 };
    } });
    class ObservedSize implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) { resize.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() { disconnected++; }
    }
    globalThis.ResizeObserver = ObservedSize;
    let loaded = () => {};
    const fonts = Object.assign(new EventTarget(), { ready: new Promise<void>(resolve => { loaded = resolve; }) });
    Object.defineProperty(dom.document, 'fonts', { configurable: true, value: fonts });
    try {
      const label = 'gateway.é_dé_👩🏽‍💻_محطة_' + 'W'.repeat(30);
      const spec = { series: [{ label, values: [7] }] };
      const result = drawRenderReceipt({ kind: 'bar.v1', data: spec });
      expect(result.receipt).toEqual({ outcome: 'drawn' });
      const page = await dom.render(result.element);
      const text = () => page.host.querySelector('.renderLabel')!;
      await waitFor(() => text().querySelector('tspan')?.getAttribute('x') === '8');
      expect(text().textContent).toBe(label);
      expect(text().querySelectorAll('tspan').length).toBeGreaterThan(2);
      expect([...text().querySelectorAll('tspan')].flatMap(line => segments(line.textContent ?? ''))).toEqual(segments(label));
      expect(page.host.querySelectorAll('text[style]').length).toBe(0);

      width = 5;
      loaded();
      await waitFor(() => text().querySelectorAll('tspan').length === 1);
      width = 16;
      fonts.dispatchEvent(new Event('loadingdone'));
      await waitFor(() => text().querySelectorAll('tspan').length > 1);
      width = 5;
      for (const callback of resize) callback([], /* SAFETY: test fixture narrows runtime value to asserted type */ {} as ResizeObserver);
      await waitFor(() => text().querySelectorAll('tspan').length === 1);

      page.rerender(BarChart({ spec: { series: [] } }));
      await waitFor(() => page.host.querySelector('svg')?.getAttribute('viewBox') === '0 0 360 12');
      expect(disconnected).toBe(1);
      expect(page.host.querySelectorAll('.renderBarRow').length).toBe(0);
      page.unmount();
      const retiredMeasurements = measured;
      fonts.dispatchEvent(new Event('loadingdone'));
      for (const callback of resize) callback([], /* SAFETY: test fixture narrows runtime value to asserted type */ {} as ResizeObserver);
      expect(measured).toBe(retiredMeasurements);
    } finally {
      await dom.uninstall();
      globalThis.ResizeObserver = savedObserver;
      if (savedBounds) Object.defineProperty(prototype, 'getBBox', savedBounds);
      else Reflect.deleteProperty(prototype, 'getBBox');
    }
  });
});
