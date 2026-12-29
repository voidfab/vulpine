import { describe, expect, test } from 'bun:test';

import { RENDER_COMPONENT_KINDS } from '@voidfab/vulpine-protocol';
import {
  FILE_CARD_NOTE,
  FILE_CHOICES_NOTE,
  frameAsCard,
  hasUnsafeControl,
  isPanelFrameKind,
  KIT_UNDECLARED_FRAMES,
  PANEL_BLOCK_KINDS,
  PANEL_RENDER_KINDS,
  VISUAL_CARD_NOTE,
  type CardSpec,
} from '../src/index';

const FORECAST: CardSpec = {
  title: 'Week ahead',
  summary: 'Mild and dry until Thursday, then rain on Friday.',
  blocks: [{ type: 'forecast.v1', unit: '°C', days: [{ label: 'Mon', sky: 'clear', high: 18, low: 7 }] }],
};

describe('what a kit frontend declares', () => {
  test('every frame kind, card.v1 among them, then every block kind, each name once', () => {
    const declaredFrames = RENDER_COMPONENT_KINDS.filter((kind) => !KIT_UNDECLARED_FRAMES.includes(kind));
    expect(KIT_UNDECLARED_FRAMES).toEqual(['visual.v1', 'file.v1', 'links.v1']);
    expect(PANEL_RENDER_KINDS).not.toContain('visual.v1');
    expect(PANEL_RENDER_KINDS).not.toContain('file.v1');
    expect(PANEL_RENDER_KINDS).not.toContain('links.v1');
    expect(PANEL_RENDER_KINDS.slice(0, declaredFrames.length)).toEqual(declaredFrames);
    for (const kind of PANEL_BLOCK_KINDS) if (kind !== 'template.v1') expect(PANEL_RENDER_KINDS).toContain(kind);
    expect(PANEL_RENDER_KINDS).not.toContain('template.v1');
    expect(PANEL_RENDER_KINDS.length).toBe(declaredFrames.length + PANEL_BLOCK_KINDS.length - 2 - 1);
    expect(PANEL_RENDER_KINDS).toContain('card.v1');
    for (const kind of ['bar.v1', 'sparkline.v1', 'table.v1', 'line.v1', 'heatmap.v1']) expect(PANEL_RENDER_KINDS).toContain(kind);
    expect(PANEL_RENDER_KINDS.length).toBe(new Set(PANEL_RENDER_KINDS).size);
  });

  test('the frame kinds are the protocol registry; a block kind or an unknown one is not a frame', () => {
    for (const kind of RENDER_COMPONENT_KINDS) expect(isPanelFrameKind(kind)).toBe(true);
    for (const kind of ['stats.v1', 'pie.v1', 'card.v2', '', 'bar']) expect(isPanelFrameKind(kind)).toBe(false);
  });
});

