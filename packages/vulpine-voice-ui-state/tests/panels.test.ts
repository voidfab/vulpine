import { describe, expect, test } from 'bun:test';

import {
  blockText,
  breakdownModel,
  cardModel,
  chartModel,
  compareModel,
  deltaTone,
  forecastModel,
  formatDelta,
  formatNumber,
  formatValue,
  heatmapModel,
  isCardSpec,
  niceScale,
  PANEL_BLOCK_KINDS,
  PANEL_LOOKS,
  progressModel,
  stateTone,
  statusModel,
  templateDrawing,
  timelineModel,
  unitY,
  valueParts,
  worstState,
  type CardSpec,
  type ChartBlock,
  type PanelBlock,
} from '../src/index';

describe('formatValue (the client formats every number)', () => {
  test('compact above ten thousand, grouped below, small values keep two significant digits', () => {
    expect(formatValue(12400)).toBe('12.4k');
    expect(formatValue(12000)).toBe('12k');
    expect(formatValue(999_999)).toBe('1M');
    expect(formatValue(2_500_000)).toBe('2.5M');
    expect(formatValue(6100)).toBe('6,100');
    expect(formatValue(212)).toBe('212');
    expect(formatValue(18.25)).toBe('18.3');
    expect(formatValue(6.8)).toBe('6.8');
    expect(formatValue(0.0031)).toBe('0.0031');
    expect(formatValue(0)).toBe('0');
  });

  test('a currency sign goes before the number, % and degrees attach after it, any other unit after a space', () => {
    expect(formatValue(0.0031, '$')).toBe('$0.0031');
    expect(formatValue(2184, '$')).toBe('$2,184');
    expect(formatValue(12, '€')).toBe('€12');
    expect(formatValue(61, '%')).toBe('61%');
    expect(formatValue(18, '°C')).toBe('18°C');
    expect(formatValue(212, 'GB')).toBe('212 GB');
    expect(valueParts(18, '°C')).toMatchObject({ prefix: '', number: '18', suffix: '°C', spaced: false, numeric: true });
    expect(valueParts(212, 'GB')).toMatchObject({ prefix: '', number: '212', suffix: 'GB', spaced: true });
    expect(valueParts(4, '$')).toMatchObject({ prefix: '$', number: '4', suffix: '' });
  });

  test('a negative number carries the true minus sign', () => {
    expect(formatNumber(-14)).toBe('−14');
    expect(formatValue(-275, 'ms')).toBe('−275 ms');
  });

  test('a text value is drawn as given', () => {
    expect(formatValue('6d 4h')).toBe('6d 4h');
    expect(formatValue('carbide')).toBe('carbide');
    expect(valueParts('1m 42s').numeric).toBe(false);
  });

  test('a delta always carries its sign; its unit defaults to none', () => {
    expect(formatDelta(3)).toBe('+3');
    expect(formatDelta(-14, 'GB')).toBe('−14 GB');
    expect(formatDelta(0.5, '%')).toBe('+0.5%');
    expect(formatDelta(0)).toBe('±0');
  });
});

describe('tones (a change is good or bad, never just up or down)', () => {
  test('better up: a rise is good; better down: a rise is bad; no change is flat', () => {
    expect(deltaTone(3)).toBe('good');
    expect(deltaTone(-14, 'up')).toBe('bad');
    expect(deltaTone(-14, 'down')).toBe('good');
    expect(deltaTone(40, 'down')).toBe('bad');
    expect(deltaTone(0)).toBe('flat');
    expect(deltaTone(null)).toBe('flat');
  });

  test('every state maps to one theme tone', () => {
    expect(stateTone('ok')).toBe('good');
    expect(stateTone('done')).toBe('good');
    expect(stateTone('warn')).toBe('warn');
    expect(stateTone('bad')).toBe('bad');
    expect(stateTone('failed')).toBe('bad');
    expect(stateTone('idle')).toBe('quiet');
    expect(stateTone('skipped')).toBe('quiet');
    expect(stateTone('active')).toBe('active');
    expect(stateTone('pending')).toBe('pending');
  });
});

