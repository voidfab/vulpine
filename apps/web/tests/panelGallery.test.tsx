import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PANEL_BLOCK_KINDS,
  PANEL_LOOKS,
  type CardSpec,
  type ChartBlock,
  type ForecastDay,
  type ListRow,
  type PanelBlock,
  type StatTile,
} from '@voidfab/vulpine-voice-ui-state';

import { MORE_KEY, PHONE_QUERY, ShowcaseBar } from '../src/showcase/bar';
import { dealCards, galleryColumns, GALLERY_CARDS, LOOK_KEY, PanelGallery, rememberLook, serialOf, storedLook } from '../src/showcase/PanelGallery';
import { installDom, waitFor, type Dom } from './dom/harness';
import { loadVigilShowcaseForTest } from './dom/sessionHarness';
import { flushUiFixture } from './dom/uiFixtureEvidence';

function textOk(value: unknown, max: number, required = true): boolean {
  if (value === undefined || value === null) return !required;
  if (typeof value !== 'string') return false;
  if (required && value.trim() === '') return false;
  return [...value].length <= max && !value.includes('<') && !new RegExp(`[${String.fromCharCode(0x00)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}]`).test(value);
}
const HEX = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b|\b[0-9a-f]{8}-[0-9a-f]{4}\b|sha256:/i;
const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
const value = (v: unknown) => finite(v) || textOk(v, 24);

const between = (n: number, lo: number, hi: number) => n >= lo && n <= hi;
const optional = <T,>(v: T | null | undefined, ok: (v: T) => boolean) => v === undefined || v === null || ok(v);
type Check = (ok: boolean, at: string) => void;

const tileOk = (tile: StatTile) => textOk(tile.label, 40) && value(tile.value) && textOk(tile.caption, 40, false) && optional(tile.of, (of) => finite(of) && of > 0);
const rowOk = (row: ListRow) => textOk(row.label, 60) && textOk(row.detail, 80, false) && optional(row.value, value) && optional(row.share, (share) => between(share, 0, 1));
const dayOk = (day: ForecastDay) => textOk(day.label, 12) && day.high >= day.low && optional(day.precip_pct, (pct) => between(pct, 0, 100));

function chartBounds(block: ChartBlock, check: Check, at: string): number {
  check(between(block.series.length, 1, 6), at);
  const n = block.series[0]!.values.length;
  for (const series of block.series) check(textOk(series.label, 40) && between(series.values.length, 1, 120) && series.values.every(finite) && series.values.length === n, `${at}.series`);
  check(optional(block.x, (x) => x.length === n && x.every((label) => textOk(label, 16))), `${at}.x`);
  check(!block.stacked || block.mark === 'bar' || block.mark === 'area', `${at}.stacked`);
  check(optional(block.highlight, (i) => between(i, 0, n - 1)), `${at}.highlight`);
  check(optional(block.forecast_from, (i) => between(i, 0, n - 1)), `${at}.forecast_from`);
  return block.series.reduce((sum, series) => sum + series.values.length, 0);
}

function blockBounds(block: PanelBlock, check: Check, at: string): number | null {
  switch (block.type) {
    case 'text.v1':
      check(textOk(block.text, 280), at);
      return 0;
    case 'stats.v1':
      check(between(block.tiles.length, 1, 6) && block.tiles.every(tileOk), at);
      return block.tiles.length;
    case 'list.v1':
      check(between(block.rows.length, 1, 12) && block.rows.every(rowOk), at);
      return block.rows.length;
    case 'chart.v1':
      return chartBounds(block, check, at);
    case 'table.v1':
      check(between(block.columns.length, 1, 6) && block.rows.length <= 12, at);
      check(block.rows.every((row) => row.length === block.columns.length && row.every((cell) => textOk(cell, 80, false))), `${at}.rows`);
      return block.rows.length * block.columns.length;
    case 'heatmap.v1': {
      const shaped = block.cells.length === block.y_labels.length && block.cells.every((row) => row.length === block.x_labels.length && row.every(finite));
      check(block.x_labels.length <= 48 && block.y_labels.length <= 24 && shaped, at);
      return block.x_labels.length * block.y_labels.length;
    }
    case 'timeline.v1':
      check(between(block.items.length, 1, 12) && block.items.every((item) => textOk(item.at, 24) && textOk(item.label, 60) && textOk(item.detail, 80, false)), at);
      check(optional(block.now_after, (i) => between(i, 0, block.items.length - 1)), `${at}.now_after`);
      return block.items.length;
    case 'progress.v1':
      check(between(block.steps.length, 1, 12) && block.steps.every((step) => textOk(step.label, 40) && textOk(step.detail, 40, false)), at);
      return block.steps.length;
    case 'status.v1':
      check(between(block.items.length, 1, 24) && block.items.every((item) => textOk(item.label, 32) && textOk(item.detail, 40, false) && optional(item.value, value)), at);
      return block.items.length;
    case 'compare.v1':
      check(textOk(block.a_label, 24) && textOk(block.b_label, 24) && between(block.rows.length, 1, 12), at);
      check(block.rows.every((row) => textOk(row.label, 40) && finite(row.a) && finite(row.b)), `${at}.rows`);
      return block.rows.length * 2;
    case 'breakdown.v1':
      check(between(block.parts.length, 1, 8) && block.parts.every((part) => textOk(part.label, 40) && finite(part.value) && part.value >= 0), at);
      check(optional(block.total, (total) => total >= block.parts.reduce((sum, part) => sum + part.value, 0)), `${at}.total`);
      return block.parts.length;
    case 'forecast.v1':
      check(textOk(block.unit, 4) && between(block.days.length, 1, 10) && block.days.every(dayOk), at);
      return block.days.length * 3;
    default:
      return null;
  }
}

