import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import { PANEL_BLOCK_KINDS, PANEL_LOOKS, type CardSpec, type PanelBlock } from '@voidfab/vulpine-voice-ui-state';
import { BLOCK_RENDERERS, DeltaChip, drawBlock, PanelCard, PanelLookControl, SkyIcon } from '../src/index';

const CSS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/panels/panels.css'), 'utf8');

const EVERY_BLOCK: PanelBlock[] = [
  { type: 'text.v1', text: 'Latency is flat almost everywhere; two windows stand above the limit at the same hours each day.' },
  { type: 'stats.v1', tiles: [
    { label: 'memory', value: 61, unit: '%', of: 100, state: 'ok' },
    { label: 'disk free', value: 212, unit: 'GB', delta: -14, better: 'up' },
    { label: 'uptime', value: '6d 4h' },
  ] },
  { type: 'list.v1', rows: [
    { label: 'Water the plants', detail: 'due today', state: 'warn' },
    { label: 'Return the library book', detail: 'due Friday' },
    { label: 'Order filters', detail: 'overdue 2 days', state: 'bad' },
  ], more: 4 },
  { type: 'chart.v1', mark: 'bar', x: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], series: [{ label: 'steps', values: [6100, 7400, 5200, 9800, 8800, 12100, 4300] }], unit: 'steps', threshold: { value: 8000, label: 'goal' }, highlight: 5 },
  { type: 'table.v1', columns: ['worktree', 'state'], rows: [['main', 'clean'], ['lane-a', '2 uncommitted']] },
  { type: 'heatmap.v1', x_labels: ['06', '09', '12', '15', '18', '21'], y_labels: ['Mon', 'Tue', 'Wed'], cells: [[0, 2, 5, 3, 1, 0], [1, 4, 6, 2, 2, 1], [0, 1, 3, 4, 2, 0]], unit: 'updates' },
  { type: 'timeline.v1', items: [
    { at: '09:00', label: 'Planning', state: 'done' },
    { at: '11:30', label: 'Walk', state: 'active' },
    { at: '14:00', label: 'Review', detail: '45 min' },
  ], now_after: 1 },
  { type: 'progress.v1', steps: [{ label: 'build', state: 'done', detail: '4 min' }, { label: 'review', state: 'active' }, { label: 'test', state: 'pending' }] },
  { type: 'status.v1', items: [{ label: 'host one', state: 'ok', value: 'load 2.4' }, { label: 'host three', state: 'bad', detail: 'not answering' }] },
  { type: 'compare.v1', a_label: 'last week', b_label: 'this week', unit: 'h', better: 'up', rows: [{ label: 'sleep', a: 6.8, b: 7.3 }, { label: 'focus', a: 18, b: 15 }] },
  { type: 'breakdown.v1', unit: 'agents', parts: [{ label: 'busy', value: 7 }, { label: 'awaiting input', value: 3 }, { label: 'done, unseen', value: 2 }] },
  { type: 'forecast.v1', unit: '°C', days: [{ label: 'Mon', sky: 'clear', high: 18, low: 7 }, { label: 'Fri', sky: 'rain', high: 16, low: 6, precip_pct: 80 }] },
];

const card = (blocks: PanelBlock[], extra: Partial<CardSpec> = {}): CardSpec => ({
  title: 'Week ahead',
  subtitle: 'five days',
  summary: 'Mild and dry until Thursday, then rain on Friday.',
  flag: { text: 'rain Fri', state: 'warn' },
  headline: { value: 2184, unit: '$', delta: -9, better: 'down', caption: 'spent this week' },
  blocks,
  note: 'forecast · updated 06:00',
  ...extra,
});

const cards = (): CardSpec[] => Array.from({ length: Math.ceil(EVERY_BLOCK.length / 4) }, (_, i) => card(EVERY_BLOCK.slice(i * 4, i * 4 + 4)));
const markup = (spec: CardSpec, look?: (typeof PANEL_LOOKS)[number]) => renderToStaticMarkup(<PanelCard spec={spec} look={look} />);