describe('niceScale', () => {
  test('round ticks that cover the values', () => {
    const scale = niceScale(0, 12100, 4);
    expect(scale.min).toBe(0);
    expect(scale.max).toBeGreaterThanOrEqual(12100);
    expect(scale.ticks[0]).toBe(0);
    expect(scale.ticks.at(-1)).toBe(scale.max);
    for (const tick of scale.ticks) expect(tick % scale.step).toBe(0);
    expect(niceScale(5, 21, 4).ticks).toEqual([5, 10, 15, 20, 25]);
  });

  test('a flat range still has a span', () => {
    const scale = niceScale(7, 7, 4);
    expect(scale.max).toBeGreaterThan(scale.min);
  });
});

const steps: ChartBlock = {
  mark: 'bar',
  x: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  series: [{ label: 'steps', values: [6100, 7400, 5200, 9800, 8800, 12100, 4300] }],
  unit: 'steps',
  threshold: { value: 8000, label: 'goal' },
  highlight: 5,
};

describe('chartModel (geometry in a unit box: x 0..1 left to right, y 0..1 bottom to top)', () => {
  test('bars: one slot per value, the highlight flagged, the threshold inside the box', () => {
    const model = chartModel(steps);
    expect(model.count).toBe(7);
    expect(model.bars).toHaveLength(7);
    expect(model.bars.filter((bar) => bar.highlighted).map((bar) => bar.index)).toEqual([5]);
    const tallest = model.bars[5]!;
    expect(tallest.y1).toBeGreaterThan(model.bars[6]!.y1);
    expect(tallest.y0).toBe(0);
    expect(model.threshold).not.toBeNull();
    expect(model.threshold!.y).toBeGreaterThan(0);
    expect(model.threshold!.y).toBeLessThan(1);
    expect(model.threshold!.y).toBeCloseTo(8000 / model.yMax, 6);
    expect(model.highlight).toMatchObject({ index: 5, text: '12.1k steps' });
    expect(model.xTicks.map((tick) => tick.label)).toEqual(steps.x!);
    expect(model.xTicks.at(-1)!.last).toBe(true);
    expect(model.yTicks.map((tick) => tick.label)).toEqual(['0', '5k', '10k', '15k']);
    for (const bar of model.bars) {
      expect(bar.x0).toBeGreaterThanOrEqual(0);
      expect(bar.x1).toBeLessThanOrEqual(1);
    }
  });

  test('stacked bars sum their series; the domain holds the sums', () => {
    const model = chartModel({ mark: 'bar', stacked: true, series: [{ label: 'a', values: [2, 4] }, { label: 'b', values: [3, 1] }] });
    expect(model.bars).toHaveLength(4);
    const column0 = model.bars.filter((bar) => bar.index === 0).sort((a, b) => a.series - b.series);
    expect(column0[0]!.y0).toBe(0);
    expect(column0[1]!.y0).toBeCloseTo(column0[0]!.y1, 9);
    expect(column0[1]!.y1).toBeCloseTo(5 / model.yMax, 9);
    expect(column0[1]!.top).toBe(true);
    expect(column0[0]!.top).toBe(false);
    expect(model.yMax).toBeGreaterThanOrEqual(5);
  });

  test('grouped bars sit side by side inside their slot', () => {
    const model = chartModel({ mark: 'bar', series: [{ label: 'a', values: [2, 4] }, { label: 'b', values: [3, 1] }] });
    const [a, b] = model.bars.filter((bar) => bar.index === 0).sort((p, q) => p.series - q.series);
    expect(a!.x1).toBeLessThanOrEqual(b!.x0 + 1e-9);
    expect(b!.x1).toBeLessThanOrEqual(0.5);
  });

  test('the band sits in the box; forecast_from splits a line into a solid part and a dashed tail', () => {
    const model = chartModel({
      mark: 'line',
      x: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      series: [{ label: 'high', values: [18, 21, 19, 15, 16] }, { label: 'low', values: [7, 9, 8, 5, 6] }],
      unit: '°C',
      band: { from: 10, to: 20, label: 'comfort' },
      forecast_from: 2,
    });
    expect(model.band!.y0).toBeGreaterThan(0);
    expect(model.band!.y1).toBeLessThan(1);
    expect(model.band!.y1).toBeGreaterThan(model.band!.y0);
    expect(model.forecast!.x).toBeCloseTo(0.5, 9);
    const high = model.lines[0]!;
    expect(high.points).toHaveLength(5);
    expect(high.points[0]!.x).toBe(0);
    expect(high.points[4]!.x).toBe(1);
    const at = (p: { x: number; y: number }) => `${(p.x * 1000).toFixed(1)} ${((1 - p.y) * 1000).toFixed(1)}`;
    expect(high.solid.startsWith(`M${at(high.points[0]!)}`)).toBe(true);
    expect(high.solid.endsWith(at(high.points[2]!))).toBe(true);
    expect(high.dashed.startsWith(`M${at(high.points[2]!)}`)).toBe(true);
    expect(high.dashed.endsWith(at(high.points[4]!))).toBe(true);
    expect(model.lines[1]!.lastText).toBe('6°C');
  });

  test('a bar chart forecast marks the slots from forecast_from on', () => {
    const model = chartModel({ ...steps, forecast_from: 6 });
    expect(model.bars.filter((bar) => bar.forecast).map((bar) => bar.index)).toEqual([6]);
    expect(model.forecast!.x).toBeCloseTo(6 / 7, 9);
  });

  test('many x labels are thinned to at most six, the last kept', () => {
    const x = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
    const model = chartModel({ mark: 'line', x, series: [{ label: 'load', values: x.map((_, i) => i % 5) }] });
    expect(model.xTicks.length).toBeLessThanOrEqual(6);
    expect(model.xTicks[0]!.label).toBe('00');
    expect(model.xTicks.at(-1)!.label).toBe('23');
  });

  test('wide labels are thinned to what a phone-width card holds, evenly spaced when the count allows', () => {
    const hours = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', 'now'];
    const model = chartModel({ mark: 'area', x: hours, series: [{ label: 'memory', values: [48, 52, 57, 55, 63, 66, 61] }], unit: '%' });
    expect(model.xTicks.map((tick) => tick.label)).toEqual(['09:00', '11:00', '13:00', 'now']);
    expect(model.yTicks.map((tick) => tick.label)).toEqual(['0%', '20%', '40%', '60%', '80%']);
    const days = chartModel({ mark: 'bar', x: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], series: [{ label: 'a', values: [1, 2, 3, 4, 5, 6, 7] }], unit: '$' });
    expect(days.xTicks).toHaveLength(7);
    expect(days.yTicks.map((tick) => tick.label)[1]).toBe('$2');
  });

  test('four eight-character region labels all draw', () => {
    const regions = ['us-east', 'us-west', 'eu-west', 'ap-south'];
    const model = chartModel({ mark: 'bar', x: regions, series: [{ label: 'p95', values: [182, 151, 140, 205] }], unit: 'ms' });
    expect(model.xTicks.map((tick) => tick.label)).toEqual(regions);
    const five = Array.from({ length: 5 }, (_, i) => `node-${i}`);
    expect(chartModel({ mark: 'line', x: five, series: [{ label: 'a', values: [1, 2, 3, 4, 5] }] }).xTicks).toHaveLength(5);
    const wide = Array.from({ length: 5 }, (_, i) => `region-${String(i).padStart(9, '0')}`);
    expect(chartModel({ mark: 'bar', x: wide, series: [{ label: 'a', values: [1, 2, 3, 4, 5] }] }).xTicks.map((tick) => tick.index)).toEqual([0, 4]);
  });

  test('without a highlight, a single-series bar chart lights its last value that is not a forecast', () => {
    const model = chartModel({ mark: 'bar', series: [{ label: 'a', values: [1, 2, 3, 4] }], forecast_from: 3 });
    expect(model.bars.filter((bar) => bar.highlighted).map((bar) => bar.index)).toEqual([2]);
  });

  test('threshold labels and highlight chips avoid tall bars deterministically', () => {
    const leftTall = chartModel({
      mark: 'bar',
      series: [{ label: 'ms', values: [98, 92, 88, 20, 18, 25] }],
      threshold: { value: 60, label: 'cap' },
      highlight: 0,
    });
    expect(leftTall.threshold).toMatchObject({ labelX: 1, labelAlign: 'end', labelSide: 'above' });
    expect(leftTall.highlight).toMatchObject({ place: 'inside' });

    const middleClear = chartModel({
      mark: 'bar',
      series: [{ label: 'ms', values: [110, 105, 20, 22, 115, 112] }],
      threshold: { value: 65, label: 'cap' },
      highlight: 5,
    });
    expect(middleClear.threshold!.labelAlign).toBe('middle');
    expect(middleClear.threshold!.labelX).toBeGreaterThan(0.3);
    expect(middleClear.threshold!.labelX).toBeLessThan(0.7);
    expect(middleClear.threshold!.labelSide).toBe('above');

    const topRule = chartModel({
      mark: 'bar',
      series: [{ label: 'pct', values: [40, 45, 50, 42] }],
      threshold: { value: 96, label: 'max' },
      unit: '%',
    });
    expect(topRule.threshold!.labelSide).toBe('below');

    const tallNeighbor = chartModel({
      mark: 'bar',
      series: [{ label: 'steps', values: [100, 55, 20, 20, 20, 20, 20, 20] }],
      highlight: 1,
      unit: 'steps',
    });
    expect(tallNeighbor.highlight!.align).toBe('start');
    expect(tallNeighbor.highlight!.place).toBe('above');
  });
});

