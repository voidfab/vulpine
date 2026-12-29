import { describe, expect, test } from 'bun:test';
import { hasUnsafeControl } from '@voidfab/vulpine-voice-ui-state';

import { clamp } from '../../vulpine-motion/src/clamp';
import { prefersReducedMotion } from '../../vulpine-motion/src/reducedMotion';
import {
  DecisionModelError,
  SESSION_ATTENTION_PRIORITY,
  WINDOW_LIFECYCLE_DEFAULTS,
  agentRuntimeStatus,
  boundEvents,
  captionText,
  cellClassNames,
  clientTransportStatus,
  confirmationActionId,
  confirmationCase,
  connectControl,
  connectionStatus,
  connectionWaiting,
  connectionsFromCensus,
  connectionsSummary,
  contextBudgetBars,
  createBusyHold,
  createConfirmation,
  dampedSpring,
  describeWindowLifecycle,
  deviceErrorFromMedia,
  deviceLifecycle,
  devicesByKind,
  earcon,
  frameBudget,
  fromSystemOneRequest,
  fromSystemOneResponse,
  mergeSessionAttention,
  micUnavailableText,
  parseDecisionAnswer,
  phaseLed,
  readinessPill,
  rowClassNames,
  sortDevicesByLabel,
  stepParts,
  toSystemOneRequest,
  trackConsent,
  validateTableHints,
  visualizerSession,
  voiceCatalog,
  type DecisionSchema,
  type TablePresentationHints,
} from '../src/index';

const TRIALS = 300;
const EDGE_NUMS: readonly number[] = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -0,
  0,
  1e-9,
  -1e-9,
  1e12,
  -1e12,
  Number.MAX_VALUE,
];
const PROTO_KEYS: readonly string[] = [
  'toString',
  'constructor',
  'valueOf',
  'hasOwnProperty',
  '__proto__',
  'prototype',
];
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const C1_CSI = String.fromCharCode(0x9b);
const CONTROL_FRAGMENTS: readonly string[] = [
  `${ESC}[31m`,
  `${ESC}[2J`,
  `${ESC}]0;spoof${BEL}`,
  `${ESC}]8;;https://example.invalid${ESC}\\`,
  `${C1_CSI}38;5;196m`,
  String.fromCharCode(0x00, 0x07, 0x7f, 0x85),
  '\u202e',
  '\u2066',
  '\u200f',
  '\u061c',
];

type Rng = {
  u32(): number;
  float(): number;
  range(lo: number, hi: number): number;
  bool(): boolean;
  pick<T>(items: readonly T[]): T;
};

function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  const u32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const float = (): number => u32() / 0x100000000;
  const range = (lo: number, hi: number): number => lo + (hi - lo) * float();
  const bool = (): boolean => (u32() & 1) === 1;
  const pick = <T,>(items: readonly T[]): T => items[u32() % items.length]!;
  return { u32, float, range, bool, pick };
}

function edgeOrNum(rng: Rng, lo: number, hi: number): number {
  return rng.float() < 0.45 ? rng.pick(EDGE_NUMS) : rng.range(lo, hi);
}

function makeDirtyText(rng: Rng, base: string): string {
  return `${rng.pick(CONTROL_FRAGMENTS)}${base}${rng.pick(CONTROL_FRAGMENTS)}`;
}

function untypedCall<TRes>(fn: (...args: never[]) => TRes, ...args: readonly unknown[]): TRes {
  return Reflect.apply(fn, undefined, args);
}

function expectDecisionError(fn: () => unknown, code: DecisionModelError['code']): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(DecisionModelError);
  if (caught instanceof DecisionModelError) {
    expect(caught.code).toBe(code);
  }
}

