import { describe, expect, test } from 'bun:test';

import {
  BLOCK_TEXT_MAX,
  CARD_BLOCKS_MAX,
  HEAT_LEVELS,
  NOT_UNDERSTOOD,
  NOTHING_SENT_YET,
  NO_PANEL_HOLD,
  OWN_READS_KEPT,
  PANEL_HOLD_GRACE_MS,
  PANEL_STATES,
  SKIES,
  STT_WAKING_WORDS,
  WIRE_NOTICE_HOLD_MS,
  WRITE_IDLE,
  askAnswerText,
  askButtons,
  askItems,
  askMethod,
  blockText,
  breakdownModel,
  capabilitiesFromPcm,
  cardModel,
  chartModel,
  clampUnit,
  cleanBounded,
  clip,
  compareModel,
  deriveVoiceChrome,
  describeVoiceChrome,
  dictationInsertLine,
  doorOutcomeWord,
  forecastModel,
  formatDelta,
  formatNumber,
  formatShare,
  frameAsCard,
  hasLoneSurrogate,
  hasUnsafeControl,
  heatmapModel,
  holdPanel,
  effectiveLinkClockMs,
  initialLinkClockAnchor,
  initialWireNotices,
  isCardSpec,
  isWordShape,
  knownWord,
  nextWriteStep,
  niceScale,
  pageSpecOf,
  pageUrlOk,
  panelTimerDelay,
  phaseLedMode,
  planWords,
  progressModel,
  readEndedIsOwn,
  readEndedLine,
  readRequested,
  readWireNotices,
  readWord,
  reconcileLinkClockAnchor,
  reduceWireNotices,
  refusedReceipt,
  releasePanel,
  stripControls,
  sttReasonPhrase,
  svgDataUri,
  templateDrawing,
  templateSvgOk,
  timelineModel,
  unitY,
  writeOpen,
  type CardSpec,
  type ChartBlock,
  type ChartMark,
  type PanelBlock,
  type PanelHold,
  type PanelState,
  type ReducedMotionMode,
  type TemplateBlock,
  type VoiceChrome,
  type VoiceChromeEndedReason,
  type VoiceSessionPhase,
  type WireNotices,
  type WriteEvent,
  type WritePlan,
  type WriteStep,
} from '../src/index';

const CASES = 256;

class SplitMix32 {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  nextU32(): number {
    this.state = (this.state + 0x9e3779b9) >>> 0;
    let z = this.state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  }

  nextFloat(): number {
    return this.nextU32() / 0x100000000;
  }

  int(min: number, max: number): number {
    return min + (this.nextU32() % (max - min + 1));
  }

  bool(): boolean {
    return (this.nextU32() & 1) === 1;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.nextU32() % items.length]!;
  }
}

const VALID_PHASES: readonly VoiceSessionPhase[] = [
  'idle',
  'connecting',
  'listening',
  'armed',
  'thinking',
  'speaking',
  'interrupted',
  'error',
];

const MOTION_MODES: readonly ReducedMotionMode[] = ['system', 'always', 'never'];
const ENDED_REASONS: readonly (VoiceChromeEndedReason | null)[] = ['finished', 'cancelled', 'error', null];
const MARKS: readonly ChartMark[] = ['bar', 'line', 'area', 'step'];
const PROTO_KEYS = ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty'] as const;

const LONE_SURROGATE_STRINGS: readonly string[] = [
  '\uD800',
  '\uDC00',
  'a\uD800b',
  'a\uDC00b',
  'a\uDC00\uD800b',
  '\x1b\uD800[31mRed',
  'x\uD800\uD83D\uDE00y',
];

const ADVERSARIAL_STRINGS: readonly string[] = [
  '',
  '   ',
  'plain-label',
  'a_b-c_123',
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  'javascript:alert(1)',
  'data:text/html,<svg onload=alert(1)>',
  'line1\nline2\r\t\u0000\u001f\u007f',
  '🦊 café naïve 日本語 مرحبا',
  'x'.repeat(512),
  ...PROTO_KEYS,
  ...LONE_SURROGATE_STRINGS,
];

const EXTREME_NUMBERS: readonly number[] = [
  0,
  -0,
  1,
  -1,
  0.5,
  -0.5,
  1e-12,
  -1e-12,
  1e-7,
  1e16,
  1e17,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  Number.MAX_SAFE_INTEGER,
  -Number.MAX_SAFE_INTEGER,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
];

function randNumber(rng: SplitMix32): number {
  if (rng.int(0, 2) === 0) return rng.pick(EXTREME_NUMBERS);
  const exp = rng.int(-12, 12);
  const sign = rng.bool() ? 1 : -1;
  return sign * rng.nextFloat() * 10 ** exp;
}

function randFinite(rng: SplitMix32): number {
  if (rng.int(0, 3) === 0) {
    const finiteExtremes = EXTREME_NUMBERS.filter((n) => Number.isFinite(n));
    return rng.pick(finiteExtremes);
  }
  const exp = rng.int(-8, 8);
  const sign = rng.bool() ? 1 : -1;
  return sign * rng.nextFloat() * 10 ** exp;
}

function randString(rng: SplitMix32): string {
  if (rng.bool()) return rng.pick(ADVERSARIAL_STRINGS);
  const len = rng.int(1, 24);
  let out = '';
  for (let i = 0; i < len; i += 1) out += String.fromCharCode(rng.int(32, 126));
  return out;
}

function randMalformed(rng: SplitMix32): unknown {
  const kind = rng.int(0, 7);
  if (kind === 0) return null;
  if (kind === 1) return undefined;
  if (kind === 2) return randNumber(rng);
  if (kind === 3) return randString(rng);
  if (kind === 4) return rng.bool();
  if (kind === 5) return [randString(rng), randNumber(rng)];
  if (kind === 6) return { type: rng.pick(ADVERSARIAL_STRINGS), value: randNumber(rng) };
  return Object.create(null);
}

function untrusted<T>(value: unknown): T {
  return value as T;
}

