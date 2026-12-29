import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { drawRender, drawRenderReceipt, VIGIL_RENDER_KINDS } from '../src/render/registry';
import { SAMPLE_RENDERS } from '../src/render/samples';
import { waitFor } from './dom/harness';
import { helloRenderKinds, mountLiveVigilSession } from './dom/sessionHarness';


const markup = (frame: Parameters<typeof drawRender>[0]) => renderToStaticMarkup(drawRender(frame));
const grid = {
  title: 'Updates by hour', unit: 'updates',
  x_labels: ['00h', '01h', '02h'], y_labels: ['mon', 'tue'],
  cells: [[0, 2, 4], [1, 3, 5]],
};

describe('heatmap.v1', () => {
  test('draws one cell per value, strongest at the max, every value titled', () => {
    const html = markup({ kind: 'heatmap.v1', data: grid });
    expect(html).toContain('data-kind="heatmap.v1"');
    expect(html.match(/class="renderHeatCell"/g)).toHaveLength(6);
    expect(html).toContain('fill-opacity="1.00"');
    expect(html).toContain('fill-opacity="0.08"');
    expect(html).toContain('tue, 02h: 5 updates');
    expect(html).toContain('>mon<');
  });

  test('a ragged, empty or non-numeric grid is the fallback card', () => {
    const bad = [
      { ...grid, cells: [[0, 2], [1, 3, 5]] },
      { ...grid, x_labels: [] },
      { ...grid, cells: [[0, 2, 'x'], [1, 3, 5]] },
      { series: [{ label: 'a', values: [1] }] },
    ];
    for (const data of bad) expect(markup({ kind: 'heatmap.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ data as never })).toContain('data-reason="bad_body"');
  });

  test('the showcase sample is a week of hours within the gateway bounds', () => {
    const sample = SAMPLE_RENDERS.find((frame) => frame.kind === 'heatmap.v1')!;
    const data = /* SAFETY: test fixture narrows runtime value to asserted type */ sample.data as typeof grid;
    expect(data.x_labels).toHaveLength(24);
    expect(data.y_labels).toHaveLength(7);
    expect(data.x_labels.length * data.y_labels.length).toBeLessThanOrEqual(600);
  });
});

describe('the render receipt', () => {
  test('drawn for a body the renderer painted; refused with the fallback reason otherwise', () => {
    expect(drawRenderReceipt({ kind: 'heatmap.v1', data: grid }).receipt).toEqual({ outcome: 'drawn' });
    expect(drawRenderReceipt({ kind: 'pie.v1', data: grid }).receipt).toEqual({ outcome: 'refused', reason: 'unknown_kind' });
    expect(drawRenderReceipt({ kind: 'bar.v1', data: grid }).receipt).toEqual({ outcome: 'refused', reason: 'bad_body' });
    expect(drawRenderReceipt({ kind: 'bar.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ null as never }).receipt).toEqual({ outcome: 'refused', reason: 'bad_body' });
    let reads = 0;
    const throwingChart = Object.defineProperty({}, 'series', {
      enumerable: true,
      get() {
        reads += 1;
        if (reads > 1) throw new Error('renderer boom');
        return [{ label: 'a', values: [1] }];
      },
    });
    expect(drawRenderReceipt({ kind: 'bar.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ throwingChart as never }).receipt).toEqual({ outcome: 'refused', reason: 'render_failed' });
  });

  test('Vigil declares the kinds the owner has seen and sends a receipt per render', async () => {
    expect([...VIGIL_RENDER_KINDS]).toEqual(['bar.v1', 'sparkline.v1', 'table.v1', 'line.v1', 'card.v1', 'page.v1']);

    const live = await mountLiveVigilSession();
    try {
      const declared = helloRenderKinds(live.gateway);
      expect(declared).toBeDefined();
      for (const kind of VIGIL_RENDER_KINDS) {
        expect(declared).toContain(kind);
      }

      const socket = live.gateway.latest()!;
      socket.receive({
        type: 'render',
        render_id: 'r-ok',
        kind: 'bar.v1',
        status: 'complete',
        data: { series: [{ label: 'a', values: [3] }] },
      });
      await waitFor(() => live.gateway.sentOf('render_receipt').length >= 1, 1500, 'drawn render_receipt');
      expect(live.gateway.sentOf('render_receipt')[0]).toMatchObject({
        type: 'render_receipt',
        render_id: 'r-ok',
        kind: 'bar.v1',
        outcome: 'drawn',
      });
      expect(live.session().render?.renderId).toBe('r-ok');

      socket.receive({
        type: 'render',
        render_id: 'r-unknown',
        kind: 'pie.v1',
        status: 'complete',
        data: grid,
      });
      await waitFor(() => live.gateway.sentOf('render_receipt').length >= 2, 1500, 'unknown_kind render_receipt');
      expect(live.gateway.sentOf('render_receipt')[1]).toMatchObject({
        type: 'render_receipt',
        render_id: 'r-unknown',
        kind: 'pie.v1',
        outcome: 'refused',
        reason: 'unknown_kind',
      });

      socket.receive({
        type: 'render',
        render_id: 'r-bad',
        kind: 'bar.v1',
        status: 'complete',
        data: grid,
      });
      await waitFor(() => live.gateway.sentOf('render_receipt').length >= 3, 1500, 'bad_body render_receipt');
      expect(live.gateway.sentOf('render_receipt')[2]).toMatchObject({
        type: 'render_receipt',
        render_id: 'r-bad',
        kind: 'bar.v1',
        outcome: 'refused',
        reason: 'bad_body',
      });
    } finally {
      await live.cleanup();
    }
  });
});