describe('adversarial invariants: vulpine-motion clamp & reducedMotion', () => {
  test('clamp stays finite, non-negative-zero, and within normalized bounds across 300 mulberry32 trials', () => {
    const rng = mulberry32(0x4656_6601);
    for (let i = 0; i < TRIALS; i += 1) {
      const value = edgeOrNum(rng, -1e6, 1e6);
      const min = edgeOrNum(rng, -1e4, 1e4);
      const max = edgeOrNum(rng, -1e4, 1e4);
      const fallback = edgeOrNum(rng, -1e4, 1e4);
      const out = clamp(value, min, max, fallback);
      expect(Number.isFinite(out)).toBe(true);
      expect(Object.is(out, -0)).toBe(false);
      if (Number.isFinite(min) && Number.isFinite(max)) {
        const lo = Math.min(min, max);
        const hi = Math.max(min, max);
        expect(out).toBeGreaterThanOrEqual(lo);
        expect(out).toBeLessThanOrEqual(hi);
      }
    }
    expect(clamp(5, 10, 2)).toBe(5);
    expect(clamp(Number.NaN, 0, 10, 999)).toBe(10);
    expect(clamp(Number.NaN, 0, 10, Number.NaN)).toBe(0);
    expect(Object.is(clamp(-0, -1, 1), 0)).toBe(true);
  });

  test('prefersReducedMotion degrades safely when matchMedia throws, returns null, or returns non-boolean matches', () => {
    const prevWindow = Reflect.get(globalThis, 'window');
    try {
      Reflect.set(globalThis, 'window', {
        matchMedia() {
          throw new Error('restricted');
        },
      });
      expect(prefersReducedMotion()).toBe(false);

      Reflect.set(globalThis, 'window', { matchMedia: () => null });
      expect(prefersReducedMotion()).toBe(false);

      Reflect.set(globalThis, 'window', { matchMedia: () => ({ matches: 'yes' }) });
      expect(prefersReducedMotion()).toBe(false);

      Reflect.set(globalThis, 'window', { matchMedia: () => ({ matches: true }) });
      expect(prefersReducedMotion()).toBe(true);
    } finally {
      if (prevWindow === undefined) {
        Reflect.deleteProperty(globalThis, 'window');
      } else {
        Reflect.set(globalThis, 'window', prevWindow);
      }
    }
  });
});

describe('adversarial invariants: control/ANSI/BiDi sanitization across UI text seams', () => {
  test('captionText, voiceCatalog, connections, confirmation & window strip ANSI/OSC/C0/C1/BiDi (300 trials)', () => {
    const rng = mulberry32(0x4656_6602);
    for (let i = 0; i < TRIALS; i += 1) {
      const dirty = makeDirtyText(rng, `ok_${i}`);
      expect(captionText('final', dirty)).toBe(`ok_${i}`);
      expect(captionText('final', `${rng.pick(CONTROL_FRAGMENTS)}${ESC}]0;unterminated`)).toBeNull();

      const cat = voiceCatalog({
        status: 'error',
        error: makeDirtyText(rng, ''),
        options: [{ id: dirty, label: dirty, group: dirty, percent: -0 }],
      });
      expect(cat.error).toBe('error');
      const opt = cat.groups[0]?.options[0];
      expect(opt?.label).toBe(`ok_${i}`);
      expect(Object.is(opt?.percent, -0)).toBe(false);

      const st = connectionStatus(dirty);
      expect(hasUnsafeControl(st)).toBe(false);
      expect(st).toBe(`ok_${i}`);

      const rows = connectionsFromCensus({
        rows: [{ id: 'c1', label: dirty, state: dirty, why: dirty, next_step: dirty }],
        connections: [
          {
            id: 'c1',
            unlocks: dirty,
            tools: [dirty],
            action: dirty,
            guide: dirty,
            steps: [dirty],
            facts: [{ label: dirty, says: dirty }],
          },
        ],
      });
      expect(rows).toHaveLength(1);
      expect(hasUnsafeControl(rows[0]!.label)).toBe(false);
      expect(hasUnsafeControl(rows[0]!.guide)).toBe(false);
      expect(hasUnsafeControl(rows[0]!.facts?.[0]?.says ?? '')).toBe(false);

      const handle = createConfirmation(dirty, {
        registrationAgentId: dirty,
        runtimeAgentId: dirty,
        previousError: dirty,
      });
      expect(hasUnsafeControl(handle.id)).toBe(false);
      expect(hasUnsafeControl(handle.previousError ?? '')).toBe(false);

      const winRows = describeWindowLifecycle({ app_id: dirty, window_bounds: dirty });
      for (const row of winRows) {
        expect(typeof row.value).toBe('string');
        expect(hasUnsafeControl(row.value)).toBe(false);
      }
    }
  });
});