describe('frameAsCard', () => {
  test('a link panel has only an inert list projection, never browser destinations', () => {
    const card = frameAsCard('links.v1', {
      title: 'Unread articles', summary: 'One unread article.',
      items: [{ label: 'A new bridge', detail: 'Example News', url: 'https://news.example.org/bridge' }],
    });
    expect(card?.blocks).toEqual([{ type: 'list.v1', rows: [{ label: 'A new bridge', detail: 'Example News' }] }]);
    expect(JSON.stringify(card)).not.toContain('https:');
    expect(frameAsCard('links.v1', { title: 'Missing summary', items: [] })).toBeNull();
  });

  test('a script visual is drawn as its card: its title, its summary and where it draws in full', () => {
    const visual = { title: 'Latency by region', summary: 'us-east is slowest at 182 ms.', script: "return ui.text 'x'" };
    expect(frameAsCard('visual.v1', visual)).toEqual({
      title: 'Latency by region',
      summary: 'us-east is slowest at 182 ms.',
      blocks: [{ type: 'text.v1', text: 'us-east is slowest at 182 ms.' }],
      note: VISUAL_CARD_NOTE,
    });
    expect(frameAsCard('visual.v1', { title: 'x', summary: 'y' })).toBeNull();
  });

  test('a shown file is drawn as its card: its title, its kind and size, and where it shows in full', () => {
    const file = { title: 'floor-plan.pdf', summary: 'PDF, 2.1 MB, page 3', name: 'floor-plan.pdf',
      mime: 'application/pdf', size: 2_200_000, sha256: 'a'.repeat(64), page: 3 };
    expect(frameAsCard('file.v1', file)).toEqual({
      title: 'floor-plan.pdf',
      summary: 'PDF, 2.1 MB, page 3',
      blocks: [{ type: 'text.v1', text: 'PDF, 2.1 MB, page 3' }],
      note: FILE_CARD_NOTE,
    });
    expect(frameAsCard('file.v1', { title: 'x', summary: 'y' })).toBeNull();
  });

  test("a find's chooser is drawn as the list of its choices and says where to choose", () => {
    const choice = (name: string) => ({ name, folder: 'Documents', mime: 'application/pdf', size: 9, sha256: 'b'.repeat(64) });
    const chooser = { title: 'Which file did you mean?', summary: '2 files match; choose one', name: 'plan.pdf',
      mime: 'application/pdf', size: 9, sha256: 'b'.repeat(64), choices: [choice('plan.pdf'), choice('plan old.pdf')] };
    expect(frameAsCard('file.v1', chooser)).toEqual({
      title: 'Which file did you mean?',
      summary: '2 files match; choose one',
      blocks: [{ type: 'list.v1', rows: [{ label: 'plan.pdf' }, { label: 'plan old.pdf' }] }],
      note: FILE_CHOICES_NOTE,
    });
  });

  test('a card.v1 body is its own card; a body that is not a card is null', () => {
    expect(frameAsCard('card.v1', FORECAST)).toBe(FORECAST);
    expect(frameAsCard('card.v1', { title: 'No summary', blocks: [{ type: 'text.v1', text: 'x' }] })).toBeNull();
    expect(frameAsCard('card.v1', { ...FORECAST, blocks: [] })).toBeNull();
  });

  test('bar.v1: one chart block of bars under the chart title, named by the title and the block line', () => {
    const card = frameAsCard('bar.v1', { title: 'Steps', unit: 'steps', series: [{ label: 'steps', values: [6100, 7400, 5200] }] })!;
    expect(card.title).toBe('Steps');
    expect(card.blocks).toEqual([{ type: 'chart.v1', mark: 'bar', series: [{ label: 'steps', values: [6100, 7400, 5200] }], unit: 'steps' }]);
    expect(card.summary.startsWith('Steps: ')).toBe(true);
    expect(card.summary.length).toBeLessThanOrEqual(160);
  });

  test('line.v1 and sparkline.v1 draw a line; a series of points is drawn in x order; no title takes the kind word', () => {
    const line = frameAsCard('line.v1', { series: [{ label: 'p95', points: [{ x: 2, y: 30 }, { x: 0, y: 10 }, { x: 1, y: 20 }] }] })!;
    expect(line.title).toBe('Line chart');
    expect(line.blocks[0]).toEqual({ type: 'chart.v1', mark: 'line', series: [{ label: 'p95', values: [10, 20, 30] }] });
    const spark = frameAsCard('sparkline.v1', { series: [{ label: 'load', values: [1, 3, 2] }] })!;
    expect(spark.title).toBe('Trend');
    expect(spark.blocks[0]).toMatchObject({ type: 'chart.v1', mark: 'line' });
  });

  test('a chart body that is not the kind shape is null', () => {
    expect(frameAsCard('bar.v1', { series: [] })).toBeNull();
    expect(frameAsCard('bar.v1', { series: [{ label: 'x', values: [] }] })).toBeNull();
    expect(frameAsCard('line.v1', { series: [{ label: 'x', values: [1], points: [{ x: 0, y: 1 }] }] })).toBeNull();
    expect(frameAsCard('line.v1', { series: [{ label: 'x', points: [{ x: 0, y: Number.NaN }] }] })).toBeNull();
    expect(frameAsCard('line.v1', { columns: ['a'], rows: [] })).toBeNull();
    expect(frameAsCard('bar.v1', null)).toBeNull();
    expect(frameAsCard('bar.v1', [1, 2])).toBeNull();
  });

  test('table.v1: the table in the well; a table past the card bounds says what it shows in the note', () => {
    const small = frameAsCard('table.v1', { columns: ['worktree', 'state'], rows: [['main', 'clean']] })!;
    expect(small.title).toBe('Table');
    expect(small.blocks).toEqual([{ type: 'table.v1', columns: ['worktree', 'state'], rows: [['main', 'clean']] }]);
    expect(small.note).toBeUndefined();
    const rows = Array.from({ length: 30 }, (_, i) => [`row ${i}`, 'x', 'x', 'x', 'x', 'x', 'x', 'x']);
    const big = frameAsCard('table.v1', { columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], rows })!;
    expect(big.note).toBe('Showing the first 12 of 30 rows, 6 of 8 columns.');
    expect(frameAsCard('table.v1', { columns: [], rows: [] })).toBeNull();
    expect(frameAsCard('table.v1', { columns: ['a'], rows: [[1]] })).toBeNull();
  });

  test('heatmap.v1: the grid in the well, its title moved to the header (never drawn twice)', () => {
    const card = frameAsCard('heatmap.v1', { title: 'Updates', x_labels: ['06', '09'], y_labels: ['Mon'], cells: [[0, 2]], unit: 'updates' })!;
    expect(card.title).toBe('Updates');
    expect(card.blocks).toEqual([{ type: 'heatmap.v1', x_labels: ['06', '09'], y_labels: ['Mon'], cells: [[0, 2]], unit: 'updates' }]);
    expect(frameAsCard('heatmap.v1', { x_labels: ['06'], y_labels: ['Mon', 'Tue'], cells: [[1]] })).toBeNull();
  });

  test('a kind the kit does not draw is null', () => {
    expect(frameAsCard('pie.v1', { series: [{ label: 'x', values: [1] }] })).toBeNull();
    expect(frameAsCard('stats.v1', { tiles: [] })).toBeNull();
  });

  test('a long title is cut to the card bound and the summary to 160', () => {
    const card = frameAsCard('bar.v1', { title: 'x'.repeat(200), series: [{ label: 'y'.repeat(300), values: [1] }] })!;
    expect(card.title.length).toBeLessThanOrEqual(80);
    expect(card.summary.length).toBeLessThanOrEqual(160);
  });

  test('strips controls and invisibles before blank-checking and clipping', () => {
    const prefix = '\x1b[31m\u2060\u00ad\u200b\u202e\x1b]0;hide\x07'.repeat(12);
    const invisible = '\x1b[31m\u2060\u00ad\u200b\u200c\u200d\ufeff\u202e\u2066\x1b[0m';
    const title80 = 'T'.repeat(80);
    const summary160 = 'S'.repeat(160);
    const label60 = 'L'.repeat(60);
    const detail80 = 'D'.repeat(80);

    const visual = frameAsCard('visual.v1', { title: `${prefix}${title80}`, summary: `${prefix}${summary160}`, script: 'return ui.text "x"' })!;
    expect(visual.title).toBe(title80);
    expect(visual.summary).toBe(summary160);
    expect(frameAsCard('visual.v1', { title: invisible, summary: 'ok', script: 'x' })).toBeNull();
    expect(frameAsCard('visual.v1', { title: 'ok', summary: invisible, script: 'x' })).toBeNull();

    const file = frameAsCard('file.v1', {
      title: `${prefix}${title80}`,
      summary: `${prefix}${summary160}`,
      sha256: 'a'.repeat(64),
      mime: 'application/pdf',
      choices: [{ name: invisible }, { name: `${prefix}${label60}` }],
    })!;
    expect(file.title).toBe(title80);
    expect(file.summary).toBe(summary160);
    expect(file.blocks).toEqual([{ type: 'list.v1', rows: [{ label: label60 }] }]);
    expect(frameAsCard('file.v1', { title: invisible, summary: 'ok', sha256: 'a', mime: 'text/plain' })).toBeNull();

    const links = frameAsCard('links.v1', {
      title: `${prefix}${title80}`,
      summary: `${prefix}${summary160}`,
      items: [{ label: `${prefix}${label60}`, detail: `${prefix}${detail80}` }, { label: 'second', detail: invisible }],
    })!;
    expect(links.title).toBe(title80);
    expect(links.summary).toBe(summary160);
    expect(links.blocks).toEqual([{ type: 'list.v1', rows: [{ label: label60, detail: detail80 }, { label: 'second' }] }]);
    expect(frameAsCard('links.v1', { title: 'ok', summary: 'ok', items: [{ label: invisible }] })).toBeNull();
    expect(frameAsCard('links.v1', { title: invisible, summary: 'ok', items: [{ label: 'a' }] })).toBeNull();

    const bar = frameAsCard('bar.v1', { title: invisible, unit: invisible, series: [{ label: `${prefix}load`, values: [1, 2] }] })!;
    expect(bar.title).toBe('Bar chart');
    expect(bar.blocks).toEqual([{ type: 'chart.v1', mark: 'bar', series: [{ label: 'load', values: [1, 2] }] }]);

    const table = frameAsCard('table.v1', { columns: [`${prefix}col`], rows: [[`${prefix}val`]] })!;
    expect(table.blocks).toEqual([{ type: 'table.v1', columns: ['col'], rows: [['val']] }]);

    const heat = frameAsCard('heatmap.v1', {
      title: invisible,
      unit: `${prefix}ms`,
      x_labels: [`${prefix}x`],
      y_labels: [`${prefix}y`],
      cells: [[1]],
    })!;
    expect(heat.title).toBe('Heatmap');
    expect(heat.blocks).toEqual([{ type: 'heatmap.v1', x_labels: ['x'], y_labels: ['y'], cells: [[1]], unit: 'ms' }]);
    for (const card of [visual, file, links, bar, table, heat]) {
      expect(hasUnsafeControl(JSON.stringify(card))).toBe(false);
    }
  });

  test('rejects sparse arrays across chart series, table columns/rows, heatmap labels/cells, and links', () => {
    const sparseNums: number[] = [];
    sparseNums[0] = 4;
    sparseNums.length = 2;
    expect(frameAsCard('bar.v1', { series: [{ label: 'x', values: sparseNums }] })).toBeNull();

    const sparseSeries: unknown[] = [];
    sparseSeries[0] = { label: 'x', values: [1, 2] };
    sparseSeries.length = 2;
    expect(frameAsCard('line.v1', { series: sparseSeries })).toBeNull();

    const sparsePoints: unknown[] = [];
    sparsePoints[0] = { x: 0, y: 1 };
    sparsePoints.length = 2;
    expect(frameAsCard('line.v1', { series: [{ label: 'x', points: sparsePoints }] })).toBeNull();

    const sparseCols: string[] = [];
    sparseCols[0] = 'a';
    sparseCols.length = 2;
    expect(frameAsCard('table.v1', { columns: sparseCols, rows: [['1', '2']] })).toBeNull();

    const sparseRows: string[][] = [];
    sparseRows[0] = ['1'];
    sparseRows.length = 2;
    expect(frameAsCard('table.v1', { columns: ['a'], rows: sparseRows })).toBeNull();

    const sparseRow: string[] = [];
    sparseRow[0] = '1';
    sparseRow.length = 2;
    expect(frameAsCard('table.v1', { columns: ['a', 'b'], rows: [sparseRow] })).toBeNull();

    const sparseLabels: string[] = [];
    sparseLabels[0] = '06';
    sparseLabels.length = 2;
    expect(frameAsCard('heatmap.v1', { x_labels: sparseLabels, y_labels: ['Mon'], cells: [[1, 2]] })).toBeNull();
    expect(frameAsCard('heatmap.v1', { x_labels: ['06'], y_labels: sparseLabels, cells: [[1], [2]] })).toBeNull();

    const sparseCellRows: number[][] = [];
    sparseCellRows[0] = [1];
    sparseCellRows.length = 2;
    expect(frameAsCard('heatmap.v1', { x_labels: ['06'], y_labels: ['Mon', 'Tue'], cells: sparseCellRows })).toBeNull();
    expect(frameAsCard('heatmap.v1', { x_labels: ['06', '09'], y_labels: ['Mon'], cells: [sparseNums] })).toBeNull();

    const sparseLinks: unknown[] = [];
    sparseLinks[0] = { label: 'a' };
    sparseLinks.length = 2;
    expect(frameAsCard('links.v1', { title: 'T', summary: 'S', items: sparseLinks })).toBeNull();
  });
});
