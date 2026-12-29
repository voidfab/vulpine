import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { RENDER_COMPONENT_KINDS } from '@voidfab/vulpine-protocol';

import { declaredRenderKinds, drawRender, drawRenderReceipt, RENDERERS, renderTitle, VIGIL_DECLARED_BLOCKS, VIGIL_DECLARED_KINDS, VIGIL_PANEL_BLOCKS, VIGIL_RENDER_KINDS } from '../src/render/registry';
import { GALLERY_CARDS } from '../src/showcase/PanelGallery';
import { RenderPanel } from '../src/render/RenderPanel';
import { SAMPLE_RENDERS } from '../src/render/samples';
import { installDom, waitFor } from './dom/harness';
import { helloRenderKinds, installFakeVigilGateway, loadVigilMainForTest, mountLiveVigilSession } from './dom/sessionHarness';


const markup = (frame: Parameters<typeof drawRender>[0]) => renderToStaticMarkup(drawRender(frame));

describe('the render registry', () => {
  test('every protocol kind has a renderer, and the registry has no other', () => {
    const kinds = [...new Set<string>([...RENDER_COMPONENT_KINDS, 'card.v1'])].sort();
    expect(Object.keys(RENDERERS).sort()).toEqual(kinds);
    for (const kind of RENDER_COMPONENT_KINDS) expect(typeof RENDERERS[kind]).toBe('function');
    for (const kind of VIGIL_RENDER_KINDS) expect(RENDER_COMPONENT_KINDS).toContain(kind);
  });

  test('a sample of every kind draws its own component, not the fallback', () => {
    for (const kind of Object.keys(RENDERERS)) {
      const sample = SAMPLE_RENDERS.find((frame) => frame.kind === kind);
      expect(sample).toBeDefined();
      const html = markup(sample!);
      expect(html).toContain(`data-kind="${kind}"`);
      expect(html).not.toContain('renderFallback');
    }
  });

  test('the bar draws one row per series with its total', () => {
    const html = markup({ kind: 'bar.v1', data: { series: [{ label: 'gateway.stt', values: [14] }, { label: 'brain', values: [2, 3] }], unit: 'events' } });
    expect(html.match(/class="renderBarRow"/g)).toHaveLength(2);
    expect(html.match(/class="renderBarFill"/g)).toHaveLength(3);
    expect(html).toContain('gateway.stt');
    expect(html).toContain('14 events');
    expect(html).toContain('>5<');
  });

  test('an unknown kind or a wrong body is the fallback card, never a throw', () => {
    expect(markup({ kind: 'pie.v1', data: { series: [] } })).toContain('data-reason="unknown_kind"');
    expect(markup({ kind: 'bar.v1', data: { columns: ['a'], rows: [] } })).toContain('data-reason="bad_body"');
    expect(markup({ kind: 'table.v1', data: { series: [{ label: 'a', values: [1] }] } })).toContain('data-reason="bad_body"');
    expect(markup({ kind: 'line.v1', data: { series: [{ label: 'a', values: [] }] } })).toContain('data-reason="bad_body"');
    expect(markup({ kind: 'bar.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ null as never })).toContain('data-reason="bad_body"');
    let reads = 0;
    const throwingChart = Object.defineProperty({}, 'series', {
      enumerable: true,
      get() {
        reads += 1;
        if (reads > 1) throw new Error('renderer boom');
        return [{ label: 'a', values: [1] }];
      },
    });
    expect(markup({ kind: 'bar.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ throwingChart as never })).toContain('data-reason="render_failed"');
    expect(markup({ kind: 'table.v1', data: { columns: ['a', 'b'], rows: [['1']] } })).toContain('data-reason="bad_body"');
  });

  test('text in a body is text: a label that looks like markup is escaped', () => {
    const html = markup({ kind: 'bar.v1', data: { series: [{ label: '<script>x</script>', values: [1] }] } });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  test('renderTitle returns null on null, non-objects, inherited titles, or throwing getters and sanitizes plain titles', () => {
    expect(renderTitle(/* SAFETY: test fixture exercises null runtime payload */ null as never)).toBeNull();
    expect(renderTitle(/* SAFETY: test fixture exercises undefined runtime payload */ undefined as never)).toBeNull();
    expect(renderTitle(/* SAFETY: test fixture exercises primitive runtime payload */ 'nope' as never)).toBeNull();
    expect(renderTitle(/* SAFETY: test fixture exercises array runtime payload */ ['title'] as never)).toBeNull();
    const inherited = Object.create({ title: 'inherited' });
    expect(renderTitle(/* SAFETY: test fixture exercises inherited prototype title */ inherited as never)).toBeNull();
    const hostile = Object.defineProperty({}, 'title', {
      enumerable: true,
      get() {
        throw new Error('title getter boom');
      },
    });
    expect(renderTitle(/* SAFETY: test fixture exercises hostile getter */ hostile as never)).toBeNull();
    expect(renderTitle(/* SAFETY: test fixture exercises ANSI-only title */ { title: '\x1b[31m\u202e\u200b' } as never)).toBeNull();
    expect(renderTitle(/* SAFETY: test fixture exercises dirty plain title */ { title: '\x1b[31mStatus\n\tOK\x1b[0m' } as never)).toBe('Status OK');
  });

  test('sanitizeBlock isolates hostile getters and prevents unknown-type aliasing', () => {
    let typeReads = 0;
    const hostileBlock = Object.defineProperty({ text: 'ok' }, 'type', {
      enumerable: true,
      get() {
        typeReads += 1;
        if (typeReads === 2) throw new Error('block type boom');
        return 'future.v2';
      },
    });
    const card = {
      title: 'Safe card',
      summary: 'Summary',
      blocks: [
        { type: '\x1b[31mtext.v1\x1b[0m', text: 'spoofed' },
        { type: 'future.v9\x1b[31m', text: 'future' },
        hostileBlock,
        { type: 'text.v1', text: '\x1b[31mClean\x1b[0m' },
      ],
    };
    const { element, receipt } = drawRenderReceipt({
      kind: 'card.v1',
      data: /* SAFETY: test fixture narrows untrusted card blocks */ card as never,
    });
    expect(receipt).toEqual({ outcome: 'drawn' });
    const html = renderToStaticMarkup(element);
    expect(html).toContain('Clean');
    expect(html).toContain('data-block="unknown"');
    expect(html).toContain('data-block="future.v9"');
    expect(html).toContain('data-fallback="unknown"');
    expect(html).not.toContain('spoofed');
    expect(html).not.toContain('\x1b[');
    expect(typeReads).toBeGreaterThanOrEqual(2);
  });
});

describe('the render panel', () => {
  test('hidden with no frame; titled and dismissable with one', () => {
    expect(renderToStaticMarkup(<RenderPanel frame={null} onDismiss={() => {}} />)).toBe('');
    const html = renderToStaticMarkup(<RenderPanel frame={SAMPLE_RENDERS[0]!} onDismiss={() => {}} />);
    expect(html).toContain('class="renderPanel"');
    expect(html).toContain('data-status="complete"');
    expect(html).toContain('Gateway events, last 15 min');
    expect(html).toContain('aria-label="Dismiss panel"');
  });

  test('Vigil declares its kinds at hello and mounts the panel in the shell', async () => {
    const dom = await installDom('http://127.0.0.1:5173/?frame=restored');
    const gateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();
      const mounted = await dom.render(<App />);
      await waitFor(() => gateway.latest() !== null, 1500, 'Vigil main socket');
      const socket = gateway.latest()!;
      socket.openAndHandshake();
      await waitFor(() => gateway.sentOf('hello').length >= 1, 1500, 'Vigil hello frame');
      expect(helloRenderKinds(gateway)).toEqual([...VIGIL_DECLARED_KINDS]);

      const sample = SAMPLE_RENDERS[0]!;
      socket.receive({
        type: 'render',
        render_id: 'r-shell-1',
        kind: sample.kind,
        status: 'complete',
        data: sample.data,
      });
      await waitFor(
        () => mounted.host.querySelector('.renderPanel[data-kind="bar.v1"]') !== null,
        1500,
        'floating RenderPanel mounted in Vigil shell',
      );
      const panel = mounted.host.querySelector<HTMLElement>('.renderPanel[data-kind="bar.v1"]')!;
      expect(panel.textContent).toContain('Gateway events, last 15 min');

      const dismiss = panel.querySelector<HTMLButtonElement>('button[aria-label="Dismiss panel"]')!;
      dismiss.click();
      await waitFor(
        () => mounted.host.querySelector('.renderPanel') === null,
        1500,
        'floating RenderPanel dismissed',
      );
      mounted.unmount();
    } finally {
      gateway.restore();
      await dom.uninstall();
    }
  });
});

describe('card.v1', () => {
  test('every gallery card draws `drawn`, as a card', () => {
    expect(GALLERY_CARDS.length).toBeGreaterThanOrEqual(13);
    for (const card of GALLERY_CARDS) {
      const { element, receipt } = drawRenderReceipt({ kind: 'card.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ card as never });
      expect({ title: card.title, receipt }).toEqual({ title: card.title, receipt: { outcome: 'drawn' } });
      const html = renderToStaticMarkup(element);
      expect(html).toContain('data-kind="card.v1"');
      expect(html).not.toContain('data-fallback');
      expect(html).not.toContain('renderFallback');
    }
  });

  test('a body that is not a card draws the fallback card with bad_body', () => {
    for (const data of [
      { series: [{ label: 'a', values: [1] }] },
      { title: 'no summary', blocks: [{ type: 'text.v1', text: 'x' }] },
      { title: 't', summary: 's', blocks: [] },
      { title: 't', summary: 's', blocks: [{ text: 'a block with no type' }] },
    ]) {
      expect(drawRenderReceipt({ kind: 'card.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ data as never }).receipt).toEqual({ outcome: 'refused', reason: 'bad_body' });
      expect(markup({ kind: 'card.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ data as never })).toContain('data-reason="bad_body"');
    }
  });

  test('a card whose block cannot be drawn is still drawn: the block says its text in place', () => {
    const data = { title: 'Mixed', summary: 'One block draws and one does not.', blocks: [{ type: 'chart.v1', mark: 'pie', series: [{ label: 'slices', values: [3] }] }, { type: 'text.v1', text: 'still here' }] };
    const { element, receipt } = drawRenderReceipt({ kind: 'card.v1', data: /* SAFETY: test fixture narrows runtime value to asserted type */ data as never });
    expect(receipt).toEqual({ outcome: 'drawn' });
    const html = renderToStaticMarkup(element);
    expect(html).toContain('data-fallback="text"');
    expect(html).toContain('still here');
  });

  test('Vigil declares card.v1 and its block kinds by default; `?declare=card` changes nothing', () => {
    expect(VIGIL_PANEL_BLOCKS).toHaveLength(13);
    expect(VIGIL_RENDER_KINDS).toEqual(['bar.v1', 'sparkline.v1', 'table.v1', 'line.v1', 'card.v1', 'page.v1']);
    expect(VIGIL_DECLARED_BLOCKS).toEqual(VIGIL_PANEL_BLOCKS.filter((kind) => kind !== 'heatmap.v1' && kind !== 'template.v1'));
    expect(VIGIL_DECLARED_KINDS).toEqual([
      'bar.v1', 'sparkline.v1', 'table.v1', 'line.v1', 'card.v1', 'page.v1',
      ...VIGIL_DECLARED_BLOCKS.filter((kind) => kind !== 'table.v1'),
    ]);
    expect(declaredRenderKinds('')).toBe(VIGIL_DECLARED_KINDS);
    expect(declaredRenderKinds('')).toContain('card.v1');
    expect(declaredRenderKinds('')).not.toContain('heatmap.v1');
    expect(declaredRenderKinds('?declare=card')).toBe(VIGIL_DECLARED_KINDS);
    expect(declaredRenderKinds('?declare=heatmap,card')).toEqual([...VIGIL_DECLARED_KINDS, 'heatmap.v1']);
    expect(declaredRenderKinds('')).not.toContain('template.v1');
    expect(declaredRenderKinds('?declare=template')).toEqual([...VIGIL_DECLARED_KINDS, 'template.v1']);
    for (const kind of VIGIL_RENDER_KINDS) expect(RENDER_COMPONENT_KINDS).toContain(kind);
    const frameIds = /* SAFETY: test fixture narrows runtime value to asserted type */ RENDER_COMPONENT_KINDS as readonly string[];
    expect(VIGIL_PANEL_BLOCKS.filter((block) => frameIds.includes(block))).toEqual(['table.v1', 'heatmap.v1']);
  });

  test("Vigil's hello carries card.v1 and its block kinds, with no URL switch", async () => {
    expect(new Set(VIGIL_DECLARED_KINDS).size).toBe(VIGIL_DECLARED_KINDS.length);
    expect(VIGIL_DECLARED_KINDS).toHaveLength(16);

    const live = await mountLiveVigilSession({ url: 'http://127.0.0.1:5173/' });
    try {
      const declared = helloRenderKinds(live.gateway);
      expect(declared).toEqual([...VIGIL_DECLARED_KINDS]);
      expect(declared).toContain('card.v1');
      for (const block of VIGIL_DECLARED_BLOCKS) {
        expect(declared).toContain(block);
      }
    } finally {
      await live.cleanup();
    }
  });

  test('the floating panel hosts the card sample: titled by the card, the card is its own frame', () => {
    const sample = SAMPLE_RENDERS.find((frame) => frame.kind === 'card.v1');
    expect(sample).toBeDefined();
    const html = renderToStaticMarkup(<RenderPanel frame={sample!} onDismiss={() => {}} />);
    expect(html).toContain('class="renderPanel" aria-label="Week ahead" data-kind="card.v1"');
    expect(html).toContain('class="pnlCard"');
    expect(html).toContain('aria-label="Dismiss panel"');
  });
});
