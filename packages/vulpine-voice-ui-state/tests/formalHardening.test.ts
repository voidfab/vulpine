import { describe, expect, test } from 'bun:test';

import {
  BLOCK_TEXT_MAX,
  blockText,
  breakdownModel,
  cardModel,
  chartModel,
  clip,
  compareModel,
  deriveVoiceChrome,
  describeVoiceChrome,
  dictationInsertLine,
  doorFromToolActivity,
  forecastModel,
  formatNumber,
  formatShare,
  frameAsCard,
  hasUnsafeControl,
  heatmapModel,
  initialWireNotices,
  isCardSpec,
  isSttErrorMessage,
  isWireNoticeError,
  nextWriteStep,
  pageSpecOf,
  pageUrlOk,
  planWords,
  progressModel,
  readEndedLine,
  readFetchCode,
  readPositionFrom,
  readPositionLine,
  readWireNotices,
  reduceWireNotices,
  refusedReceipt,
  statusModel,
  sttReasonPhrase,
  templateSvgOk,
  timelineModel,
  WRITE_IDLE,
  type CardSpec,
  type ChartBlock,
  type PanelBlock,
  type PanelState,
  type VoiceChrome,
} from '../src/index';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

const TRIALS = 320;
const DIRTY_PAYLOADS = [
  '\x1b[31mred\x1b[0m',
  '\u009d52;c;ZXZpbA==\u009c',
  '\x1bP1$r\x1b\\',
  '\u009b2J',
  '\u202espoof\u2066\u2067\u2068\u2069\u202a\u202b\u202c\u202d\u061c\u200e\u200f',
  '\u2060wj\u2060',
  'soft\u00adhyphen',
  '\u200bzw\u200c\u200d',
  '\ufeffbom',
  '\x1b[\x1b[31m31m',
  '\x1b]0;\x1b]2;nested\x07outer\x07',
  '\x1bP1\x1bPinner\x1b\\outer\x1b\\',
  '\x1bk\x1bkinner\x1b\\title\x1b\\',
  'line1\u2028line2\u2029',
  '\x00\x07\x7f',
] as const;

function expectNoUnsafeStrings(value: unknown): void {
  if (typeof value === 'string') {
    expect(hasUnsafeControl(value)).toBe(false);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) expectNoUnsafeStrings(item);
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const entry of Object.values(value)) expectNoUnsafeStrings(entry);
  }
}