function textNodes(html: string): { text: string; classes: string[] }[] {
  const stack: string[] = [];
  const out: { text: string; classes: string[] }[] = [];
  const VOID = new Set(['br', 'img', 'input', 'hr', 'meta', 'link', 'source', 'path', 'circle']);
  for (const token of html.match(/<[^>]+>|[^<]+/g) ?? []) {
    if (token.startsWith('</')) stack.pop();
    else if (token.startsWith('<')) {
      const name = /^<([a-zA-Z0-9]+)/.exec(token)?.[1]?.toLowerCase() ?? '';
      const selfClosing = token.endsWith('/>') || VOID.has(name);
      if (!selfClosing) stack.push(/class="([^"]*)"/.exec(token)?.[1] ?? '');
    } else if (token.trim()) out.push({ text: token.trim(), classes: [...stack] });
  }
  return out;
}

describe('BLOCK_RENDERERS', () => {
  test('every block kind has a drawer, and no other', () => {
    expect(Object.keys(BLOCK_RENDERERS).sort()).toEqual([...PANEL_BLOCK_KINDS].sort());
    for (const kind of PANEL_BLOCK_KINDS) expect(typeof BLOCK_RENDERERS[kind]).toBe('function');
  });

  test('a card of each block draws it, never the fallback', () => {
    for (const block of EVERY_BLOCK) {
      const html = markup(card([block]));
      expect(html).toContain(`data-block="${block.type}"`);
      expect(html).not.toContain('data-fallback');
    }
  });
});