describe('adversarial invariants: math, bounds & closed state-machine fail-closed guards', () => {
  test('dampedSpring overdamped slow-decay, visualizerSession NaN retirement & boundEvents cap safety (300 trials)', () => {
    const rng = mulberry32(0x4656_6603);
    const overdamped = dampedSpring({ value: 0, velocity: 0 }, 10, 0.04, {
      response: (2 * Math.PI) / 20,
      dampingRatio: 1000,
    });
    expect(overdamped.value).toBeLessThan(0.5);
    expect(overdamped.value).toBeGreaterThan(0);

    for (let i = 0; i < TRIALS; i += 1) {
      const s = untypedCall(
        dampedSpring,
        null,
        edgeOrNum(rng, -50, 50),
        edgeOrNum(rng, -2, 100),
        null,
      );
      expect(Number.isFinite(s.value) && Number.isFinite(s.velocity)).toBe(true);

      const fb = untypedCall(frameBudget, null);
      expect(fb.targetFps).toBe(60);

      expect(visualizerSession({ frames: Number.NaN, elapsedMs: 0 })).toEqual({
        retire: true,
        reason: 'frames',
      });
      expect(visualizerSession({ frames: 0, elapsedMs: Number.NaN })).toEqual({
        retire: true,
        reason: 'elapsed',
      });

      const badCap = rng.bool() ? 'bad' : null;
      expect(untypedCall(boundEvents, [1, 2, 3], badCap)).toEqual([]);
    }

    const busy = createBusyHold();
    for (let i = 0; i < 400; i += 1) {
      busy.hold(`session-${i}`);
    }
    expect(busy.size()).toBeLessThanOrEqual(256);
    busy.hold('   ');
    untypedCall(busy.hold, undefined);
    expect(busy.size()).toBeLessThanOrEqual(256);
  });

  test('closed-enum and null/prototype isolation across LED, connect, readiness, earcon, lifecycle, consent & status (300 trials)', () => {
    const rng = mulberry32(0x4656_6604);
    for (let i = 0; i < TRIALS; i += 1) {
      const proto = rng.pick(PROTO_KEYS);
      expect(untypedCall(phaseLed, proto, rng.bool())).toEqual({ mode: 'off', animated: false });
      expect(untypedCall(connectControl, proto)).toEqual({
        state: 'error',
        disabled: true,
        loading: true,
        action: 'connect',
      });
      expect(untypedCall(readinessPill, 'tts', proto)).toEqual({ id: 'tts', level: 'down' });
      expect(untypedCall(earcon, proto, { reducedMotion: 'force-off', heroEnabled: true }).allowed).toBe(false);

      const lc = untypedCall(deviceLifecycle, {
        permission: proto,
        devices: [{ deviceId: 'm1', label: 'Mic', kind: 'audioinput', groupId: 'g1' }],
        active: true,
      });
      expect(lc.phase).toBe('uninitialized');
      expect(lc.interactive).toBe(false);

      expect(untypedCall(confirmationCase, { offered: true, settled: 'expired' }).status).toBe('none');
      expect(trackConsent({ consent: true, stopped: true }).enabled).toBe(false);
      expect(untypedCall(clientTransportStatus, 'false', 'idle')).toBe('disconnected');
      expect(untypedCall(agentRuntimeStatus, 'false', 'idle')).toBe('disconnected');

      const inherited: object = Object.create({ tts: 0.9, conv: 0.8, thoughts: 0.7 });
      expect(untypedCall(contextBudgetBars, inherited).every((b) => b.fill === 0)).toBe(true);

      const badCat = untypedCall(voiceCatalog, { status: proto });
      expect(badCat.status).toBe('error');
      expect(badCat.disabled).toBe(true);
    }
    expect(Object.isFrozen(SESSION_ATTENTION_PRIORITY)).toBe(true);
    expect(Object.isFrozen(WINDOW_LIFECYCLE_DEFAULTS)).toBe(true);
  });
});