describe('formal vulpine-voice-ui-state hardening invariants', () => {
  test('describeVoiceChrome strips ANSI/C1/bidi controls and survives missing capabilities across 320 trials', () => {
    const rng = mulberry32(0xe601);
    for (let i = 0; i < TRIALS; i += 1) {
      const dirty = pick(rng, DIRTY_PAYLOADS);
      const chrome = deriveVoiceChrome({ session: 'error', error: { message: `${dirty}msg-${i}` } });
      const degraded: VoiceChrome = { ...chrome, capabilities: undefined as never };
      const rows = describeVoiceChrome(degraded);
      expect(rows).toHaveLength(10);
      for (const row of rows) {
        expect(hasUnsafeControl(row.value)).toBe(false);
        expect(row.value).not.toContain('ZXZpbA==');
      }
    }
  });

  test('templateSvgOk blocks XSS, XXE, external CSS url(), attribute-boundary handlers, and non-SVG XML across 320 trials', () => {
    const rng = mulberry32(0xe602);
    const exploits = [
      '<svg id="x"onload=alert(1)></svg>',
      "<svg id='x'onclick=alert(1)></svg>",
      '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>',
      '<svg><object data="https://evil.example/a"/></svg>',
      '<svg><embed src="https://evil.example/a"/></svg>',
      '<svg><feImage href="#a"/></svg>',
      '<svg><animate attributeName="href" to="https://evil.example/a"/></svg>',
      '<svg><set attributeName="onbegin" to="alert(1)"/></svg>',
      '<svg><style>@import url(https://evil.example/a.css);</style></svg>',
      '<svg><rect fill="url(https://evil.example/track)"/></svg>',
      '<svg><rect style="background:url(data:text/html,hi)"/></svg>',
      '<svg><a href="vbscript:msgbox(1)">x</a></svg>',
      '<svg><meta http-equiv="refresh" content="0;url=https://evil.example"/></svg>',
      '<svg><scr\x00ipt>alert(1)</script></svg>',
    ] as const;

    expect(templateSvgOk('<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use xlink:href="#g"/></svg>')).toBe(true);
    expect(templateSvgOk('<?xml version="1.0" encoding="UTF-8"?><svg viewBox="0 0 10 10"><circle r="4"/></svg>')).toBe(true);

    for (let i = 0; i < TRIALS; i += 1) {
      expect(templateSvgOk(pick(rng, exploits))).toBe(false);
    }
  });

  test('pageUrlOk and pageSpecOf reject malformed host/port combinations and C1/bidi controls across 320 trials', () => {
    const rng = mulberry32(0xe603);
    const badUrls = [
      'https://a..b/',
      'https://a:99999/',
      'https://a:0/',
      'https://a:b:c/',
      'https://a:/',
      'https://-bad.example/',
      'https://bad-.example/',
      'https://example.org:65536/path',
    ] as const;

    for (let i = 0; i < TRIALS; i += 1) {
      expect(pageUrlOk(pick(rng, badUrls))).toBe(false);
      const dirty = pick(rng, DIRTY_PAYLOADS);
      expect(pageSpecOf({ name: 'valid-page', title: `Safe${dirty}`, summary: 'Summary', url: 'https://example.org/' })).toBeNull();
      expect(pageSpecOf({ name: 'valid-page', title: 'Title', summary: `Sum${dirty}`, url: 'https://example.org/' })).toBeNull();
    }
  });

  test('formatNumber, formatShare, and clip stay finite, bounded, and surrogate-safe across 320 trials', () => {
    const rng = mulberry32(0xe604);
    expect(formatShare(Number.MAX_VALUE)).toBe('–');
    expect(formatNumber(Number.MAX_VALUE)).not.toContain('B');
    expect(formatNumber(1e30)).not.toContain('B');
    expect(clip('abcdef', Number.NaN)).toBe('');
    expect(clip('abcdef', 0.5)).toBe('');

    for (let i = 0; i < TRIALS; i += 1) {
      const share = formatShare(rng() < 0.5 ? Number.MAX_VALUE : rng() * 1e308);
      expect(share).not.toContain('Infinity');
      expect(share).not.toContain('NaN');

      const emojis = '🦊'.repeat(1 + (i % 12));
      const limit = i % 20;
      const clipped = clip(emojis, limit);
      expect(clipped.length).toBeLessThanOrEqual(limit);
      for (let k = 0; k < clipped.length; k += 1) {
        const code = clipped.charCodeAt(k);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = clipped.charCodeAt(k + 1);
          expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
        }
      }
    }
  });

  test('blockModels, blockText, chartModel, cardModel, and frameAsCard handle extreme overflow, bounds, and control stripping', () => {
    const rng = mulberry32(0xe605);
    const bd = breakdownModel({ parts: [{ label: 'a', value: Number.MAX_VALUE }, { label: 'b', value: Number.MAX_VALUE }] });
    expect(bd.parts[0]!.share).toBeCloseTo(0.5, 6);
    expect(bd.parts[1]!.share).toBeCloseTo(0.5, 6);
    expect(blockText({ type: 'breakdown.v1', parts: [{ label: 'a', value: Number.MAX_VALUE }, { label: 'b', value: Number.MAX_VALUE }] })).toBe('a 50%, b 50%');

    const cmp = compareModel({ a_label: 'old', b_label: 'new', rows: [{ label: 'x', a: -Number.MAX_VALUE, b: Number.MAX_VALUE }], better: 'up' });
    expect(cmp.rows[0]!.delta.tone).toBe('good');

    const fcText = blockText({
      type: 'forecast.v1',
      days: [{ label: 'Mon', sky: 'rain', high: 20, low: 10, precip_pct: Number.POSITIVE_INFINITY }],
    });
    expect(fcText).not.toContain('Infinity');
    expect(fcText).not.toContain('NaN');

    const tooManySeries: ChartBlock = {
      mark: 'line',
      series: Array.from({ length: 40 }, (_, s) => ({ label: `s${s}`, values: [1, 2] })),
    };
    expect(() => chartModel(tooManySeries)).toThrow();
    expect(() => chartModel({ mark: 'line', series: [{ label: 'big', values: Array.from({ length: 3000 }, () => 1) }] })).toThrow();
    expect(() => heatmapModel({ x_labels: Array.from({ length: 200 }, (_, i) => `${i}`), y_labels: Array.from({ length: 200 }, (_, i) => `${i}`), cells: [] })).toThrow();

    expect(isCardSpec({ title: 't', summary: 's', blocks: [Object.assign([], { type: 'text.v1' })] })).toBe(false);
    const links = frameAsCard('links.v1', {
      title: 'Links',
      summary: 'Summary',
      items: Array.from({ length: 15 }, (_, i) => ({ label: `Item ${i}` })),
      more: Number.MAX_SAFE_INTEGER,
    });
    expect(links).not.toBeNull();
    const listBlock = links!.blocks[0];
    expect(listBlock.type).toBe('list.v1');
    if (listBlock.type === 'list.v1') expect(Number.isSafeInteger(listBlock.more)).toBe(true);

    for (let i = 0; i < TRIALS; i += 1) {
      const dirty = pick(rng, DIRTY_PAYLOADS);
      const block: PanelBlock = { type: 'text.v1', text: `${dirty}body-${i}` };
      const txt = blockText(block);
      expect(txt.length).toBeLessThanOrEqual(BLOCK_TEXT_MAX);
      expect(hasUnsafeControl(txt)).toBe(false);

      const spec: CardSpec = {
        title: `${dirty}T`,
        subtitle: `${dirty}Sub`,
        summary: `${dirty}S`,
        flag: { text: `${dirty}ok`, state: 'ok' },
        headline: { value: 42, unit: `${dirty}ms`, delta: 5, caption: `${dirty}cap` },
        blocks: [block],
        note: `${dirty}N`,
      };
      const cm = cardModel(spec);
      expect(hasUnsafeControl(cm.title)).toBe(false);
      expect(hasUnsafeControl(cm.subtitle ?? '')).toBe(false);
      expect(hasUnsafeControl(cm.summary)).toBe(false);
      expect(hasUnsafeControl(cm.name)).toBe(false);
      expect(hasUnsafeControl(cm.description)).toBe(false);
      expect(hasUnsafeControl(cm.note ?? '')).toBe(false);
      expect(hasUnsafeControl(cm.flag?.text ?? '')).toBe(false);
      expect(hasUnsafeControl(cm.headline?.caption ?? '')).toBe(false);
      expect(hasUnsafeControl(cm.headline?.parts.text ?? '')).toBe(false);
      expect(hasUnsafeControl(cm.headline?.delta?.text ?? '')).toBe(false);
      for (const b of cm.blocks) {
        expect(hasUnsafeControl(b.kind)).toBe(false);
        expect(hasUnsafeControl(b.text)).toBe(false);
      }

      const framedCards = [
        frameAsCard('links.v1', {
          title: `${dirty}Links`,
          summary: `${dirty}Summary`,
          items: [{ label: `${dirty}Item ${i}`, detail: `${dirty}Detail ${i}` }],
        }),
        frameAsCard('visual.v1', { title: `${dirty}Vis`, summary: `${dirty}Sum`, script: 'return ui.text "x"' }),
        frameAsCard('file.v1', {
          title: `${dirty}File`,
          summary: `${dirty}PDF`,
          sha256: 'a'.repeat(64),
          mime: 'application/pdf',
          choices: [{ name: `${dirty}plan.pdf` }],
        }),
        frameAsCard('bar.v1', { title: `${dirty}Bar`, unit: `${dirty}ms`, series: [{ label: `${dirty}s1`, values: [1, 2] }] }),
        frameAsCard('table.v1', { columns: [`${dirty}col`], rows: [[`${dirty}cell`]] }),
        frameAsCard('heatmap.v1', { title: `${dirty}Heat`, unit: `${dirty}u`, x_labels: [`${dirty}x`], y_labels: [`${dirty}y`], cells: [[1]] }),
      ];
      for (const framed of framedCards) {
        expect(framed).not.toBeNull();
        expectNoUnsafeStrings(framed);
      }
    }
  });

  test('wireNotices and writeConfirm guard non-finite clocks, throwing error getters, and control smuggling across 320 trials', () => {
    const rng = mulberry32(0xe606);
    expect(doorFromToolActivity({ activity: 'home', outcome: 'error', errorUntil: Number.NaN, code: 'busy' }, 100)).toBeNull();
    expect(doorFromToolActivity({ activity: 'home', outcome: 'error', errorUntil: 500, code: 'busy' }, Number.NaN)).toBeNull();

    const infNotice = {
      ...initialWireNotices,
      door: { tool: 'home', outcome: 'busy' as const, atMs: Number.POSITIVE_INFINITY },
      readEnded: { code: 'read_fetch_failed', reason: 'failed', atMs: Number.POSITIVE_INFINITY },
    };
    const reading = readWireNotices(infNotice, 1000);
    expect(reading.door).toBeNull();
    expect(reading.read).toBeNull();

    expect(isSttErrorMessage(null as never)).toBe(false);
    expect(readFetchCode(123 as never)).toBeNull();
    expect(isWireNoticeError(null as never)).toBe(false);
    expect(readPositionFrom(null as never, 0)).toBeNull();
    expect(nextWriteStep(WRITE_IDLE, null as never)).toBe(WRITE_IDLE);

    const hostileErr = new Error('hidden');
    Object.defineProperty(hostileErr, 'message', {
      get() {
        throw new Error('getter boom');
      },
    });
    expect(refusedReceipt(hostileErr)).toEqual({ ok: false, words: 'Not done: unknown error' });

    for (let i = 0; i < TRIALS; i += 1) {
      const dirty = pick(rng, DIRTY_PAYLOADS);
      expect(hasUnsafeControl(sttReasonPhrase(`${dirty}reason_${i}`))).toBe(false);
      expect(hasUnsafeControl(readEndedLine({ code: 'read_fetch_x', reason: `${dirty}err`, atMs: 0 }))).toBe(false);
      expect(hasUnsafeControl(dictationInsertLine({ refused: { reason: `${dirty}r`, expected: `${dirty}a`, actual: `${dirty}b` } }))).toBe(false);
      expect(hasUnsafeControl(readPositionLine({ position: `${dirty}pos`, wordsRemaining: Number.NaN, state: 'reading', atMs: 0 }))).toBe(false);
      expect(hasUnsafeControl(planWords(`${dirty}plan-${i}`))).toBe(false);
      expect(hasUnsafeControl(refusedReceipt(new Error(`${dirty}cause-${i}`)).words)).toBe(false);
    }
  });

  test('progressModel, statusModel, timelineModel, forecastModel, and wire progress clamp ranges and strip controls across 320 trials', () => {
    const rng = mulberry32(0xe607);
    const badNums = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0, 0, -7, 1.9, 500, 1e308];
    const untrusted = <T,>(value: unknown): T => {
      return value as T;
    };
    const cleanDone = progressModel({
      steps: [{ label: '\x1b[31mstep\u200b', detail: '\u202edet', state: untrusted<PanelState>('\ufeffdone\x1b[0m') }],
      done: 99,
      total: 0,
    });
    expect(cleanDone.done).toBe(1);
    expect(cleanDone.total).toBe(1);
    expect(cleanDone.steps[0]).toMatchObject({ label: 'step', detail: 'det', state: 'done', tone: 'good', word: 'done' });
    expect(blockText({ type: 'progress.v1', steps: [{ label: 'a', state: untrusted<PanelState>('\u200bdone') }], done: 99, total: 0 })).toBe('1 of 1 done');

    const dedupStatus = statusModel({
      items: [
        { label: 'a', state: untrusted<PanelState>('\x1b[32mok\u200b') },
        { label: 'b', state: 'ok', value: untrusted(Object.create(null)) },
      ],
    });
    expect(dedupStatus.summary).toEqual([{ tone: 'good', text: '2 ok' }]);
    expect(dedupStatus.worst).toBe('good');

    for (let i = 0; i < TRIALS; i += 1) {
      const dirty = pick(rng, DIRTY_PAYLOADS);
      const pm = progressModel({
        steps: [
          { label: `${dirty}s1`, detail: `${dirty}d1`, state: untrusted<PanelState>(`${dirty}done`) },
          { label: `${dirty}s2`, state: untrusted<PanelState>(`${dirty}active`) },
        ],
        done: pick(rng, badNums),
        total: pick(rng, badNums),
      });
      expect(Number.isSafeInteger(pm.done) && Number.isSafeInteger(pm.total)).toBe(true);
      expect(pm.total).toBeGreaterThanOrEqual(1);
      expect(pm.done).toBeGreaterThanOrEqual(0);
      expect(pm.done).toBeLessThanOrEqual(pm.total);
      expect(Object.is(pm.done, -0) || Object.is(pm.total, -0)).toBe(false);
      expectNoUnsafeStrings(pm);

      const sm = statusModel({
        items: [
          { label: `${dirty}h1`, detail: `${dirty}d1`, value: `${dirty}val`, state: untrusted<PanelState>(`${dirty}warn`) },
          { label: `${dirty}h2`, value: pick(rng, badNums), state: untrusted<PanelState>(`${dirty}ok`) },
        ],
      });
      expectNoUnsafeStrings(sm);

      const tl = timelineModel({
        items: [{ at: `${dirty}09:00`, label: `${dirty}ev`, detail: `${dirty}d`, state: untrusted<PanelState>(`${dirty}done`) }],
        now_after: pick(rng, badNums),
      });
      if (tl.nowAfter !== null) expect(Object.is(tl.nowAfter, -0)).toBe(false);
      expectNoUnsafeStrings(tl);

      const fc = forecastModel({
        unit: `${dirty}°C`,
        days: [{ label: `${dirty}Mon`, sky: untrusted(`${dirty}rain`), high: 20, low: 10, precip_pct: pick(rng, badNums) }],
      });
      const precip = fc.rows[0]!.precipText;
      if (precip !== null) {
        const pct = Number.parseInt(precip, 10);
        expect(pct >= 1 && pct <= 100).toBe(true);
      }
      expectNoUnsafeStrings(fc);

      const st = reduceWireNotices(
        initialWireNotices,
        {
          type: 'tool_progress',
          subject: `${dirty}tool_${i}`,
          detail: `${dirty}step_${i}`,
          until: `${dirty}07:00`,
          percent: pick(rng, badNums),
          elapsedMs: pick(rng, badNums),
        },
        i,
      );
      if (st.progress?.percent !== null && st.progress?.percent !== undefined) {
        expect(st.progress.percent >= 0 && st.progress.percent <= 100 && !Object.is(st.progress.percent, -0)).toBe(true);
      }
      if (st.progress?.elapsedMs !== null && st.progress?.elapsedMs !== undefined) {
        expect(st.progress.elapsedMs >= 0 && st.progress.elapsedMs <= 86_400_000 && !Object.is(st.progress.elapsedMs, -0)).toBe(true);
      }
      expectNoUnsafeStrings(st.progress);
    }
  });
});