describe('PanelCard', () => {
  test('one frame: the header, the well with the headline and the blocks in order, the footer; named by its summary', () => {
    const html = markup(card(EVERY_BLOCK.slice(0, 4)));
    expect(html).toContain('data-kind="card.v1"');
    expect(html).toContain('aria-label="Mild and dry until Thursday, then rain on Friday."');
    const order = ['pnlHead', 'pnlWell', 'pnlHeadline', 'data-block="text.v1"', 'data-block="stats.v1"', 'data-block="list.v1"', 'data-block="chart.v1"', 'pnlNote'];
    const at = order.map((needle) => html.indexOf(needle));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toContain('>Week ahead<');
    expect(html).toContain('>rain Fri<');
  });

  test('chart.v1 stamps overlap-avoidance placement attributes on threshold and highlight chips', () => {
    const html = markup(
      card([
        {
          type: 'chart.v1',
          mark: 'bar',
          series: [{ label: 'ms', values: [98, 92, 88, 20, 18, 25] }],
          threshold: { value: 60, label: 'cap' },
          highlight: 0,
        },
      ]),
    );
    expect(html).toContain('class="pnlRuleLabel" data-align="end" data-side="above"');
    expect(html).toContain('class="pnlMark" data-align="middle" data-place="inside" data-on="bar"');
  });

  test('a block that throws draws its text, and the card still draws', () => {
    const throwing = { ...BLOCK_RENDERERS, 'stats.v1': () => { throw new Error('boom'); } };
    const html = renderToStaticMarkup(<PanelCard spec={card([EVERY_BLOCK[1]!, EVERY_BLOCK[0]!])} renderers={throwing} />);
    expect(html).toContain('data-fallback="text"');
    expect(html).toContain('memory 61%, disk free 212 GB, uptime 6d 4h');
    expect(html).toContain('Latency is flat almost everywhere');
    expect(html).toContain('pnlNote');
  });

  test('a body its drawer refuses (an unknown chart mark) draws the block text; an unknown block kind says so', () => {
    const bad: PanelBlock = JSON.parse(JSON.stringify({ type: 'chart.v1', mark: 'pie', series: [{ label: 'slices', values: [1, 2] }] }));
    const future: PanelBlock = JSON.parse(JSON.stringify({ type: 'gauge.v9', value: 3 }));
    const html = markup(card([bad, future, EVERY_BLOCK[0]!]));
    expect(html).toContain('data-fallback="text"');
    expect(html).toContain('slices 2');
    expect(html).toContain('data-fallback="unknown"');
    expect(html).toContain('gauge.v9');
    expect(html).toContain('Latency is flat');
  });

  test('no element carries a color: no inline color, background, fill or stroke, no color attribute', () => {
    for (const spec of cards()) {
      for (const look of PANEL_LOOKS) {
        const html = markup(spec, look);
        for (const style of html.match(/style="[^"]*"/g) ?? []) {
          expect(style).not.toMatch(/color|background|fill|stroke|border|shadow|opacity|#[0-9a-f]{3}|rgb|hsl/i);
        }
        expect(html).not.toMatch(/\s(fill|stroke|color|bgcolor|stop-color)="/);
      }
    }
  });

  test('numbers are set in the mono class', () => {
    const NUMBER = /^(?:[−+±]?[$€£]?\d[\d.,]*(?:[kMB])?(?:\s?(?:%|°[CF]?))?|\d{1,2}:\d{2})$/;
    let seen = 0;
    for (const spec of cards()) {
      for (const node of textNodes(markup(spec))) {
        if (!NUMBER.test(node.text)) continue;
        seen += 1;
        expect({ text: node.text, mono: node.classes.some((c) => c.split(/\s+/).includes('pnlNum')) }).toEqual({ text: node.text, mono: true });
      }
    }
    expect(seen).toBeGreaterThan(25);
  });

  test('the look is stamped when given; unset, the card takes the look around it', () => {
    expect(markup(card([EVERY_BLOCK[0]!]), 'porcelain')).toContain('data-panel-look="porcelain"');
    expect(markup(card([EVERY_BLOCK[0]!]))).not.toContain('data-panel-look');
  });

  test('field kit puts bracket corners on the card; graphite and porcelain do not', () => {
    const html = markup(card([EVERY_BLOCK[0]!]), 'field-kit');
    expect(html).toContain('data-panel-look="field-kit"');
    expect(html).toContain('class="pnlBrackets" aria-hidden="true"');
    expect(CSS).toMatch(/\.pnlBrackets\s*\{[^}]*display:\s*var\(--pnl-brackets\)/);
    expect(lookBlock('field-kit')['--pnl-brackets']).toBe('block');
    expect(lookBlock('graphite')['--pnl-brackets']).toBe('none');
    expect(lookBlock('porcelain')['--pnl-brackets']).toBe('none');
  });

  test('sanitizes ANSI, bidi overrides, zero-width, and BOM across headers, notes, and block bodies while preserving multiline text', () => {
    const dirty = '\ufeff\x1b]0;\x1b[31mspoof\x07\u200b\u2060\u00ad\u202e';
    // oxlint-disable-next-line no-control-regex
    const unsafeRe = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u00ad\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
    const html = markup({
      title: `${dirty}System status`,
      subtitle: `live${dirty} feed`,
      summary: `${dirty}All checks clear.`,
      flag: { text: `ok${dirty}`, state: 'ok' },
      headline: { value: `42${dirty}ms`, caption: `p95${dirty}` },
      note: `updated${dirty} now`,
      blocks: [
        { type: 'text.v1', text: `${dirty}Line 1\nLine 2\u200b` },
        { type: 'stats.v1', tiles: [{ label: `mem${dirty}`, value: `61${dirty}`, unit: `%${dirty}`, caption: `cap${dirty}` }] },
        { type: 'list.v1', rows: [{ label: `task${dirty}`, detail: `due${dirty}` }] },
        { type: 'table.v1', columns: [`col${dirty}`], rows: [[`val${dirty}`]] },
      ],
    });
    expect(unsafeRe.test(html)).toBe(false);
    expect(html).toContain('aria-label="All checks clear."');
    expect(html).toContain('>System status<');
    expect(html).toContain('>live feed<');
    expect(html).toContain('>Line 1\nLine 2<');
    expect(html).toContain('>mem<');
    expect(html).toContain('>task<');
    expect(html).toContain('>col<');
    expect(html).toContain('>val<');
    expect(html).toContain('>updated now<');
  });

  test('omits headline slot when headline.value is non-finite while preserving finite values', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const html = markup(card([EVERY_BLOCK[0]!], { headline: { value: bad, unit: '%', caption: 'bad' } }));
      expect(html).not.toContain('pnlHeadline');
      expect(html).not.toContain('NaN');
      expect(html).not.toContain('Infinity');
    }
    const zeroHtml = markup(card([EVERY_BLOCK[0]!], { headline: { value: 0, unit: '%', caption: 'zero' } }));
    expect(zeroHtml).toContain('pnlHeadline');
    expect(zeroHtml).toContain('>0<');
  });

  test('stats, list, and numeric block fallbacks never leak NaN, Infinity, broken percentages, or inherited prototype fields', () => {
    const html = markup(card([
      { type: 'stats.v1', tiles: [{ label: 'mem', value: Number.NaN, unit: '%' }] },
      { type: 'compare.v1', a_label: 'old', b_label: 'new', unit: '%', rows: [{ label: 'cpu', a: Number.POSITIVE_INFINITY, b: 10 }] },
      { type: 'breakdown.v1', parts: [{ label: 'busy', value: Number.NEGATIVE_INFINITY }, { label: 'idle', value: 5 }] },
      { type: 'forecast.v1', unit: '°C', days: [{ label: 'Mon', sky: 'rain', high: Number.NaN, low: 5, precip_pct: Number.POSITIVE_INFINITY }] },
    ]));
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('Infinity');
    expect(html).not.toContain('–%');
    expect(html).not.toContain('–°C');
    expect(html).toContain('mem –');
    expect(html).toContain('busy –, idle 100%');

    const inheritedTile = Object.create({ label: 'spoof', value: 50, unit: '%' });
    const inheritedHtml = markup(card([{ type: 'stats.v1', tiles: [inheritedTile] }]));
    expect(inheritedHtml).toContain('data-fallback="text"');
    expect(inheritedHtml).not.toContain('spoof');

    const overflowMeterHtml = markup(card([
      { type: 'stats.v1', tiles: [{ label: 'ratio', value: Number.MAX_VALUE, of: Number.MIN_VALUE }] },
    ]));
    expect(overflowMeterHtml).toContain('width:100.00%');
  });
});