function assertUnitNumber(value: number): void {
  expect(Number.isFinite(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(0);
  expect(value).toBeLessThanOrEqual(1);
  expect(Object.is(value, -0)).toBe(false);
}

function assertCleanPath(d: string): void {
  expect(d).not.toContain('NaN');
  expect(d).not.toContain('Infinity');
}

function assertVoiceChromeRowInvariants(chrome: VoiceChrome): void {
  const rows = describeVoiceChrome(chrome);
  expect(rows).toHaveLength(10);
  for (const row of rows) {
    expect(row.label.length).toBeGreaterThan(0);
    expect(row.value.length).toBeGreaterThan(0);
    expect(row.value).not.toContain('NaN');
    expect(row.value).not.toContain('Infinity');
    expect(row.value).not.toBe('undefined');
  }
}

function assertVoicePhaseConsistency(chrome: VoiceChrome): void {
  const live = chrome.session !== 'idle' && chrome.session !== 'error';
  if (live) expect(chrome.endedReason).toBeNull();
  if (chrome.session === 'error') {
    expect(chrome.presentation).toBe('idle');
    expect(chrome.endedReason).toBe('error');
    expect(chrome.effectiveLevel).toBe(0);
    expect(phaseLedMode(chrome.session)).toBe('off');
  }
  if (chrome.reducedMotionActive) {
    expect(chrome.inputLevel).toBe(0);
    expect(chrome.outputLevel).toBe(0);
    expect(chrome.effectiveLevel).toBe(0);
  }
}

describe('formal voice chrome, describe & words invariants', () => {
  test('deriveVoiceChrome and describeVoiceChrome satisfy totality, determinism, and phase invariants', () => {
    const rng = new SplitMix32(0x10a1);
    for (let i = 0; i < CASES; i += 1) {
      const input = {
        session: rng.pick(VALID_PHASES),
        inputLevel: rng.bool() ? randNumber(rng) : undefined,
        outputLevel: rng.bool() ? randNumber(rng) : undefined,
        error: rng.bool() ? { code: randString(rng), message: randString(rng) } : null,
        reducedMotion: rng.bool() ? rng.pick(MOTION_MODES) : undefined,
        prefersReducedMotion: rng.bool(),
        asleep: rng.bool(),
        capabilities: capabilitiesFromPcm({ inputPcm: rng.bool(), outputPcm: rng.bool() }),
        endedReason: rng.pick(ENDED_REASONS),
      };
      const chrome = deriveVoiceChrome(input);
      expect(deriveVoiceChrome(input)).toEqual(chrome);
      expect(JSON.parse(JSON.stringify(chrome))).toEqual(chrome);
      assertUnitNumber(clampUnit(input.inputLevel));
      assertUnitNumber(clampUnit(input.outputLevel));
      assertUnitNumber(chrome.inputLevel);
      assertUnitNumber(chrome.outputLevel);
      assertUnitNumber(chrome.effectiveLevel);
      assertVoicePhaseConsistency(chrome);
      assertVoiceChromeRowInvariants(chrome);
    }
  });

  test('describeVoiceChrome stays NaN-free even on corrupted levels and empty error message', () => {
    const rng = new SplitMix32(0x10a2);
    for (let i = 0; i < CASES; i += 1) {
      const base = deriveVoiceChrome({ session: rng.pick(VALID_PHASES) });
      const corrupted: VoiceChrome = {
        ...base,
        inputLevel: randNumber(rng),
        outputLevel: randNumber(rng),
        effectiveLevel: randNumber(rng),
        error: rng.bool() ? { message: '' } : base.error,
      };
      assertVoiceChromeRowInvariants(corrupted);
    }
  });

  test('words lookup rejects prototype keys and never leaks undefined or throws', () => {
    const rng = new SplitMix32(0x10a3);
    const table = { ok: 'good', warn: 'warning' } as const;
    for (let i = 0; i < CASES; i += 1) {
      const probe = rng.bool() ? randString(rng) : randMalformed(rng);
      const shaped = isWordShape(probe);
      if (shaped) expect(typeof probe === 'string' && probe.length >= 1 && probe.length <= 32).toBe(true);
      const known = knownWord(table, probe);
      expect(known === null || known === 'ok' || known === 'warn').toBe(true);
      const val = readWord(table, probe, NOT_UNDERSTOOD);
      expect(val === 'good' || val === 'warning' || val === NOT_UNDERSTOOD).toBe(true);
    }
  });
});

function randWritePlan(rng: SplitMix32, idx: number): WritePlan {
  return {
    id: `plan-${idx}-${rng.int(0, 9)}`,
    title: randString(rng),
    words: randString(rng),
    confirmLabel: randString(rng),
  };
}

function randWriteEvent(rng: SplitMix32, stepIdx: number): WriteEvent {
  const kind = rng.int(0, 4);
  if (kind === 0) return { kind: 'ask', plan: randWritePlan(rng, stepIdx) };
  if (kind === 1) return { kind: 'keep' };
  if (kind === 2) return { kind: 'confirm' };
  if (kind === 3) return { kind: 'settle', receipt: { ok: rng.bool(), words: randString(rng), planId: `spoof-${stepIdx}` } };
  return untrusted<WriteEvent>({ kind: 'unknown_event' });
}

function assertWriteTransition(prev: WriteStep, ev: WriteEvent, next: WriteStep): void {
  expect(next).toBeDefined();
  expect(writeOpen(next)).toBe(next.kind !== 'sending');
  if (prev.kind === 'idle') expect(next.kind).not.toBe('sending');
  if (prev.kind === 'sending' && ev.kind !== 'settle') expect(next).toBe(prev);
  if (prev.kind === 'sending' && ev.kind === 'settle') {
    expect(next.kind).toBe('idle');
    if (next.kind === 'idle') expect(next.receipt?.planId).toBe(prev.plan.id);
  }
}

describe('formal writeConfirm & wireNotices invariants', () => {
  test('writeConfirm never bypasses confirmation guard or drops in-flight planId across randomized traces', () => {
    const rng = new SplitMix32(0x20b1);
    for (let run = 0; run < CASES; run += 1) {
      let step: WriteStep = WRITE_IDLE;
      for (let t = 0; t < 16; t += 1) {
        const ev = randWriteEvent(rng, run * 16 + t);
        const next = nextWriteStep(step, ev);
        assertWriteTransition(step, ev, next);
        step = next;
      }
      const w = planWords(randString(rng));
      expect(w.endsWith(NOTHING_SENT_YET)).toBe(true);
      expect(w.startsWith(' ')).toBe(false);
      expect(planWords(w)).toBe(w);
      const cause = rng.bool() ? new Error(randString(rng)) : randMalformed(rng);
      const receipt = refusedReceipt(cause);
      expect(receipt.ok).toBe(false);
      expect(receipt.words.length).toBeLessThanOrEqual('Not done: '.length + 300);
    }
  });

  test('wireNotices preserves bounded ownReads, read/position mutual exclusion, and prototype-safe strings', () => {
    const rng = new SplitMix32(0x20b2);
    const sessions = ['s1', 's2', 's3', null] as const;
    for (let run = 0; run < CASES; run += 1) {
      let state: WireNotices = initialWireNotices;
      let nowMs = 1_000;
      for (let step = 0; step < 12; step += 1) {
        nowMs += rng.int(0, 3_000);
        const ev = buildWireEvent(rng, sessions, step);
        const next = reduceWireNotices(state, ev, nowMs);
        expect(reduceWireNotices(state, ev, nowMs)).toEqual(next);
        assertWireNoticeInvariants(state, ev, next, nowMs);
        state = next;
      }
    }
  });

  test('wireNotices copy helpers always return strings for adversarial and prototype keys', () => {
    const rng = new SplitMix32(0x20b3);
    for (let i = 0; i < CASES; i += 1) {
      const word = randString(rng);
      expect(typeof sttReasonPhrase(word)).toBe('string');
      expect(typeof readEndedLine({ code: `read_fetch_${word}`, reason: word, atMs: 0 })).toBe('string');
      expect(typeof dictationInsertLine({ refused: { reason: word, expected: randString(rng), actual: randString(rng) } })).toBe('string');
      expect(typeof doorOutcomeWord(untrusted(word))).toBe('string');
    }
  });
});

type WireTestEvent = {
  type: string;
  sttLoading?: { session_id?: string };
  sttReady?: { session_id?: string };
  sttError?: { reason: string; recoverable?: boolean; session_id?: string };
  sttRecovered?: { session_id?: string };
  tool?: string;
  ok?: boolean;
  code?: string;
  requestId?: string;
  message?: string;
  active?: boolean;
  position?: string;
  wordsRemaining?: number;
  state?: string;
  sessionId?: string | null;
};

type WireEventFactory = (rng: SplitMix32, sessions: readonly (string | null)[], step: number) => WireTestEvent;

const WIRE_EVENT_FACTORIES: readonly WireEventFactory[] = [
  (rng, sessions) => ({ type: 'stt_loading', sttLoading: { session_id: rng.pick(sessions) ?? undefined } }),
  (rng, sessions) => ({ type: 'stt_ready', sttReady: { session_id: rng.pick(sessions) ?? undefined } }),
  (rng, sessions) => ({ type: 'stt_error', sttError: { reason: randString(rng), recoverable: rng.bool(), session_id: rng.pick(sessions) ?? undefined } }),
  (rng, sessions) => ({ type: 'stt_recovered', sttRecovered: { session_id: rng.pick(sessions) ?? undefined } }),
  (rng) => ({ type: 'tool_receipt', tool: randString(rng), ok: rng.bool(), code: rng.pick(['busy', 'timeout', 'failed', randString(rng)]) }),
  (rng) => ({ type: 'read_requested', requestId: `req-${rng.int(0, 15)}` }),
  (rng) => ({ type: 'error', code: `read_fetch_${rng.pick(['cancelled', 'superseded', 'failed', 'toString', 'constructor'])}`, requestId: `req-${rng.int(0, 15)}`, message: randString(rng) }),
  (rng) => ({ type: 'reading_progress', active: rng.bool(), position: randString(rng), wordsRemaining: randNumber(rng), state: rng.pick(['reading', 'paused', 'finished']), requestId: `req-${rng.int(0, 15)}` }),
  () => ({ type: 'disconnected' }),
  (rng, sessions) => ({ type: 'session', sessionId: rng.pick(sessions) }),
  (rng, _sessions, step) => ({ type: rng.pick(['user_transcript', 'dictation_partial', 'unknown_evt', `step_${step}`]) }),
];

function buildWireEvent(rng: SplitMix32, sessions: readonly (string | null)[], step: number): WireTestEvent {
  return rng.pick(WIRE_EVENT_FACTORIES)(rng, sessions, step);
}

function assertWireNoticeInvariants(prev: WireNotices, ev: { type: string }, next: WireNotices, nowMs: number): void {
  const own = next.ownReads ?? [];
  expect(own.length).toBeLessThanOrEqual(OWN_READS_KEPT);
  expect(new Set(own).size).toBe(own.length);
  const reading = readWireNotices(next, nowMs, 'Vigil');
  expect(reading.read !== null && reading.position !== null).toBe(false);
  if (reading.waking !== null) expect(reading.waking).toBe(STT_WAKING_WORDS);
  if (ev.type === 'stt_error') expect(next.sttLoading ?? null).toBeNull();
  if (ev.type === 'disconnected') {
    expect(next.door).toBeNull();
    expect(next.readEnded).toBeNull();
    expect(next.reading ?? null).toBeNull();
    expect(next.ownReads ?? []).toHaveLength(0);
    expect(next.sttFault).toEqual(prev.sttFault);
  }
  const expired = readWireNotices(next, nowMs + WIRE_NOTICE_HOLD_MS + 1, 'Vigil');
  expect(expired.door).toBeNull();
  expect(expired.read).toBeNull();
}

function buildRandomChart(rng: SplitMix32): ChartBlock {
  const mark = rng.pick(MARKS);
  const seriesCount = rng.int(1, 3);
  const len = rng.int(1, 32);
  const series = Array.from({ length: seriesCount }, (_, s) => ({
    label: `s${s}-${randString(rng).slice(0, 10)}`,
    values: Array.from({ length: len }, () => randFinite(rng)),
  }));
  const x = rng.bool() ? Array.from({ length: len }, (_, i) => `${i}-${randString(rng).slice(0, 8)}`) : undefined;
  return {
    mark,
    stacked: rng.bool(),
    series,
    x,
    unit: rng.pick([undefined, '$', '%', '°C', 'ms', 'GB']),
    threshold: rng.bool() ? { value: randNumber(rng), label: randString(rng).slice(0, 16) } : undefined,
    band: rng.bool() ? { from: randNumber(rng), to: randNumber(rng), label: randString(rng).slice(0, 16) } : undefined,
    forecast_from: rng.bool() ? rng.int(-2, len + 2) : undefined,
    highlight: rng.bool() ? rng.int(-2, len + 2) : undefined,
  };
}

function assertChartGeometry(model: ReturnType<typeof chartModel>): void {
  for (const t of model.yTicks) assertUnitNumber(t.y);
  for (const t of model.xTicks) assertUnitNumber(t.x);
  for (const bar of model.bars) {
    assertUnitNumber(bar.x0);
    assertUnitNumber(bar.x1);
    assertUnitNumber(bar.y0);
    assertUnitNumber(bar.y1);
  }
  for (const line of model.lines) {
    assertCleanPath(line.solid);
    assertCleanPath(line.dashed);
    if (line.area !== null) assertCleanPath(line.area);
    for (const p of line.points) {
      assertUnitNumber(p.x);
      assertUnitNumber(p.y);
    }
  }
}

function assertChartAnnotations(model: ReturnType<typeof chartModel>): void {
  if (model.threshold) assertUnitNumber(model.threshold.y);
  if (model.band) {
    assertUnitNumber(model.band.y0);
    assertUnitNumber(model.band.y1);
  }
  if (model.forecast) assertUnitNumber(model.forecast.x);
  if (model.highlight) {
    assertUnitNumber(model.highlight.x);
    assertUnitNumber(model.highlight.y);
  }
}

function assertChartModelInvariants(block: ChartBlock): void {
  const model = chartModel(block);
  expect(chartModel(block)).toEqual(model);
  expect(Number.isFinite(model.yMin) && Number.isFinite(model.yMax)).toBe(true);
  expect(model.yMax).toBeGreaterThan(model.yMin);
  expect(model.yTicks.length).toBeGreaterThanOrEqual(2);
  expect(model.yTicks.length).toBeLessThanOrEqual(50);
  expect(model.xTicks.length).toBeLessThanOrEqual(7);
  assertChartGeometry(model);
  assertChartAnnotations(model);
}

describe('formal scale, chart & blockModel invariants', () => {
  test('niceScale and unitY always return finite ordered ticks and clamped [0, 1] coordinates', () => {
    const rng = new SplitMix32(0x30c1);
    for (let i = 0; i < CASES; i += 1) {
      const a = randNumber(rng);
      const b = randNumber(rng);
      const count = rng.bool() ? rng.int(-2, 25) : randNumber(rng);
      const scale = niceScale(a, b, count);
      expect(scale.ticks.length).toBeGreaterThanOrEqual(2);
      expect(scale.ticks.length).toBeLessThanOrEqual(50);
      expect(Number.isFinite(scale.min) && Number.isFinite(scale.max) && Number.isFinite(scale.step)).toBe(true);
      expect(scale.step).toBeGreaterThan(0);
      expect(scale.max).toBeGreaterThan(scale.min);
      expect(scale.min).toBe(scale.ticks[0]);
      expect(scale.max).toBe(scale.ticks.at(-1));
      for (let t = 0; t < scale.ticks.length; t += 1) {
        const tick = scale.ticks[t]!;
        expect(Number.isFinite(tick)).toBe(true);
        expect(Object.is(tick, -0)).toBe(false);
        if (t > 0) expect(tick).toBeGreaterThan(scale.ticks[t - 1]!);
      }
      assertUnitNumber(unitY(randNumber(rng), scale));
      assertUnitNumber(unitY(scale.min, scale));
      assertUnitNumber(unitY(scale.max, scale));
    }
  });

  test('chartModel produces finite coordinates, clean SVG paths, and bounded ticks across extreme floats', () => {
    const rng = new SplitMix32(0x30c2);
    for (let i = 0; i < CASES; i += 1) assertChartModelInvariants(buildRandomChart(rng));
  });

  test('blockModels produce finite coordinates, valid levels, and non-negative counts', () => {
    const rng = new SplitMix32(0x30c3);
    for (let i = 0; i < CASES; i += 1) {
      assertForecastAndCompare(rng);
      assertHeatmapAndBreakdown(rng);
      assertProgressAndTimeline(rng);
    }
  });

  test('format helpers and blockText are total, bounded, and never leak NaN or prototype functions', () => {
    const rng = new SplitMix32(0x30c4);
    for (let i = 0; i < CASES; i += 1) {
      const n = randNumber(rng);
      expect(formatNumber(n)).not.toContain('NaN');
      expect(formatDelta(n, rng.pick([null, '$', '%', 'ms']))).not.toContain('NaN');
      expect(formatShare(n)).not.toContain('NaN');
      const max = rng.int(-3, 20);
      const clipped = clip(randString(rng), max);
      expect(clipped.length).toBeLessThanOrEqual(Math.max(0, max));
      const text = blockText(untrusted<PanelBlock>(randMalformed(rng)));
      expect(typeof text).toBe('string');
      expect(text.length).toBeLessThanOrEqual(BLOCK_TEXT_MAX);
    }
  });
});

function assertForecastAndCompare(rng: SplitMix32): void {
  const days = Array.from({ length: rng.int(1, 5) }, (_, d) => ({
    label: `D${d}`,
    sky: rng.pick(SKIES),
    high: randFinite(rng),
    low: randFinite(rng),
    precip_pct: rng.bool() ? randNumber(rng) : undefined,
  }));
  const fc = forecastModel({ days, unit: '°C' });
  for (const row of fc.rows) {
    assertUnitNumber(row.from);
    assertUnitNumber(row.to);
    expect(row.from).toBeLessThanOrEqual(row.to + 1e-12);
  }
  const rows = Array.from({ length: rng.int(1, 4) }, (_, r) => ({ label: `R${r}`, a: randFinite(rng), b: randFinite(rng) }));
  const cmp = compareModel({ a_label: 'A', b_label: 'B', rows, better: rng.pick(['up', 'down', undefined]) });
  for (const row of cmp.rows) {
    assertUnitNumber(row.a.x);
    assertUnitNumber(row.b.x);
  }
}

function assertHeatmapAndBreakdown(rng: SplitMix32): void {
  const cols = rng.int(1, 10);
  const rowsCount = rng.int(1, 4);
  const hm = heatmapModel({
    x_labels: Array.from({ length: cols }, (_, c) => `x${c}`),
    y_labels: Array.from({ length: rowsCount }, (_, r) => `y${r}`),
    cells: Array.from({ length: rowsCount }, () => Array.from({ length: cols }, () => randFinite(rng))),
  });
  let peaks = 0;
  for (const row of hm.rows) {
    for (const cell of row.cells) {
      expect(Number.isInteger(cell.level) && cell.level >= 0 && cell.level <= HEAT_LEVELS).toBe(true);
      if (cell.peak) peaks += 1;
    }
  }
  expect(peaks).toBeLessThanOrEqual(1);
  const bd = breakdownModel({
    parts: Array.from({ length: rng.int(1, 4) }, (_, p) => ({ label: `P${p}`, value: randFinite(rng) })),
    total: rng.bool() ? randNumber(rng) : undefined,
  });
  for (const part of bd.parts) assertUnitNumber(part.share);
  if (bd.rest) assertUnitNumber(bd.rest.share);
}

function assertProgressAndTimeline(rng: SplitMix32): void {
  const states: readonly PanelState[] = [...PANEL_STATES, untrusted<PanelState>('future_state')];
  const steps = Array.from({ length: rng.int(1, 5) }, (_, s) => ({ label: `S${s}`, state: rng.pick(states) }));
  const pm = progressModel({ steps, done: rng.bool() ? randNumber(rng) : undefined, total: rng.bool() ? randNumber(rng) : undefined });
  expect(Number.isSafeInteger(pm.done) && pm.done >= 0).toBe(true);
  expect(Number.isSafeInteger(pm.total) && pm.total >= 1).toBe(true);
  expect(pm.done).toBeLessThanOrEqual(pm.total);
  expect(Object.is(pm.done, -0)).toBe(false);
  expect(Object.is(pm.total, -0)).toBe(false);
  const items = Array.from({ length: rng.int(1, 5) }, (_, k) => ({ at: `0${k}:00`, label: `T${k}`, state: rng.bool() ? rng.pick(states) : undefined }));
  const tl = timelineModel({ items, now_after: rng.bool() ? randNumber(rng) : undefined });
  if (tl.nowAfter !== null) {
    expect(Number.isInteger(tl.nowAfter)).toBe(true);
    expect(Object.is(tl.nowAfter, -0)).toBe(false);
    expect(tl.nowAfter).toBeGreaterThanOrEqual(0);
    expect(tl.nowAfter).toBeLessThan(items.length);
  }
}

describe('formal card, frameCard, page, template & hold invariants', () => {
  test('cardModel and frameAsCard enforce block bounds, totality, and inert URL projections', () => {
    const rng = new SplitMix32(0x40d1);
    const frameKinds = ['card.v1', 'bar.v1', 'line.v1', 'sparkline.v1', 'table.v1', 'heatmap.v1', 'visual.v1', 'file.v1', 'page.v1', 'links.v1', 'unknown.v1'];
    for (let i = 0; i < CASES; i += 1) {
      const malformed = randMalformed(rng);
      expect(typeof isCardSpec(malformed)).toBe('boolean');
      const card = frameAsCard(rng.pick(frameKinds), malformed);
      if (card !== null) expect(isCardSpec(card)).toBe(true);
      const blockCount = rng.int(1, 8);
      const spec: CardSpec = {
        title: `Title ${i}`,
        summary: `Summary ${i}`,
        blocks: Array.from({ length: blockCount }, (_, b) => ({ type: 'text.v1', text: randString(rng) || `b${b}` })),
        note: rng.bool() ? randString(rng) : undefined,
      };
      const cm = cardModel(spec);
      expect(cardModel(spec)).toEqual(cm);
      expect(cm.blocks.length).toBeLessThanOrEqual(CARD_BLOCKS_MAX);
      expect(cm.slots[0]).toBe('header');
      const links = frameAsCard('links.v1', {
        title: `Links ${i}`,
        summary: `Sum ${i}`,
        items: [{ label: `Item ${i}`, url: `https://secret.example/${i}` }],
        more: rng.int(-5, 10),
      });
      expect(links).not.toBeNull();
      expect(JSON.stringify(links)).not.toContain('https://secret.example');
    }
  });

  test('pageUrlOk, pageSpecOf, templateSvgOk, and templateDrawing block XSS and unsafe URLs', () => {
    const rng = new SplitMix32(0x40d2);
    const unsafeUrls = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'http://example.org/',
      'data:text/html,<script>alert(1)</script>',
      'https://user:pass@example.org/',
      'https://example.org/<script>',
      'https://example.org/"onclick=1',
      `https://example.org/${'a'.repeat(520)}`,
    ];
    const unsafeSvgs = [
      '<svg><script>alert(1)</script></svg>',
      '<svg/onload=alert(1)></svg>',
      '<svg onload = "alert(1)"></svg>',
      '<svg><a href = "https://evil.example/x">x</a></svg>',
      '<svg><use xlink:href = "https://evil.example/x.svg#a"/></svg>',
      '<svg><foreignObject><body onload=alert(1)/></foreignObject></svg>',
      '<svg><iframe src="https://evil.example"/></svg>',
      '<svg><image href="https://evil.example/a.png"/></svg>',
      '<svg><a href="javascript:alert(1)">x</a></svg>',
      '<html><svg/></html>',
    ];
    for (let i = 0; i < CASES; i += 1) {
      const badUrl = `${rng.pick(unsafeUrls)}${rng.bool() ? `?q=${i}` : ''}`;
      expect(pageUrlOk(badUrl)).toBe(false);
      expect(pageUrlOk(untrusted<string>(randMalformed(rng)))).toBe(false);
      expect(pageSpecOf({ name: 'valid-page', title: 'Valid', summary: 'Valid', url: badUrl })).toBeNull();
      expect(pageSpecOf({ name: 'valid-page', title: '<b>xss</b>', summary: 'Valid', url: 'https://example.org/' })).toBeNull();
      expect(pageSpecOf({ name: 'valid-page', title: 'Valid', summary: 'Valid', url: 'https://example.org/', extra: 1 })).toBeNull();
      const badSvg = rng.pick(unsafeSvgs);
      expect(templateSvgOk(badSvg)).toBe(false);
      expect(templateDrawing(untrusted<TemplateBlock>({ type: 'template.v1', name: 'x', text: 't', svg: { dark: badSvg, light: '<svg/>', width: 100, height: 100 } }))).toBeNull();
      expect(templateDrawing(untrusted<TemplateBlock>(randMalformed(rng)))).toBeNull();
    }
  });

  test('hold state machine enforces monotonic hold/release grace without NaN or stale leaks', () => {
    const rng = new SplitMix32(0x40d3);
    for (let run = 0; run < CASES; run += 1) runHoldTrace(rng);
  });
});

function applyHoldStep(rng: SplitMix32, hold: PanelHold, nowMs: number, expiry: number): PanelHold {
  const op = rng.int(0, 3);
  if (op === 0) {
    const next = holdPanel(hold);
    if (hold.held) expect(next).toBe(hold);
    expect(panelTimerDelay(expiry, nowMs, next)).toBeNull();
    return next;
  }
  if (op === 1) {
    const next = releasePanel(hold, nowMs);
    expect(hold.held ? next.releasedAtMs : next).toBe(hold.held ? nowMs : hold);
    return next;
  }
  if (op === 2) return releasePanel(hold, rng.pick([Number.NaN, Number.POSITIVE_INFINITY, nowMs]));
  return hold;
}

function runHoldTrace(rng: SplitMix32): void {
  let hold: PanelHold = NO_PANEL_HOLD;
  let nowMs = rng.int(0, 10_000);
  const expiry = nowMs + rng.int(1_000, 30_000);
  for (let step = 0; step < 16; step += 1) {
    nowMs += rng.int(0, 4_000);
    hold = applyHoldStep(rng, hold, nowMs, expiry);
    assertHoldDelayInvariants(expiry, nowMs, hold);
  }
  const released = releasePanel(hold, nowMs);
  const farFuture = Math.max(expiry, (released.releasedAtMs ?? 0) + PANEL_HOLD_GRACE_MS) + 1;
  expect(panelTimerDelay(expiry, farFuture, released)).toBe(0);
}

function assertHoldDelayInvariants(expiry: number, nowMs: number, hold: PanelHold): void {
  const delay = panelTimerDelay(expiry, nowMs, hold);
  if (hold.held) {
    expect(delay).toBeNull();
    return;
  }
  expect(delay).not.toBeNull();
  expect(Number.isFinite(delay!)).toBe(true);
  expect(delay!).toBeGreaterThanOrEqual(0);
  expect(delay!).toBeGreaterThanOrEqual(Math.max(0, expiry - nowMs));
  if (hold.releasedAtMs !== null) {
    expect(delay!).toBeGreaterThanOrEqual(Math.max(0, hold.releasedAtMs + PANEL_HOLD_GRACE_MS - nowMs));
  }
  const badClockDelay = panelTimerDelay(expiry, Number.NaN, hold);
  expect(badClockDelay).toBeNull();
  const badExpiryDelay = panelTimerDelay(Number.NaN, nowMs, hold);
  expect(badExpiryDelay === null || Number.isFinite(badExpiryDelay)).toBe(true);
}

describe('minimal regression counterexamples pinned by formal verification', () => {
  test('niceScale & unitY never emit NaN/undefined on MAX_VALUE span, flat MAX_VALUE, or tiny scientific steps', () => {
    const wide = niceScale(-Number.MAX_VALUE, Number.MAX_VALUE, 4);
    expect(wide.ticks.length).toBeGreaterThanOrEqual(2);
    expect(Number.isFinite(wide.min) && Number.isFinite(wide.max) && Number.isFinite(wide.step)).toBe(true);
    expect(unitY(Number.MAX_VALUE, wide)).toBe(1);
    expect(unitY(Number.NaN, wide)).toBe(0);

    const flatMax = niceScale(Number.MAX_VALUE, Number.MAX_VALUE, 4);
    expect(Number.isFinite(flatMax.min) && Number.isFinite(flatMax.max)).toBe(true);
    expect(flatMax.max).toBeGreaterThan(flatMax.min);

    const tiny = niceScale(1e-8, 2e-8, 4);
    expect(tiny.max).toBeGreaterThan(tiny.min);
    expect(niceScale(0, 10, Number.NaN).ticks.length).toBeGreaterThanOrEqual(2);
  });

  test('forecastModel and stacked chartModel never leak NaN on MAX_VALUE extremes', () => {
    const fc = forecastModel({ unit: '°C', days: [{ label: 'Mon', sky: 'clear', high: Number.MAX_VALUE, low: -Number.MAX_VALUE }] });
    expect(fc.rows[0]!.from).toBe(0);
    expect(fc.rows[0]!.to).toBe(1);

    const cm = chartModel({
      mark: 'bar',
      stacked: true,
      series: [
        { label: 'a', values: [Number.MAX_VALUE] },
        { label: 'b', values: [Number.MAX_VALUE] },
      ],
    });
    expect(cm.bars.every((bar) => Number.isFinite(bar.y0) && Number.isFinite(bar.y1))).toBe(true);
  });

  test('templateSvgOk blocks slash/whitespace event handlers and spaced external hrefs', () => {
    expect(templateSvgOk('<svg/onload=alert(1)></svg>')).toBe(false);
    expect(templateSvgOk('<svg onload = "alert(1)"></svg>')).toBe(false);
    expect(templateSvgOk('<svg><a href = "https://evil.example/x">x</a></svg>')).toBe(false);
    expect(templateSvgOk('<svg><use xlink:href="#g1"/></svg>')).toBe(true);
  });

  test('wireNotices & blockText reject inherited Object.prototype keys', () => {
    expect(sttReasonPhrase('toString')).toBe('toString');
    expect(readEndedLine({ code: 'read_fetch_constructor', reason: 'constructor', atMs: 0 })).toBe('Read ended: constructor.');
    expect(dictationInsertLine({ refused: { reason: 'valueOf' } })).toBe('Not typed: valueOf.');
    expect(blockText(untrusted<PanelBlock>({ type: 'toString' }))).toBe('');
  });

  test('writeConfirm handles unknown event kinds, blank planWords, and null-prototype causes', () => {
    expect(nextWriteStep(WRITE_IDLE, untrusted<WriteEvent>({ kind: 'bogus' }))).toBe(WRITE_IDLE);
    expect(planWords('   ')).toBe(NOTHING_SENT_YET);
    expect(refusedReceipt(Object.create(null))).toEqual({ ok: false, words: 'Not done: unknown error' });
  });

  test('progress/list negative or non-finite counts and panelTimerDelay NaN never leak', () => {
    const pm = progressModel({ steps: [{ label: 'a', state: 'done' }], done: -3, total: -1 });
    expect(pm.done).toBe(1);
    expect(pm.total).toBe(1);
    expect(blockText({ type: 'list.v1', rows: [{ label: 'a' }, { label: 'b' }, { label: 'c' }, { label: 'd' }], more: -10 })).toBe('a, b, c and 1 more');
    expect(blockText({ type: 'progress.v1', steps: [{ label: 'a', state: 'done' }], done: Number.NaN, total: Number.POSITIVE_INFINITY })).toBe('1 of 1 done');
    expect(panelTimerDelay(5_000, Number.NaN, NO_PANEL_HOLD)).toBeNull();
    expect(panelTimerDelay(Number.NaN, 1_000, NO_PANEL_HOLD)).toBe(0);
    expect(clip('abc', 0)).toBe('');
  });
});

function callRaw(fn: (...args: never[]) => unknown, ...args: unknown[]): unknown {
  return Reflect.apply(fn, undefined, args);
}

function makeSparse<T>(rng: SplitMix32, factory: (index: number) => T): T[] {
  const len = rng.int(2, 6);
  const out: T[] = [];
  out.length = len;
  for (let i = 1; i < len; i += 1) {
    if (rng.bool()) out[i] = factory(i);
  }
  return out;
}

function makeInherited<T extends object>(proto: T, own?: Partial<T>): T {
  return own ? Object.assign(Object.create(proto), own) : Object.create(proto);
}

function randLoneString(rng: SplitMix32): string {
  const base = rng.pick(LONE_SURROGATE_STRINGS);
  return rng.bool() ? `p${rng.int(0, 99)}_${base}_s${rng.int(0, 99)}` : base;
}

describe('formal prototype-inherited, sparse-array & lone-surrogate invariants (nx-s1)', () => {
  test('prototype-inherited objects never leak inherited properties across ui-state boundaries', () => {
    const rng = new SplitMix32(0x50e1);
    for (let i = 0; i < CASES; i += 1) {
      const pcm = makeInherited({ inputPcm: true, outputPcm: true });
      expect(capabilitiesFromPcm(pcm)).toEqual({ speech: false, dictation: false, voice: false });

      const inheritedChromeIn = makeInherited(
        {
          session: rng.pick(VALID_PHASES),
          inputLevel: 0.9,
          outputLevel: 0.9,
          reducedMotion: 'always' as const,
          prefersReducedMotion: true,
          asleep: true,
          capabilities: { speech: true, dictation: true, voice: true },
          error: { code: 'proto_code', message: 'proto-error' },
          endedReason: 'cancelled' as const,
        },
        { session: 'idle' as const },
      );
      const chrome = deriveVoiceChrome(inheritedChromeIn);
      expect(chrome.inputLevel).toBe(0);
      expect(chrome.outputLevel).toBe(0);
      expect(chrome.reducedMotionActive).toBe(false);
      expect(chrome.error).toBeNull();
      expect(chrome.endedReason).toBeNull();
      expect(chrome.capabilities).toEqual({ speech: false, dictation: false, voice: false });

      const inheritedChrome = makeInherited(
        {
          ...chrome,
          presentation: 'speaking' as const,
          inputLevel: 0.8,
          error: { message: 'proto-leak' },
        },
        { session: 'idle' as const },
      );
      const rows = describeVoiceChrome(inheritedChrome);
      expect(rows.find((r) => r.id === 'error')?.value).toBe('none');
      expect(rows.find((r) => r.id === 'presentation')?.value).toBe('idle');

      const inheritedEvt = makeInherited({ type: 'tool_receipt', tool: 'home', ok: true, code: 'busy' });
      expect(reduceWireNotices(initialWireNotices, inheritedEvt, 100 + i)).toBe(initialWireNotices);

      const inheritedPlan = makeInherited({ id: `p${i}`, title: 'T', words: 'W', confirmLabel: 'Go' });
      expect(nextWriteStep(WRITE_IDLE, { kind: 'ask', plan: inheritedPlan })).toBe(WRITE_IDLE);
      expect(writeOpen(makeInherited({ kind: 'sending' as const }))).toBe(true);

      expect(callRaw(askMethod, makeInherited({ method: 'confirm', options: ['a'] }))).toBeNull();
      expect(callRaw(askItems, makeInherited({ method: 'select', options: ['a'] }))).toEqual([]);

      const initAnchor = initialLinkClockAnchor(100);
      const rec = reconcileLinkClockAnchor(
        initAnchor,
        makeInherited({ attempt: 5, delayMs: 5000, scheduledAtMs: 500 }),
        1000,
        200,
      );
      expect(rec).toEqual({ attempt: 0, delayMs: 0, scheduledAtMs: null, baseMs: null, monoMs: 200 });

      expect(frameAsCard('bar.v1', makeInherited({ title: 'P', series: [{ label: 'a', values: [1, 2] }] }))).toBeNull();
      expect(frameAsCard('table.v1', makeInherited({ columns: ['a'], rows: [['1']] }))).toBeNull();
      expect(pageSpecOf(makeInherited({ name: 'p', title: 'T', summary: 'S', url: 'https://example.org/' }))).toBeNull();
    }
  });

  test('sparse arrays never read Array.prototype holes across wireNotices, dialogs, and panels', () => {
    const rng = new SplitMix32(0x50e2);
    Object.defineProperty(Array.prototype, 0, { value: 'proto-hole-sentinel', configurable: true, writable: true });
    try {
      for (let i = 0; i < CASES; i += 1) {
        const sparseReads = makeSparse(rng, (idx) => `req-${i}-${idx}`);
        const sparseState: WireNotices = { ...initialWireNotices, ownReads: sparseReads };
        expect(
          readEndedIsOwn(sparseState, {
            code: 'read_fetch_cancelled',
            reason: 'cancelled',
            atMs: 1,
            requestId: 'proto-hole-sentinel',
          }),
        ).toBe(sparseReads.filter((_, idx) => Object.hasOwn(sparseReads, idx)).length === 0);
        const nextReads = readRequested(sparseState, `own-${i}`);
        expect(nextReads.ownReads?.includes('proto-hole-sentinel')).toBe(false);

        const sparseOpts = makeSparse(rng, (idx) => `opt-${i}-${idx}`);
        const dlg = { method: 'select', options: sparseOpts };
        const items = askItems(dlg);
        expect(items.some((item) => item.value === 'proto-hole-sentinel')).toBe(false);
        expect(askButtons(dlg).some((btn) => btn.text === 'proto-hole-sentinel')).toBe(false);
        expect(askAnswerText(dlg, { kind: 'select', option: 'proto-hole-sentinel' })).toBeNull();

        const sparseX = makeSparse(rng, (idx) => `x${idx}`);
        const cm = chartModel({
          mark: rng.pick(MARKS),
          series: [{ label: 's', values: [1, 2, 3, 4, 5, 6].slice(0, sparseX.length) }],
          x: sparseX,
        });
        expect(cm.xTicks.some((t) => t.label === 'proto-hole-sentinel')).toBe(false);

        const sparseBlocks = makeSparse(rng, (idx) => ({ type: 'text.v1' as const, text: `b-${idx}` }));
        expect(isCardSpec({ title: 'T', summary: 'S', blocks: sparseBlocks })).toBe(false);
      }
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
  });

  test('lone UTF-16 surrogates are rejected or stripped without leaking across ui-state surfaces', () => {
    const rng = new SplitMix32(0x50e3);
    for (let i = 0; i < CASES; i += 1) {
      const dirty = randLoneString(rng);
      const stripped = stripControls(dirty);
      expect(hasLoneSurrogate(stripped)).toBe(false);
      expect(hasUnsafeControl(stripped)).toBe(false);
      const bounded = cleanBounded(dirty, rng.int(1, 32));
      expect(hasLoneSurrogate(bounded)).toBe(false);
      expect(hasUnsafeControl(bounded)).toBe(false);

      const chrome = deriveVoiceChrome({
        session: 'error',
        error: { code: dirty, message: dirty },
      });
      if (chrome.error) {
        expect(hasLoneSurrogate(chrome.error.message)).toBe(false);
        if (chrome.error.code) expect(hasLoneSurrogate(chrome.error.code)).toBe(false);
      }
      for (const row of describeVoiceChrome(chrome)) {
        expect(hasLoneSurrogate(row.value)).toBe(false);
      }

      const w = planWords(dirty);
      expect(hasLoneSurrogate(w)).toBe(false);
      const receipt = refusedReceipt(new Error(dirty));
      expect(hasLoneSurrogate(receipt.words)).toBe(false);

      const req = readRequested(initialWireNotices, dirty);
      for (const id of req.ownReads ?? []) expect(hasLoneSurrogate(id)).toBe(false);

      expect(pageSpecOf({ name: 'valid', title: dirty, summary: 'ok', url: 'https://example.org/' })).toBeNull();
      expect(templateSvgOk(`<svg><text>${dirty}</text></svg>`)).toBe(false);
      const uri = svgDataUri(`<svg><text>${dirty}</text></svg>`);
      expect(uri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
      expect(hasLoneSurrogate(uri)).toBe(false);

      const answer = askAnswerText({ method: 'input', options: [] }, { kind: 'input', value: dirty }, { maxChars: 16 });
      if (answer !== null) expect(hasLoneSurrogate(answer)).toBe(false);
    }
    const pairBoundary = readRequested(initialWireNotices, `${'a'.repeat(127)}😀`);
    expect(pairBoundary.ownReads?.[0]?.length).toBe(127);
    expect(hasLoneSurrogate(pairBoundary.ownReads?.[0] ?? '')).toBe(false);
  });

  test('linkClock stays non-decreasing across randomized wall and monotonic jumps including post-sleep backward mono steps', () => {
    const rng = new SplitMix32(0x50e4);
    const t0 = 1_700_000_000_000;
    const attempt = { attempt: 1, delayMs: 8_000, scheduledAtMs: t0 };
    let anchor = reconcileLinkClockAnchor(initialLinkClockAnchor(10_000), attempt, t0, 10_000);
    let wall = t0;
    let mono = 10_000;
    let prevEffective = effectiveLinkClockMs(anchor.baseMs, anchor.monoMs, wall, mono);

    for (let i = 0; i < CASES; i += 1) {
      const mode = rng.int(0, 4);
      if (mode === 0) wall += rng.int(10_000, 180_000);
      else if (mode === 1) wall -= rng.int(1, 300_000);
      else if (mode === 2) mono += rng.int(1, 5_000);
      else if (mode === 3) mono = Math.max(0, mono - rng.int(1, 20_000));
      else {
        wall += rng.int(-5_000, 10_000);
        mono = Math.max(0, mono + rng.int(-5_000, 5_000));
      }
      anchor = reconcileLinkClockAnchor(anchor, attempt, wall, mono);
      const nextEffective = effectiveLinkClockMs(anchor.baseMs, anchor.monoMs, wall, mono);
      expect(Number.isFinite(nextEffective)).toBe(true);
      expect(nextEffective).toBeGreaterThanOrEqual(prevEffective);
      prevEffective = nextEffective;
    }

    const nextSched = t0 + 123;
    const nextMono = 99_999;
    const reanchored = reconcileLinkClockAnchor(
      anchor,
      { attempt: 2, delayMs: 4_000, scheduledAtMs: nextSched },
      nextSched,
      nextMono,
    );
    expect(reanchored).toEqual({
      attempt: 2,
      delayMs: 4_000,
      scheduledAtMs: nextSched,
      baseMs: nextSched,
      monoMs: nextMono,
    });
  });
});