function problems(card: CardSpec): string[] {
  const out: string[] = [];
  const check: Check = (ok, at) => { if (!ok) out.push(at); };
  check(textOk(card.title, 80) && !HEX.test(card.title), 'title');
  check(textOk(card.subtitle, 80, false) && textOk(card.note, 120, false), 'subtitle or note');
  check(textOk(card.summary, 160) && !HEX.test(card.summary), 'summary');
  check(optional(card.flag, (flag) => textOk(flag.text, 24)), 'flag.text');
  check(optional(card.headline, (h) => value(h.value) && textOk(h.unit, 16, false) && textOk(h.caption, 60, false) && textOk(h.delta_unit, 8, false)), 'headline');
  check(between(card.blocks.length, 1, 4), 'blocks');
  const numbers = card.blocks.reduce((sum, block: PanelBlock, i) => {
    const count = blockBounds(block, check, `blocks.${i}`);
    if (count === null) { out.push(`blocks.${i}.type`); return sum; }
    return sum + count;
  }, 0);
  check(numbers <= 720, 'card budget');
  check(new TextEncoder().encode(JSON.stringify(card)).length <= 7 * 1024, '7 KiB body');
  return out;
}

describe('the gallery cards (panelGallery.json)', () => {
  test('every card keeps the contract\'s bounds', () => {
    for (const card of GALLERY_CARDS) expect({ title: card.title, problems: problems(card) }).toEqual({ title: card.title, problems: [] });
  });

  test('every block kind is shown, one card carries four blocks, and every look of a chart mark is there', () => {
    const kinds = new Set(GALLERY_CARDS.flatMap((card) => card.blocks.map((block) => block.type)));
    expect([...PANEL_BLOCK_KINDS].filter((kind) => !kinds.has(kind))).toEqual(['template.v1']);
    expect(GALLERY_CARDS.some((card) => card.blocks.length === 4)).toBe(true);
    const marks = new Set(GALLERY_CARDS.flatMap((card) => card.blocks.flatMap((block) => (block.type === 'chart.v1' ? [block.mark] : []))));
    expect([...marks].sort()).toEqual(['area', 'bar', 'line', 'step']);
  });

  test('the problems checker refuses what the gateway refuses', () => {
    const good = GALLERY_CARDS[0]!;
    expect(problems({ ...good, summary: 'build 4f2a9c1e failed' })).toContain('summary');
    expect(problems({ ...good, title: '<b>bold</b>' })).toContain('title');
    expect(problems({ ...good, blocks: Array.from({ length: 5 }, () => good.blocks[0]!) })).toContain('blocks');
  });
});

describe('PanelGallery', () => {
  test('draws every card, each with its serial, its block kinds and the line it says; the labeled Panel look control', () => {
    const html = renderToStaticMarkup(<PanelGallery initialLook="graphite" />);
    expect(html).toContain('class="pgGallery" data-panel-look="graphite"');
    expect(html).toContain('>Panels<');
    expect(html).toContain('>Panel look<');
    expect(html.match(/type="radio"/g)).toHaveLength(PANEL_LOOKS.length);
    expect(html.match(/data-receipt="drawn"/g)).toHaveLength(GALLERY_CARDS.length);
    expect(html.match(/class="pnlCard"/g)).toHaveLength(GALLERY_CARDS.length);
    expect(html).not.toContain('data-receipt="refused"');
    expect(html).toContain('>P-01<');
    expect(html).toContain(`>${serialOf(GALLERY_CARDS.length - 1)}<`);
    expect(html).toContain('forecast.v1');
    expect(html).toContain(GALLERY_CARDS[0]!.summary);
  });

  test('the look picks the gallery\'s data-panel-look (the cards inherit it)', () => {
    for (const look of PANEL_LOOKS) {
      const html = renderToStaticMarkup(<PanelGallery initialLook={look} />);
      expect(html).toContain(`class="pgGallery" data-panel-look="${look}"`);
      expect(html).toMatch(new RegExp(`checked="" value="${look}"`));
    }
  });

  test('the look is remembered per viewer under a versioned key; anything else is graphite', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, v: string) => void store.set(key, v) };
    expect(LOOK_KEY).toBe('vigil.panelLook.v1');
    expect(storedLook(storage)).toBe('graphite');
    rememberLook(storage, 'field-kit');
    expect(storedLook(storage)).toBe('field-kit');
    store.set(LOOK_KEY, 'neon');
    expect(storedLook(storage)).toBe('graphite');
    expect(storedLook({ getItem: () => { throw new Error('refused'); } })).toBe('graphite');
    expect(() => rememberLook({ setItem: () => { throw new Error('refused'); } }, 'porcelain')).not.toThrow();
    expect(storedLook(null)).toBe('graphite');
  });

  test('cards are dealt into columns in reading order: one on a phone, two on a small laptop, three at the desk', () => {
    expect(galleryColumns(358)).toBe(1);
    expect(galleryColumns(992)).toBe(2);
    expect(galleryColumns(1248)).toBe(3);
    expect(dealCards([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 4, 7], [2, 5], [3, 6]]);
    expect(dealCards([1, 2], 1)).toEqual([[1, 2]]);
  });
});