function lookBlock(look: string): Record<string, string> {
  const re = new RegExp(`\\[data-panel-look="${look}"\\]\\s*\\{([^}]*)\\}`);
  const body = re.exec(CSS)?.[1];
  if (!body) throw new Error(`no ${look} block in panels.css`);
  return Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

function luminance(hex: string): number {
  const n = hex.replace('#', '');
  const channel = (i: number) => {
    const s = Number.parseInt(n.slice(i, i + 2), 16) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe('the three looks', () => {
  test('graphite is the default (on :root too); field kit and porcelain are the other two', () => {
    expect(CSS).toMatch(/:root,\s*\[data-panel-look="graphite"\]\s*\{/);
    expect(PANEL_LOOKS).toEqual(['graphite', 'field-kit', 'porcelain']);
  });

  test('every look sets every token the default sets (the two faces aside, which every look shares)', () => {
    const required = Object.keys(lookBlock('graphite')).filter((key) => key !== '--panel-mono' && key !== '--panel-sans');
    expect(required.length).toBeGreaterThan(40);
    for (const look of PANEL_LOOKS) expect({ look, missing: required.filter((key) => !(key in lookBlock(look))) }).toEqual({ look, missing: [] });
  });

  test('text holds AA (4.5:1) on the shell, the well and the page in every look', () => {
    for (const look of PANEL_LOOKS) {
      const t = lookBlock(look);
      for (const ink of ['--panel-ink', '--panel-ink-soft', '--panel-quiet', '--panel-accent', '--panel-good', '--panel-warn', '--panel-bad']) {
        for (const ground of ['--panel-ground', '--panel-well', '--panel-page']) {
          const ratio = contrast(t[ink]!, t[ground]!);
          expect({ look, ink, ground, ok: ratio >= 4.5 }).toEqual({ look, ink, ground, ok: true });
        }
      }
      expect(contrast(t['--panel-accent-ink']!, t['--panel-accent']!)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('PanelLookControl', () => {
  test('a labeled control: "Panel look", one radio per look, the chosen one checked', () => {
    const html = renderToStaticMarkup(<PanelLookControl value="field-kit" onChange={() => {}} />);
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('>Panel look<');
    for (const look of PANEL_LOOKS) expect(html).toContain(`value="${look}"`);
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html).toMatch(/<input type="radio" name="panel-look" checked="" value="field-kit"\/>/);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain('>Graphite<');
    expect(html).toContain('>Field kit<');
    expect(html).toContain('>Porcelain<');
  });
});

describe('panel block drawer boundary hardening', () => {
  test('drawHeatmapBlock ignores inherited prototype title and block drawers fall back cleanly on malformed inputs', () => {
    const inheritedHeat = Object.assign(
      Object.create({ title: 'INHERITED_HEAT_TITLE' }),
      { type: 'heatmap.v1' as const, x_labels: ['06'], y_labels: ['Mon'], cells: [[2]] },
    );
    const heatHtml = renderToStaticMarkup(
      <PanelCard spec={{ title: 'Card', summary: 'Summary', blocks: [inheritedHeat] }} />,
    );
    expect(heatHtml).toContain('class="pnlHeat"');
    expect(heatHtml).not.toContain('INHERITED_HEAT_TITLE');

    const sparseValues: number[] = [];
    sparseValues[0] = 5;
    sparseValues.length = 2;
    const malformedBlocks: CardSpec['blocks'] = [
      { type: 'chart.v1', mark: 'bar', series: [{ label: 's', values: sparseValues }] },
      { type: 'compare.v1', a_label: 'a', b_label: 'b', rows: [{ label: 'r', a: Number.NaN, b: 2 }] },
      { type: 'breakdown.v1', parts: [{ label: 'p', value: Number.POSITIVE_INFINITY }] },
      { type: 'forecast.v1', days: [{ label: 'Mon', sky: 'clear', high: Number.NaN, low: 5 }] },
    ];
    const fallbackHtml = renderToStaticMarkup(
      <PanelCard spec={{ title: 'Card', summary: 'Summary', blocks: malformedBlocks }} />,
    );
    expect(fallbackHtml.match(/data-fallback="text"/g)).toHaveLength(4);
    expect(fallbackHtml).not.toContain('NaN');
    expect(fallbackHtml).not.toContain('Infinity');
  });

  test('PanelLookControl, PanelCard, drawBlock, SkyIcon, and DeltaChip sanitize untrusted inputs and enforce own properties', () => {
    const lookHtml = renderToStaticMarkup(
      <PanelLookControl value="graphite" onChange={() => {}} name={'\x1b[31m\uD800   '} />,
    );
    expect(lookHtml).toContain('name="panel-look"');
    expect(lookHtml).not.toContain('\x1b');

    const badLookCard = renderToStaticMarkup(
      Reflect.apply(PanelCard, undefined, [{ spec: card([EVERY_BLOCK[0]!]), look: 'bad\uD800look' }]),
    );
    expect(badLookCard).not.toContain('data-panel-look');

    const inheritedBlock = Object.create({ type: 'text.v1', text: 'spoof' });
    const drawn = renderToStaticMarkup(
      drawBlock({ index: 0, kind: 'text.v1', known: true, block: inheritedBlock, text: 'safe fallback' }),
    );
    expect(drawn).toContain('data-fallback="text"');
    expect(drawn).toContain('safe fallback');
    expect(drawn).not.toContain('spoof');

    const skyHtml = renderToStaticMarkup(Reflect.apply(SkyIcon, undefined, [{ sky: Object.create(null) }]));
    expect(skyHtml).toContain('data-sky=""');

    const deltaHtml = renderToStaticMarkup(<DeltaChip text={'+3\x1b[31m\uDC00'} tone="good" />);
    expect(deltaHtml).toContain('>+3<');
  });
});
