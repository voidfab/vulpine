import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { panelSlot } from '../src/render/panelHome';
import { RenderPanel } from '../src/render/RenderPanel';
import { SAMPLE_RENDERS } from '../src/render/samples';
import { installDom, waitFor } from './dom/harness';
import { installFakeVigilGateway, loadVigilMainForTest, makePresenceEvent } from './dom/sessionHarness';

const noop = () => {};

describe('Vigil while a panel loads', () => {
  test('no frame and nothing on its way draws nothing, as before', () => {
    expect(renderToStaticMarkup(<RenderPanel frame={null} onDismiss={noop} />)).toBe('');
    expect(renderToStaticMarkup(<RenderPanel frame={null} onDismiss={noop} pending={{ show: 'none' }} />)).toBe('');
  });

  test('a chart on its way draws the chart skeleton in the render panel, busy, with nothing to dismiss', () => {
    const html = renderToStaticMarkup(<RenderPanel frame={null} onDismiss={noop} home="center" pending={{ show: 'skeleton', shape: 'chart' }} />);
    expect(html).toContain('class="renderPanel"');
    expect(html).toContain('data-pending="skeleton"');
    expect(html).toContain('data-panel-home="center"');
    expect(html).toContain('data-shape="chart" data-state="loading"');
    expect(html).not.toContain('renderDismiss');
  });

  test('one that never came says so in the panel', () => {
    const html = renderToStaticMarkup(<RenderPanel frame={null} onDismiss={noop} pending={{ show: 'failed', shape: 'card', words: 'The card did not load.' }} />);
    expect(html).toContain('data-pending="failed"');
    expect(html).toContain('<p class="pnlSkelWords" role="status">The card did not load.</p>');
  });

  test('a panel already up is drawn as it is', () => {
    const html = renderToStaticMarkup(<RenderPanel frame={SAMPLE_RENDERS[0]!} onDismiss={noop} pending={{ show: 'skeleton', shape: 'card' }} />);
    expect(html).not.toContain('pnlSkeleton');
    expect(html).not.toContain('data-pending');
  });

  test('the panel\'s home takes a panel on its way, floating or inline, and the log-only placement keeps none', () => {
    const pending = { show: 'skeleton', shape: 'page' } as const;
    const floating = panelSlot({ frame: 'minimal', device: 'desk', render: null, pending, placement: 'both', onDismiss: noop });
    expect(floating.floating ?? floating.inline).not.toBeNull();
    const kept = panelSlot({ frame: 'minimal', device: 'desk', render: null, pending, placement: 'inline', onDismiss: noop });
    expect(kept.floating).toBeNull();
    expect(kept.inline).toBeUndefined();
  });

  test('live App renders the chart skeleton on brain_tool_started and replaces it when the render arrives', async () => {
    const dom = await installDom('http://127.0.0.1:5173/?frame=minimal&panels=floating');
    const gateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const page = await dom.render(<App />);
      await waitFor(() => gateway.latest() !== null, 1500, 'socket connect');
      const socket = gateway.latest()!;
      socket.openAndHandshake();
      await waitFor(() => gateway.sentOf('start_session').length >= 1, 1500, 'session start');
      expect(page.host.querySelector('.renderPanel')).toBeNull();

      socket.receive(makePresenceEvent({ brain_tool: 'chart_tool', brain_tool_panel: 'chart' }));
      await waitFor(
        () => page.host.querySelector('.renderPanel[data-pending="skeleton"] [data-shape="chart"][data-state="loading"]') !== null,
        1500,
        'chart loading skeleton rendered in App',
      );
      expect(page.host.querySelector('.renderDismiss')).toBeNull();

      socket.receive({
        type: 'render',
        render_id: 'r-chart',
        kind: 'bar.v1',
        status: 'complete',
        data: { series: [{ label: 'a', values: [4] }] },
      });
      await waitFor(
        () => page.host.querySelector('.renderPanel') !== null && page.host.querySelector('[data-pending="skeleton"]') === null,
        1500,
        'rendered panel replaced skeleton',
      );
      page.unmount();
    } finally {
      gateway.restore();
      await dom.uninstall();
    }
  });

  test('RenderPanel handles TTL dismissal and hold release without crashing or spinning under NaN Date.now()', async () => {
    const dom = await installDom();
    const origDateNow = Date.now;
    let dismissCount = 0;
    Date.now = () => Number.NaN;
    try {
      const sample = SAMPLE_RENDERS.bar ?? Object.values(SAMPLE_RENDERS)[0]!;
      const mounted = await dom.render(
        <RenderPanel frame={{ ...sample, renderId: 'r-nan-ttl', ttlMs: 500 }} onDismiss={() => { dismissCount += 1; }} />,
      );
      await waitFor(() => mounted.host.querySelector('.renderPanel') !== null, 500, 'panel rendered under NaN clock');
      const aside = mounted.host.querySelector('.renderPanel')!;
      aside.dispatchEvent(new dom.window.Event('pointerenter', { bubbles: true }));
      aside.dispatchEvent(new dom.window.Event('pointerleave', { bubbles: true }));
      expect(dismissCount).toBe(0);
      mounted.unmount();
    } finally {
      Date.now = origDateNow;
      await dom.uninstall();
    }
  });
});