describe('adversarial invariants: confirmation, decisionModel, tableHints, devices & window', () => {
  test('confirmation deep nesting, attempt cap, null options & invalid decide fail-closed (300 trials)', () => {
    const rng = mulberry32(0x4656_6605);
    type Nested = { child?: Nested };
    const deep: Nested = {};
    let cur = deep;
    for (let d = 0; d < 120; d += 1) {
      const next: Nested = {};
      cur.child = next;
      cur = next;
    }
    expect(confirmationActionId({ name: 'deep', props: deep })).toMatch(/^vui:[0-9a-f]{16}$/);

    for (let i = 0; i < TRIALS; i += 1) {
      const h = untypedCall(createConfirmation, `id-${i}`, null);
      expect(h.attempt).toBe(1);
      const chosen = untypedCall(h.decide, rng.pick(PROTO_KEYS));
      expect(chosen).toBe('cancel');
      expect(h.settled).toBe('cancel');

      const huge = createConfirmation(`huge-${i}`, { attempt: 1e30 });
      expect(Number.isSafeInteger(huge.attempt)).toBe(true);
    }
  });

  test('decisionModel rejects cyclic/over-deep state, float token usage, and normalizes -0 (300 trials)', () => {
    const rng = mulberry32(0x4656_6606);
    const schema: DecisionSchema = {
      ok: { kind: 'boolean' },
      lvl: { kind: 'score', legend: ['low', 'high'] },
    };
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expectDecisionError(() => toSystemOneRequest(schema, cyclic, 'local'), 'INVALID_REQUEST');

    type DeepNode = { next?: DeepNode };
    const deepState: DeepNode = {};
    let node = deepState;
    for (let d = 0; d < 80; d += 1) {
      const child: DeepNode = {};
      node.next = child;
      node = child;
    }
    expectDecisionError(() => toSystemOneRequest(schema, deepState, 'local'), 'INVALID_REQUEST');
    expectDecisionError(
      () => fromSystemOneRequest({ model: 'local', state: 's', questions: { q: { type: 'noul', instructions: cyclic } } }),
      'INVALID_REQUEST',
    );

    for (let i = 0; i < TRIALS; i += 1) {
      const floatTokens = rng.range(0.1, 9.9);
      if (!Number.isInteger(floatTokens)) {
        expectDecisionError(
          () =>
            fromSystemOneResponse(schema, {
              model: 'local',
              answers: {
                ok: { type: 'noul', noul: 0.5 },
                lvl: { type: 'score', score: 0, legend: { '0': 'low', '1': 'high' }, probabilities: { '0': 1 } },
              },
              usage: { input_tokens: floatTokens, output_tokens: 1 },
            }),
          'INVALID_RESPONSE',
        );
      }
      const parsedBool = parseDecisionAnswer({ kind: 'boolean' }, { type: 'noul', noul: -0 });
      expect(Object.is(parsedBool.value, -0)).toBe(false);
      const parsedScore = parseDecisionAnswer(
        { kind: 'score', legend: ['low', 'high'] },
        { type: 'score', score: -0, legend: { '0': 'low', '1': 'high' }, probabilities: { '0': -0, '1': 1 } },
      );
      expect(Object.is(parsedScore.score, -0)).toBe(false);
      expect(Object.is(parsedScore.probabilities['0'], -0)).toBe(false);
    }
  });

  test('tableHints rejects non-plain objects & sparse arrays; row/cellClassNames guard invalid indices (300 trials)', () => {
    const rng = mulberry32(0x4656_6607);
    expect(() => validateTableHints(new Date(), 2, 2)).toThrow();
    expect(() => validateTableHints({ hints: new Map() }, 2, 2)).toThrow();
    const sparse: Array<'positive' | null> = [];
    sparse[1] = 'positive';
    expect(() => validateTableHints({ rowTones: sparse }, 2, 2)).toThrow();

    const checked = validateTableHints({ keyColumn: -0, emphasizedRow: -0 }, 2, 2);
    expect(Object.is(checked.keyColumn, -0)).toBe(false);
    expect(Object.is(checked.emphasizedRow, -0)).toBe(false);

    for (let i = 0; i < TRIALS; i += 1) {
      const badIdx = rng.pick([-1, -100, Number.NaN, 0.5, Number.POSITIVE_INFINITY]);
      const hints: TablePresentationHints = {
        keyColumn: badIdx,
        emphasizedRow: badIdx,
        rowTones: ['positive'],
        columnFormats: ['number'],
      };
      expect(rowClassNames(badIdx, hints)).toBeUndefined();
      expect(untypedCall(cellClassNames, badIdx, null, hints)).toBeUndefined();
    }
  });

  test('deviceError, devices, picker, attention, connections & window survive hostile/null runtime inputs (300 trials)', () => {
    const rng = mulberry32(0x4656_6608);
    const throwingErr = {
      get name() {
        throw new Error('hostile getter');
      },
    };
    const nullProtoName = { name: Object.create(null) };
    expect(deviceErrorFromMedia(throwingErr)).toBeNull();
    expect(deviceErrorFromMedia(nullProtoName)).toBeNull();
    expect(untypedCall(micUnavailableText, Symbol('x'))).toBe('Microphone unavailable');

    for (let i = 0; i < TRIALS; i += 1) {
      expect(untypedCall(mergeSessionAttention, null)).toBe('idle');
      expect(untypedCall(devicesByKind, null).audioinput).toEqual([]);
      expect(untypedCall(sortDevicesByLabel, null)).toEqual([]);
      expect(untypedCall(connectionsFromCensus, null)).toEqual([]);
      expect(untypedCall(connectionWaiting, null)).toBe(false);
      expect(untypedCall(stepParts, null)).toEqual([]);
      expect(untypedCall(connectionsSummary, null)).toContain('No connector');

      const badTokens = {
        titlebar: undefined,
        app_id: rng.bool() ? undefined : 123,
        focus: 'yes',
      };
      const rows = untypedCall(describeWindowLifecycle, badTokens);
      expect(rows).toHaveLength(15);
      expect(rows.find((r) => r.id === 'titlebar')?.value).toBe('true');
      expect(rows.find((r) => r.id === 'focus')?.value).toBe('true');
      expect(rows.find((r) => r.id === 'app_id')?.value).toBe('');
    }
  });
});