const fullCard: CardSpec = {
  title: 'Week ahead',
  subtitle: 'five days',
  summary: 'Mild and dry until Thursday, then rain on Friday.',
  flag: { text: 'rain Fri', state: 'warn' },
  headline: { value: 18, unit: '°C', delta: 3, better: 'up', caption: 'high today, warmer than yesterday' },
  blocks: [
    { type: 'forecast.v1', unit: '°C', days: [
      { label: 'Mon', sky: 'clear', high: 18, low: 7 },
      { label: 'Fri', sky: 'rain', high: 16, low: 6, precip_pct: 80 },
    ] },
    { type: 'text.v1', text: 'Pack a coat for Friday.' },
  ],
  note: 'forecast · updated 06:00',
};

describe('cardModel', () => {
  test('the slots in order: header, headline, each block, the note', () => {
    const model = cardModel(fullCard);
    expect(model.slots).toEqual(['header', 'headline', 'block:0', 'block:1', 'note']);
    expect(cardModel({ title: 't', summary: 's', blocks: [{ type: 'text.v1', text: 'x' }] }).slots).toEqual(['header', 'block:0']);
  });

  test('the card is named by its summary; its description reads the rest in slot order', () => {
    const model = cardModel(fullCard);
    expect(model.name).toBe(fullCard.summary);
    expect(model.description.indexOf('Week ahead')).toBeLessThan(model.description.indexOf('18°C'));
    expect(model.description.indexOf('18°C')).toBeLessThan(model.description.indexOf('Pack a coat'));
    expect(model.description.endsWith('forecast · updated 06:00')).toBe(true);
  });

  test('the header, the headline and the flag carry their tones', () => {
    const model = cardModel(fullCard);
    expect(model.flag).toEqual({ text: 'rain Fri', tone: 'warn' });
    expect(model.headline!.parts.number).toBe('18');
    expect(model.headline!.delta).toEqual({ text: '+3°C', tone: 'good' });
    expect(model.blocks.map((block) => block.kind)).toEqual(['forecast.v1', 'text.v1']);
  });

  test('more than four blocks: the first four are drawn', () => {
    const blocks: PanelBlock[] = Array.from({ length: 6 }, (_, i) => ({ type: 'text.v1', text: `block ${i}` }));
    expect(cardModel({ title: 't', summary: 's', blocks }).blocks).toHaveLength(4);
  });

  test('guards non-finite numeric headline values while preserving finite numbers including zero', () => {
    const base = { title: 'Load', summary: 'System load', blocks: [{ type: 'text.v1' as const, text: 'ok' }] };
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const cm = cardModel({ ...base, headline: { value: bad, unit: '%', caption: 'peak' } });
      expect(cm.headline).toBeNull();
      expect(cm.slots).toEqual(['header', 'block:0']);
      expect(cm.description).not.toContain('–');
      expect(cm.description).not.toContain('NaN');
      expect(cm.description).not.toContain('Infinity');
    }
    const zero = cardModel({ ...base, headline: { value: -0, unit: '%', caption: 'idle' } });
    expect(zero.headline?.parts.text).toBe('0%');
    expect(zero.slots).toEqual(['header', 'headline', 'block:0']);
  });

  test('sanitizes ANSI, bidi, zero-width, and BOM across cardModel and blockModels while keeping benign text intact', () => {
    const dirty = '\ufeff\x1b]0;\x1b[31mspoof\x07\u200b\u2060\u00ad\u202e';
    const unknownBlock: PanelBlock = JSON.parse(JSON.stringify({ type: `${dirty}gauge.v9` }));
    const cm = cardModel({
      title: `${dirty}Week ahead`,
      subtitle: `five${dirty} days`,
      summary: `${dirty}Mild and dry.`,
      flag: { text: `rain${dirty} Fri`, state: 'warn' },
      headline: { value: `6d${dirty} 4h`, unit: `hr${dirty}`, delta: 3, delta_unit: `h${dirty}`, caption: `uptime${dirty}` },
      blocks: [unknownBlock],
      note: `updated${dirty} 06:00`,
    });
    expect(cm.title).toBe('Week ahead');
    expect(cm.subtitle).toBe('five days');
    expect(cm.summary).toBe('Mild and dry.');
    expect(cm.name).toBe('Mild and dry.');
    expect(cm.flag?.text).toBe('rain Fri');
    expect(cm.headline?.parts.text).toBe('6d 4h hr');
    expect(cm.headline?.delta?.text).toBe('+3 h');
    expect(cm.headline?.caption).toBe('uptime');
    expect(cm.note).toBe('updated 06:00');
    expect(cm.blocks[0]!.kind).toBe('gauge.v9');
    expect(isCardSpec({ title: dirty, summary: 'ok', blocks: [{ type: 'text.v1', text: 'x' }] })).toBe(false);

    const hm = heatmapModel({ x_labels: [`06${dirty}`], y_labels: [`Mon${dirty}`], cells: [[4]], unit: `hits${dirty}` });
    expect(hm.rows[0]!.label).toBe('Mon');
    expect(hm.xTicks[0]!.label).toBe('06');
    expect(hm.unit).toBe('hits');

    const bd = breakdownModel({ parts: [{ label: `busy${dirty}`, value: 7 }], unit: `jobs${dirty}` });
    expect(bd.parts[0]!.label).toBe('busy');
    expect(bd.totalText).toBe('7 jobs');

    const cmp = compareModel({ a_label: `prev${dirty}`, b_label: `curr${dirty}`, unit: `ms${dirty}`, rows: [{ label: `p95${dirty}`, a: 10, b: 12 }] });
    expect(cmp.aLabel).toBe('prev');
    expect(cmp.bLabel).toBe('curr');
    expect(cmp.rows[0]!.label).toBe('p95');

    const fc = forecastModel({ unit: `°C${dirty}`, days: [{ label: `Mon${dirty}`, sky: 'clear', high: 18, low: 7 }] });
    expect(fc.rows[0]!.label).toBe('Mon');
    expect(fc.rows[0]!.highText).toBe('18°C');

    const pr = progressModel({ steps: [{ label: `build${dirty}`, detail: `4m${dirty}`, state: 'done' }] });
    expect(pr.steps[0]!.label).toBe('build');
    expect(pr.steps[0]!.detail).toBe('4m');

    const st = statusModel({ items: [{ label: `host${dirty}`, value: `load${dirty} 1`, detail: `ok${dirty}`, state: 'ok' }] });
    expect(st.items[0]!.label).toBe('host');
    expect(st.items[0]!.valueText).toBe('load 1');
    expect(st.items[0]!.detail).toBe('ok');

    const tl = timelineModel({ items: [{ at: `09:00${dirty}`, label: `standup${dirty}`, detail: `15m${dirty}` }] });
    expect(tl.items[0]!.at).toBe('09:00');
    expect(tl.items[0]!.label).toBe('standup');
    expect(tl.items[0]!.detail).toBe('15m');

    const ch = chartModel({
      mark: 'bar',
      x: [`Mon${dirty}`],
      series: [{ label: `steps${dirty}`, values: [10] }],
      unit: `k${dirty}`,
      threshold: { value: 5, label: `goal${dirty}` },
      band: { from: 2, to: 8, label: `target${dirty}` },
    });
    expect(ch.xTicks[0]!.label).toBe('Mon');
    expect(ch.legend[0]!.label).toBe('steps');
    expect(ch.threshold?.label).toBe('goal');
    expect(ch.band?.label).toBe('target');
  });
});