describe('happy-dom', () => {
  let dom: Dom;
  beforeAll(async () => { dom = await installDom('http://127.0.0.1:5173/showcase.html'); });
  afterAll(async () => { await dom.uninstall(); });

  test('the showcase bar places "panels" after the panel sample button, #panels opens PanelGallery, and phone folds "more"', async () => {
    const { Showcase } = await loadVigilShowcaseForTest();
    const originalMatchMedia = window.matchMedia;
    window.localStorage.removeItem(MORE_KEY);
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({ matches: query === PHONE_QUERY }),
    });
    try {
      window.location.hash = '';
      const page = await dom.render(<Showcase />);
      const eventsNav = page.host.querySelector('nav[aria-label="Events"]')!;
      const buttons = [...eventsNav.querySelectorAll('button')];
      const panelSampleIdx = buttons.findIndex((btn) => btn.classList.contains('scPanel'));
      const galleryIdx = buttons.findIndex((btn) => btn.textContent === 'panels');
      expect(panelSampleIdx).toBeGreaterThanOrEqual(0);
      expect(galleryIdx).toBeGreaterThan(panelSampleIdx);
      expect(page.host.querySelector('.pgGallery')).toBeNull();

      const toggle = page.host.querySelector<HTMLButtonElement>('button.scMoreToggle')!;
      toggle.click();
      await waitFor(() => toggle.getAttribute('aria-expanded') === 'true', 1000, 'showcase more opened');

      buttons[galleryIdx]!.click();
      await waitFor(() => page.host.querySelector('.pgGallery') !== null, 1000, 'PanelGallery rendered');
      expect(window.location.hash).toBe('#panels');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      page.unmount();

      window.location.hash = '#panels';
      const deepLink = await dom.render(<Showcase />);
      await waitFor(() => deepLink.host.querySelector('.pgGallery') !== null, 1000, '#panels initial view');
      deepLink.unmount();
    } finally {
      window.location.hash = '';
      window.localStorage.removeItem(MORE_KEY);
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia });
    }
  });

  test('the Panel look control redraws the gallery in the look it picks, and remembers it', async () => {
    window.localStorage.removeItem(LOOK_KEY);
    const page = await dom.render(<PanelGallery />);
    const gallery = () => page.host.querySelector<HTMLElement>('.pgGallery')!;
    expect(gallery().dataset.panelLook).toBe('graphite');
    page.host.querySelector<HTMLInputElement>('input[name="panel-look"][value="porcelain"]')!.click();
    await waitFor(() => gallery().dataset.panelLook === 'porcelain', 1000, 'the gallery to turn porcelain');
    expect(window.localStorage.getItem(LOOK_KEY)).toBe('porcelain');
    expect(page.host.querySelectorAll('.pgGallery .pnlCard[data-panel-look]')).toHaveLength(0);
    page.unmount();
    window.localStorage.removeItem(LOOK_KEY);
  });

  test('on a phone, choosing a view folds "more" away (the remembered choice stays); wider, it stays open', async () => {
    const original = window.matchMedia;
    const setPhone = (phone: boolean) => {
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: (query: string) => ({ matches: phone && query === PHONE_QUERY }) });
    };
    for (const phone of [true, false]) {
      window.localStorage.removeItem(MORE_KEY);
      setPhone(phone);
      const bar = (focus: string) => <ShowcaseBar title="Vigil frames" collapseOn={focus} always={<nav aria-label="Phase" />} more={<nav aria-label="Events" />} />;
      const page = await dom.render(bar('all'));
      const toggle = page.host.querySelector<HTMLButtonElement>('button.scMoreToggle')!;
      toggle.click();
      await waitFor(() => toggle.getAttribute('aria-expanded') === 'true', 1000, '"more" to open');
      await flushUiFixture(() => page.rerender(bar('panels')));
      expect({ phone, expanded: toggle.getAttribute('aria-expanded') }).toEqual({ phone, expanded: phone ? 'false' : 'true' });
      expect(window.localStorage.getItem(MORE_KEY)).toBe('open');
      page.unmount();
    }
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: original });
    window.localStorage.removeItem(MORE_KEY);
  });
});
