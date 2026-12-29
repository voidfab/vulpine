import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { PAGE_LOAD_FAILED_WORDS, PAGE_LOAD_TIMEOUT_MS } from '@voidfab/vulpine-voice-ui-state';

import { PanelPage, PanelSkeleton } from '../src/index';
import { PANEL_FAILED_WORDS, PANEL_LOAD_TIMEOUT_MS } from '../../../vulpine-protocol/libs/gateway/gateway-client-ts/src/presentation/panelPending';

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(HERE, '../src/panels/panels.css'), 'utf8');

describe('a panel on its way', () => {
  test('a card skeleton is the card frame: header tile and titles, a headline and block lines, busy', () => {
    const html = renderToStaticMarkup(PanelSkeleton({ shape: 'card' }));
    expect(html).toContain('class="pnlCard pnlSkeleton" data-kind="card.v1" data-shape="card" data-state="loading"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Loading the panel"');
    expect(html).toContain('class="pnlHead"');
    expect(html).toContain('class="pnlGlyphTile pnlSkelTile"');
    expect(html).toContain('class="pnlWell pnlSkelWell"');
    expect(html).toContain('class="pnlSkelLine" data-w="headline"');
    expect(html.match(/data-w="block"/g)?.length).toBe(3);
  });

  test('a chart skeleton draws still bars; a page skeleton fills the page frame\'s height', () => {
    const chart = renderToStaticMarkup(PanelSkeleton({ shape: 'chart' }));
    expect(chart).toContain('data-shape="chart"');
    expect(chart.match(/class="pnlSkelBar"/g)?.length).toBe(7);
    const page = renderToStaticMarkup(PanelSkeleton({ shape: 'page' }));
    expect(page).toContain('class="pnlCard pnlPage pnlSkeleton" data-kind="page.v1" data-shape="page"');
    expect(page).toContain('class="pnlWell pnlPageWell pnlSkelWell"');
    expect(page).toContain('class="pnlSkelPage"');
  });

  test('a panel that did not load is the same frame with its error words, not busy', () => {
    const html = renderToStaticMarkup(PanelSkeleton({ shape: 'chart', words: 'The chart did not load.' }));
    expect(html).toContain('data-state="failed"');
    expect(html).not.toContain('aria-busy');
    expect(html).toContain('aria-label="The chart did not load."');
    expect(html).toContain('<p class="pnlSkelWords" role="status">The chart did not load.</p>');
    expect(html).not.toContain('pnlSkelBar');
  });

  test('sanitizes ANSI, bidi, zero-width, and BOM in failure words and ignores control-only words', () => {
    const dirty = '\ufeff\x1b]0;\x1b[31mspoof\x07\u200b\u2060\u00ad\u202e';
    const html = renderToStaticMarkup(PanelSkeleton({ shape: 'card', words: `${dirty}Panel failed\u200d.` }));
    expect(html).toContain('data-state="failed"');
    expect(html).toContain('aria-label="Panel failed."');
    expect(html).toContain('<p class="pnlSkelWords" role="status">Panel failed.</p>');

    const empty = renderToStaticMarkup(PanelSkeleton({ shape: 'card', words: dirty }));
    expect(empty).toContain('data-state="loading"');
    expect(empty).toContain('aria-label="Loading the panel"');
  });

  test('the skeleton\'s well keeps its height between loading and failed, and its shimmer rests under reduced motion', () => {
    expect(CSS).toContain('.pnlSkeleton[data-shape="card"] .pnlSkelWell { min-height: 300px; }');
    expect(CSS).toContain('.pnlSkeleton[data-shape="chart"] .pnlSkelWell { min-height: 212px; }');
    expect(CSS).toContain('.pnlSkeleton[data-shape="page"] .pnlSkelWell { min-height: var(--panel-page-height); }');
    expect(CSS).toContain('@keyframes pnlSkelShimmer');
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\n {2}\.pnlSkeleton\[data-state="loading"\] :is\(\.pnlSkelLine, \.pnlSkelTile, \.pnlSkelBar, \.pnlSkelPage\) \{ animation:/);
    expect(CSS).toContain('[data-reduced-motion="true"] .pnlSkeleton :is(.pnlSkelLine, .pnlSkelTile, .pnlSkelBar, .pnlSkelPage) { animation: none; }');
  });

  test('the page frame starts on the page skeleton, and both sides say the same words on the same clock', () => {
    const html = renderToStaticMarkup(PanelPage({ spec: {
      name: 'retro-weather', title: 'Retro weather', summary: 'Retro weather, a web page.', url: 'https://weather.com/retro/',
    } }) ?? <></>);
    expect(html).toContain('data-load="loading"');
    expect(html).toContain('class="pnlSkelPage pnlPageCover" aria-hidden="true"');
    expect(html).toContain('aria-busy="true"');
    expect(PAGE_LOAD_FAILED_WORDS).toBe(PANEL_FAILED_WORDS.page);
    expect(PAGE_LOAD_TIMEOUT_MS).toBe(PANEL_LOAD_TIMEOUT_MS);
  });

  test('normalizes untrusted shape and look attributes fail-closed', () => {
    const html = renderToStaticMarkup(
      Reflect.apply(PanelSkeleton, undefined, [{ shape: 'evil\x1b[31m\uD800', look: 'bad\uDC00look' }]),
    );
    expect(html).toContain('data-shape="card"');
    expect(html).not.toContain('evil');
    expect(html).not.toContain('data-panel-look');
  });
});