describe('isCardSpec (the frame of a card; each block is checked where it is drawn)', () => {
  test('a card frame passes; a chart body, a missing summary or no blocks do not', () => {
    expect(isCardSpec(fullCard)).toBe(true);
    expect(isCardSpec({ series: [{ label: 'a', values: [1] }] })).toBe(false);
    expect(isCardSpec({ title: 't', blocks: [{ type: 'text.v1', text: 'x' }] })).toBe(false);
    expect(isCardSpec({ title: 't', summary: 's', blocks: [] })).toBe(false);
    expect(isCardSpec({ title: 't', summary: 's', blocks: [{ text: 'no type' }] })).toBe(false);
    expect(isCardSpec(null)).toBe(false);
  });
});

describe('blockText (one line per block: the degrade target and the accessible text)', () => {
  test('each block kind projects to a short line', () => {
    expect(blockText({ type: 'stats.v1', tiles: [
      { label: 'memory', value: 61, unit: '%', of: 100 },
      { label: 'disk free', value: 212, unit: 'GB' },
      { label: 'uptime', value: '6d 4h' },
    ] })).toBe('memory 61%, disk free 212 GB, uptime 6d 4h');
    expect(blockText({ type: 'list.v1', rows: [{ label: 'a' }, { label: 'b' }, { label: 'c' }, { label: 'd' }], more: 4 })).toBe('a, b, c and 5 more');
    expect(blockText({ type: 'progress.v1', steps: [
      { label: 'build', state: 'done' }, { label: 'review', state: 'active' }, { label: 'test', state: 'pending' },
    ] })).toBe('review active, 1 of 3 done');
    expect(blockText({ type: 'table.v1', columns: ['a'], rows: [['1'], ['2']] })).toBe('a table of 2 rows');
    expect(blockText({ type: 'heatmap.v1', x_labels: ['a', 'b'], y_labels: ['c'], cells: [[1, 2]] })).toBe('a grid of 1 by 2');
    expect(blockText({ type: 'text.v1', text: 'as written' })).toBe('as written');
    expect(blockText({ type: 'status.v1', items: [
      { label: 'host one', state: 'ok' }, { label: 'host two', state: 'ok' }, { label: 'host three', state: 'bad', detail: 'not answering' },
    ] })).toBe('2 ok, 1 bad: host three not answering');
    expect(blockText({ type: 'chart.v1', ...steps })).toBe('steps 4,300 steps');
    expect(blockText({ type: 'compare.v1', a_label: 'last week', b_label: 'this week', unit: 'h', rows: [{ label: 'sleep', a: 6.8, b: 7.3 }, { label: 'focus', a: 18, b: 15 }] }))
      .toBe('focus 18 h to 15 h (last week to this week)');
    expect(blockText({ type: 'breakdown.v1', parts: [{ label: 'busy', value: 7 }, { label: 'idle', value: 3 }] })).toBe('busy 70%, idle 30%');
    expect(blockText({ type: 'forecast.v1', unit: '°C', days: [
      { label: 'Mon', sky: 'clear', high: 18, low: 7 }, { label: 'Fri', sky: 'rain', high: 16, low: 6, precip_pct: 80 },
    ] })).toBe('Mon clear, 18°C / 7°C; wettest Fri 80%');
    expect(blockText({ type: 'timeline.v1', items: [{ at: '09:00', label: 'Planning', state: 'done' }, { at: '14:00', label: 'Review' }], now_after: 0 }))
      .toBe('next: Review at 14:00');
  });

  test('a line is at most 160 characters', () => {
    expect(blockText({ type: 'text.v1', text: 'x'.repeat(280) }).length).toBeLessThanOrEqual(160);
  });

  test('every block kind is known to the kit, and the three looks are named', () => {
    expect(PANEL_BLOCK_KINDS).toHaveLength(13);
    expect(PANEL_LOOKS).toEqual(['graphite', 'field-kit', 'porcelain']);
  });

  test('non-finite numbers never leak NaN, Infinity, or broken units across formatValue, blockModels, chartModel, and blockText', () => {
    const nonFinite = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const bad of nonFinite) {
      expect(formatValue(bad, '%')).toBe('–');
      expect(formatValue(bad, '$')).toBe('–');
      expect(formatValue(bad, '°C')).toBe('–');
      expect(formatValue(bad, 'GB')).toBe('–');
      expect(valueParts(bad, '%')).toEqual({
        prefix: '',
        number: '–',
        suffix: '',
        spaced: false,
        numeric: true,
        text: '–',
      });

      expect(() => breakdownModel({ parts: [{ label: 'a', value: bad }] })).toThrow();
      expect(() => compareModel({ a_label: 'old', b_label: 'new', rows: [{ label: 'x', a: bad, b: 2 }] })).toThrow();
      expect(() => compareModel({ a_label: 'old', b_label: 'new', rows: [{ label: 'x', a: 1, b: bad }] })).toThrow();
      expect(() => forecastModel({ days: [{ label: 'Mon', sky: 'clear', high: bad, low: 5 }] })).toThrow();
      expect(() => forecastModel({ days: [{ label: 'Mon', sky: 'clear', high: 10, low: bad }] })).toThrow();
      expect(() => heatmapModel({ x_labels: ['a'], y_labels: ['b'], cells: [[bad]] })).toThrow();

      const bd = breakdownModel({ parts: [{ label: 'a', value: 3 }, { label: 'b', value: 7 }], total: bad, unit: '%' });
      expect(bd.totalText).toBe('10%');
      expect(bd.rest).toBeNull();

      const fc = forecastModel({ unit: '°C', days: [{ label: 'Mon', sky: 'rain', high: 15, low: 5, precip_pct: bad }] });
      expect(fc.rows[0]!.precipText).toBeNull();
      expect(fc.rows[0]!.wet).toBe(false);

      const st = statusModel({ items: [{ label: 'cpu', state: 'ok', value: bad }] });
      expect(st.items[0]!.valueText).toBeNull();

      const statsLine = blockText({ type: 'stats.v1', tiles: [{ label: 'mem', value: bad, unit: '%' }] });
      expect(statsLine).toBe('mem –');
      const cmpLine = blockText({ type: 'compare.v1', a_label: 'old', b_label: 'new', unit: '%', rows: [{ label: 'cpu', a: bad, b: 50 }] });
      expect(cmpLine).toBe('cpu – to 50% (old to new)');
      const bdLine = blockText({ type: 'breakdown.v1', parts: [{ label: 'busy', value: bad }, { label: 'idle', value: 5 }] });
      expect(bdLine).toBe('busy –, idle 100%');
      const fcLine = blockText({ type: 'forecast.v1', unit: '°C', days: [{ label: 'Mon', sky: 'clear', high: bad, low: 5, precip_pct: bad }] });
      expect(fcLine).toBe('Mon clear, – / 5°C');
    }

    const overflowBd = breakdownModel({
      parts: [{ label: 'a', value: Number.MAX_VALUE }, { label: 'b', value: Number.MAX_VALUE }],
      unit: 'GB',
    });
    expect(overflowBd.totalText).toBe('–');

    const extremeChart = chartModel({ mark: 'bar', series: [{ label: 'x', values: [Number.MAX_VALUE] }] });
    for (const tick of extremeChart.yTicks) {
      expect(tick.label).not.toContain('B');
      expect(tick.label).not.toContain('NaN');
      expect(tick.label).not.toContain('Infinity');
    }
  });

  test('enforces Object.hasOwn and dense-array checks across panel models, cardModel, chartModel, and blockText', () => {
    const inheritedCard = Object.create({ title: 'T', summary: 'S', blocks: [{ type: 'text.v1', text: 'x' }] });
    expect(isCardSpec(inheritedCard)).toBe(false);

    const inheritedHeadline = Object.create({ value: 42, unit: '%' });
    expect(cardModel({ title: 'T', summary: 'S', headline: inheritedHeadline, blocks: [{ type: 'text.v1', text: 'x' }] }).headline).toBeNull();

    const inheritedPart = Object.create({ label: 'spoof', value: 10 });
    expect(() => breakdownModel({ parts: [inheritedPart] })).toThrow();

    const inheritedRow = Object.create({ label: 'spoof', a: 1, b: 2 });
    expect(() => compareModel({ a_label: 'a', b_label: 'b', rows: [inheritedRow] })).toThrow();

    const inheritedDay = Object.create({ label: 'Mon', sky: 'clear', high: 10, low: 5 });
    expect(() => forecastModel({ days: [inheritedDay] })).toThrow();

    const inheritedTotal = Object.assign(Object.create({ total: 100 }), { parts: [{ label: 'a', value: 10 }] });
    expect(breakdownModel(inheritedTotal).rest).toBeNull();

    const sparseCells: number[] = [];
    sparseCells[0] = 1;
    sparseCells.length = 2;
    expect(() => heatmapModel({ x_labels: ['a', 'b'], y_labels: ['r'], cells: [sparseCells] })).toThrow();

    const sparseSeries: number[] = [];
    sparseSeries[0] = 5;
    sparseSeries.length = 2;
    expect(() => chartModel({ mark: 'bar', series: [{ label: 's', values: sparseSeries }] })).toThrow();

    const inheritedTile = Object.create({ label: 'spoof', value: 99, unit: '%' });
    expect(blockText({ type: 'stats.v1', tiles: [inheritedTile] })).toBe('');

    const okSvg = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    expect(
      templateDrawing(
        Object.assign(Object.create({ svg: { dark: okSvg, light: okSvg, width: 100, height: 100 } }), {
          type: 'template.v1' as const,
          template: 't',
          text: 'x',
        }),
      ),
    ).toBeNull();
    const inheritedSvgCases: readonly object[] = [
      Object.assign(Object.create({ dark: okSvg }), { light: okSvg, width: 100, height: 100 }),
      Object.assign(Object.create({ light: okSvg }), { dark: okSvg, width: 100, height: 100 }),
      Object.assign(Object.create({ width: 100 }), { dark: okSvg, light: okSvg, height: 100 }),
      Object.assign(Object.create({ height: 100 }), { dark: okSvg, light: okSvg, width: 100 }),
    ];
    for (const svgWithInherited of inheritedSvgCases) {
      expect(
        Reflect.apply(templateDrawing, undefined, [
          { type: 'template.v1', template: 't', text: 'x', svg: svgWithInherited },
        ]),
      ).toBeNull();
    }
  });

  test('chartModel xTicksOf fails closed on sparse holes or non-string labels and tone/scale enforce own-property and dense checks', () => {
    const sparseX: string[] = [];
    sparseX[0] = 'Mon';
    sparseX[2] = 'Wed';
    const sparseChart = chartModel({ mark: 'bar', x: sparseX, series: [{ label: 's', values: [1, 2, 3] }] });
    expect(sparseChart.xTicks).toEqual([]);

    const mixedX: unknown[] = ['Mon', 123, 'Wed'];
    const mixedChart = Reflect.apply(chartModel, undefined, [
      { mark: 'bar', x: mixedX, series: [{ label: 's', values: [1, 2, 3] }] },
    ]);
    expect(mixedChart.xTicks).toEqual([]);

    const cleanChart = chartModel({
      mark: 'bar',
      x: ['Mon\uD800', 'Tue', 'Wed'],
      series: [{ label: 's', values: [1, 2, 3] }],
    });
    expect(cleanChart.xTicks.map((t) => [t.index, t.label])).toEqual([
      [0, 'Mon'],
      [1, 'Tue'],
      [2, 'Wed'],
    ]);

    expect(Reflect.apply(stateTone, undefined, [{ toString: () => 'bad' }])).toBe('quiet');
    expect(Reflect.apply(deltaTone, undefined, [5, 'invalid'])).toBe('good');
    expect(Reflect.apply(worstState, undefined, [[undefined, null, 42]])).toBe('ok');
    expect(unitY(5, Object.create({ min: 0, max: 10 }))).toBe(0);
  });
});
