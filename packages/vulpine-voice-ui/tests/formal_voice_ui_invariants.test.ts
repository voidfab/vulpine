import { describe, expect, test } from 'bun:test';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  hasLoneSurrogate,
  hasUnsafeControl,
  type CardBlockModel,
  type CardSpec,
  type PanelBlock,
  type Sky,
  type WritePlan,
  type WriteReceipt,
} from '@voidfab/vulpine-voice-ui-state';

import {
  ANOTHER_WRITE,
  BoundedEventList,
  CONFIRMATION_CASE_STATUSES,
  CaptionStrip,
  ClientAgentStatus,
  ConfirmationCase,
  ConfirmationFrame,
  ConnectControl,
  ConnectionsNext,
  ConnectionsPage,
  ContextBudgetBars,
  DEVICE_LIFECYCLE_PHASES,
  DeviceInventoryRow,
  DeviceLifecycle,
  DevicePicker,
  DiagnosticEntryRows,
  DictationInsertNotice,
  InflightCancel,
  KindGlyph,
  MicUnavailableText,
  PanelCard,
  PanelPage,
  PanelSkeleton,
  PhaseLed,
  QUIT_MODES,
  ReadinessPills,
  ReadingPositionLine,
  SOUND_ROLES,
  SessionAttentionMark,
  SkyIcon,
  SoundCue,
  SttFaultBanner,
  TABLE_COLUMN_FORMATS,
  TABLE_ROW_TONES,
  TrackConsent,
  TtfaStamp,
  VISUALIZER_MAX_ELAPSED_MS,
  VISUALIZER_MAX_FRAMES,
  VoiceCatalog,
  VoiceProgressLine,
  WindowLifecycle,
  WireNoticeLine,
  WriteConfirm,
  boundEvents,
  captionText,
  cellClassNames,
  confirmationActionId,
  confirmationCase,
  confirmationRender,
  connectControl,
  connectionStatus,
  connectionTone,
  connectionWaiting,
  connectionsFromCensus,
  connectionsSummary,
  contextBudgetBars,
  createBusyHold,
  createConfirmation,
  createConfirmationGate,
  createWriteConfirmController,
  dampedSpring,
  describeWindowLifecycle,
  deviceErrorFromMedia,
  deviceLifecycle,
  devicesByKind,
  doorNoticeText,
  earcon,
  earconAllowed,
  frameBudget,
  fromSystemOneRequest,
  fromSystemOneResponse,
  inflightCancel,
  isDeviceSelectable,
  isPickerSelectionConfirmable,
  mergeSessionAttention,
  micUnavailableText,
  needsAttention,
  phaseLed,
  readingPositionText,
  rowClassNames,
  sortDevicesByLabel,
  stepParts,
  toSystemOneRequest,
  trackConsent,
  ttfaMs,
  validateTableHints,
  visualizerSession,
  voiceCatalog,
  voiceProgressText,
  wireNoticeText,
  drawBlock,
  type AgentRuntimeStatus,
  type ClientTransportStatus,
  type ConnectionRow,
  type ConnectionsView,
  type DecisionSchema,
  type DeviceErrorReason,
  type DeviceInventoryRowModel,
  type DeviceKind,
  type DevicePickerSelection,
  type ReadinessLevel,
  type SessionAttention,
  type SoundRole,
  type TablePresentationHints,
  type TransportConnectState,
  type VisualizerQuality,
  type WorkerId,
} from '../src/index';

const TRIALS = 300;
const EDGE_NUMBERS: readonly number[] = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -0,
  0,
  1e-9,
  -1e-9,
  1e9,
  -1e9,
  1e308,
  -1e308,
];
const PROTO_KEYS: readonly string[] = [
  'toString',
  'constructor',
  'valueOf',
  'hasOwnProperty',
  '__proto__',
  'isPrototypeOf',
];
const XSS_STRINGS: readonly string[] = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'http://insecure.example/x',
  '\u0000\u0007\u001b\r\n\t',
];
const CONTROL_PAYLOADS: readonly string[] = [
  '\u2060wj\u2060',
  'soft\u00adhyphen',
  '\u200bzw\u200c\u200d',
  '\ufeffbom',
  '\u202espoof\u2066\u2067\u2068\u2069\u202a\u202b\u202c\u202d\u061c\u200e\u200f',
  '\x1b[\x1b[31m31m',
  '\x1b]0;\x1b]2;nested\x07outer\x07',
  '\x1bP1\x1bPinner\x1b\\outer\x1b\\',
  '\x1bk\x1bkinner\x1b\\title\x1b\\',
  '\u009d52;c;ZXZpbA==\u009c',
  '\u009b2J',
  'line1\u2028line2\u2029',
  '\x00\x07\x7f',
];
const FORBIDDEN_STYLE_KEYS: readonly string[] = [
  'css',
  'CSS',
  'style',
  'Style',
  'styles',
  'stylesheet',
  'className',
  'class',
  'cssText',
  'inlineStyle',
];
const ATTENTION_STATES: readonly SessionAttention[] = [
  'idle',
  'working',
  'done',
  'error',
  'approveQuestion',
  'needsInput',
  'listening',
  'speaking',
];
const DEVICE_KINDS: readonly DeviceKind[] = ['audioinput', 'audiooutput', 'videoinput'];
const LED_MODES = ['off', 'on', 'blinking', 'watch'] as const;

type Prng = {
  nextU32(): number;
  nextFloat(): number;
  range(min: number, max: number): number;
  int(min: number, max: number): number;
  bool(): boolean;
  pick<T>(items: readonly T[]): T;
};

function makePrng(seed: number): Prng {
  let state = seed >>> 0;
  const nextU32 = (): number => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  const nextFloat = (): number => nextU32() / 0x100000000;
  const range = (min: number, max: number): number => min + (max - min) * nextFloat();
  const int = (min: number, max: number): number => Math.floor(range(min, max + 1));
  const bool = (): boolean => (nextU32() & 1) === 1;
  const pick = <T,>(items: readonly T[]): T => items[nextU32() % items.length]!;
  return { nextU32, nextFloat, range, int, bool, pick };
}

function edgeNum(rng: Prng, min: number, max: number): number {
  return rng.nextFloat() < 0.45 ? rng.pick(EDGE_NUMBERS) : rng.range(min, max);
}

function adversarialText(rng: Prng): string {
  const bucket = rng.int(0, 2);
  if (bucket === 0) return rng.pick(PROTO_KEYS);
  if (bucket === 1) return rng.pick(XSS_STRINGS);
  return rng.pick(CONTROL_PAYLOADS);
}

function assertMarkupSafe(html: string): void {
  expect(html).not.toContain('<script');
  expect(html).not.toContain('[native code]');
  expect(html).not.toMatch(/\bNaN%|Infinity%|-Infinity%/);
  expect(html).not.toMatch(/--fill:(?:NaN|Infinity|-Infinity)/);
  expect(html).not.toMatch(/data-ms="(?:NaN|Infinity|-Infinity)"/);
}

function makeDevice(rng: Prng, idx: number, allowProtoKind: boolean): DeviceInventoryRowModel {
  const kindRaw: string = allowProtoKind && rng.nextFloat() < 0.25 ? rng.pick(PROTO_KEYS) : rng.pick(DEVICE_KINDS);
  const kind = kindRaw as DeviceKind;
  return {
    deviceId: `dev-${idx}-${rng.int(0, 9)}`,
    label: rng.bool() ? adversarialText(rng) : `Mic ${rng.int(0, 20)}`,
    kind,
    groupId: `grp-${rng.int(0, 3)}`,
    enabled: rng.bool(),
    muted: rng.bool(),
    readyState: rng.bool() ? 'live' : 'ended',
    stale: rng.bool(),
  };
}

function buildDecisionSchema(rng: Prng): DecisionSchema {
  const schema: DecisionSchema = {};
  const count = rng.int(1, 4);
  for (let i = 0; i < count; i += 1) {
    const id = i === 0 && rng.bool() ? rng.pick(PROTO_KEYS) : `q_${i}_${rng.int(0, 99)}`;
    const kindPick = rng.int(0, 2);
    if (kindPick === 0) {
      Object.defineProperty(schema, id, {
        value: { kind: 'boolean', instructions: adversarialText(rng), criteria: { true: 'yes', false: 'no' } },
        enumerable: true,
        configurable: true,
      });
    } else if (kindPick === 1) {
      const options: Record<string, string | null> = {};
      Object.defineProperty(options, rng.bool() ? 'toString' : 'opt_a', { value: 'first', enumerable: true, configurable: true });
      Object.defineProperty(options, 'opt_b', { value: null, enumerable: true, configurable: true });
      Object.defineProperty(schema, id, { value: { kind: 'choice', options }, enumerable: true, configurable: true });
    } else {
      Object.defineProperty(schema, id, {
        value: { kind: 'score', legend: ['low', 'mid', 'high'] },
        enumerable: true,
        configurable: true,
      });
    }
  }
  return schema;
}

function buildAdversarialCard(rng: Prng, variant: number): { spec: CardSpec; multiline: boolean } {
  const mod = variant % 3;
  const blocks: PanelBlock[] = mod === 0
    ? [
      { type: 'text.v1', text: adversarialText(rng) },
      {
        type: 'stats.v1',
        tiles: [
          { label: adversarialText(rng), value: edgeNum(rng, -100, 100), unit: adversarialText(rng), of: edgeNum(rng, -10, 100), delta: edgeNum(rng, -50, 50), caption: adversarialText(rng) },
        ],
      },
      {
        type: 'chart.v1',
        mark: rng.bool() ? 'bar' : 'line',
        x: [adversarialText(rng), 'b', 'c'],
        unit: adversarialText(rng),
        series: [{ label: adversarialText(rng), values: [rng.range(0, 100), rng.range(0, 100), rng.range(0, 100)] }],
      },
      {
        type: 'table.v1',
        columns: [adversarialText(rng), 'count'],
        rows: [[adversarialText(rng), String(rng.int(0, 100))]],
      },
    ]
    : mod === 1
      ? [
        { type: 'list.v1', rows: [{ label: adversarialText(rng), detail: adversarialText(rng), unit: adversarialText(rng), value: edgeNum(rng, 0, 100) }] },
        { type: 'heatmap.v1', title: adversarialText(rng), unit: adversarialText(rng), x_labels: [adversarialText(rng), 'b'], y_labels: [adversarialText(rng)], cells: [[1, 2]] },
        { type: 'timeline.v1', items: [{ at: adversarialText(rng), label: adversarialText(rng), detail: adversarialText(rng), state: 'active' }] },
        { type: 'progress.v1', steps: [{ label: adversarialText(rng), detail: adversarialText(rng), state: 'done' }] },
      ]
      : [
        { type: 'status.v1', items: [{ label: adversarialText(rng), detail: adversarialText(rng), value: adversarialText(rng), state: 'warn' }] },
        { type: 'compare.v1', a_label: adversarialText(rng), b_label: adversarialText(rng), unit: adversarialText(rng), rows: [{ label: adversarialText(rng), a: 1, b: 2 }] },
        { type: 'breakdown.v1', unit: adversarialText(rng), parts: [{ label: adversarialText(rng), value: 10 }, { label: adversarialText(rng), value: 20 }] },
        { type: 'forecast.v1', unit: adversarialText(rng), days: [{ label: adversarialText(rng), sky: 'clear', high: 20, low: 10 }] },
      ];
  return {
    multiline: mod === 0,
    spec: {
      title: adversarialText(rng),
      subtitle: adversarialText(rng),
      summary: adversarialText(rng),
      flag: { text: adversarialText(rng), state: 'ok' },
      headline: { value: edgeNum(rng, -50, 50), unit: adversarialText(rng), delta: edgeNum(rng, -10, 10), caption: adversarialText(rng) },
      blocks,
      note: adversarialText(rng),
    },
  };
}

describe('vulpine-voice-ui formal invariants: motion, spring, frameBudget & session', () => {
  test('dampedSpring totality, reducedMotion snap, and convergence without divergence (300 trials)', () => {
    const rng = makePrng(0x5655_1401);
    for (let i = 0; i < TRIALS; i += 1) {
      let state = { value: edgeNum(rng, -100, 100), velocity: edgeNum(rng, -100, 100) };
      const target = edgeNum(rng, -100, 100);
      const reducedMotion = rng.bool();
      const response = edgeNum(rng, -5, 10);
      const dampingRatio = edgeNum(rng, -5, 20);
      for (let s = 0; s < 5; s += 1) {
        const dt = edgeNum(rng, -2, 1e9);
        state = dampedSpring(state, target, dt, { response, dampingRatio, reducedMotion });
        expect(Number.isFinite(state.value)).toBe(true);
        expect(Number.isFinite(state.velocity)).toBe(true);
        expect(Object.is(state.value, -0)).toBe(false);
        expect(Object.is(state.velocity, -0)).toBe(false);
        if (reducedMotion) {
          expect(state.value).toBe(Number.isFinite(target) ? (target === 0 ? 0 : target) : 0);
          expect(state.velocity).toBe(0);
        }
      }
      const startVal = rng.range(-50, 50);
      const goalVal = rng.range(-50, 50);
      const settled = dampedSpring({ value: startVal, velocity: rng.range(-20, 20) }, goalVal, 1e9, {
        response: rng.range(0.05, 2),
        dampingRatio: rng.range(0.2, 5),
      });
      expect(Math.abs(settled.value - goalVal)).toBeLessThan(1e-6);
      expect(Math.abs(settled.velocity)).toBeLessThan(1e-6);
    }
  });

  test('frameBudget and visualizerSession totality and prototype safety (300 trials)', () => {
    const rng = makePrng(0x5655_1402);
    const qualities = ['modern', 'compatible', 'safe', ...PROTO_KEYS] as const;
    for (let i = 0; i < TRIALS; i += 1) {
      const rawQ = rng.pick(qualities);
      const quality = rawQ as VisualizerQuality;
      const reducedMotion = rng.bool();
      const decision = frameBudget({
        quality,
        lastFrameMs: edgeNum(rng, -1000, 1e6),
        nowMs: edgeNum(rng, -1000, 1e6),
        reducedMotion,
        consecutiveSkips: edgeNum(rng, -10, 20),
      });
      expect(Number.isFinite(decision.targetFps)).toBe(true);
      expect(Number.isFinite(decision.stride)).toBe(true);
      if (reducedMotion) {
        expect(decision).toEqual({ run: false, skip: true, cssFallback: true, stride: 0, targetFps: 0 });
      } else {
        expect(decision.targetFps).toBeGreaterThan(0);
        if (decision.run) {
          expect(decision.skip).toBe(false);
          expect(decision.cssFallback).toBe(false);
        }
      }

      const session = visualizerSession({
        frames: edgeNum(rng, -10, VISUALIZER_MAX_FRAMES * 2),
        elapsedMs: edgeNum(rng, -10, VISUALIZER_MAX_ELAPSED_MS * 2),
        contextLost: rng.bool(),
      });
      expect(typeof session.retire).toBe('boolean');
      if (session.retire) expect(session.reason).not.toBeNull();
      else expect(session.reason).toBeNull();
    }
  });
});

describe('vulpine-voice-ui formal invariants: pure helpers & prototype-key isolation', () => {
  test('connections, attention, deviceError, picker, boundEvents & ttfaMs invariants (300 trials)', () => {
    const rng = makePrng(0x5655_1403);
    for (let i = 0; i < TRIALS; i += 1) {
      const stateWord = rng.bool() ? rng.pick(['ok', 'not_set_up', 'degraded', 'off']) : adversarialText(rng);
      const status = connectionStatus(stateWord);
      expect(typeof status).toBe('string');
      expect(status).not.toContain('[native code]');
      expect(['on', 'wait', 'off', 'quiet']).toContain(connectionTone(stateWord));
      expect(connectionWaiting({ state: stateWord })).toBe(stateWord === 'not_set_up' || stateWord === 'degraded');

      const step = `${adversarialText(rng)}\`cmd_${i}\`${adversarialText(rng)}`;
      const parts = stepParts(step);
      for (const part of parts) expect(part.text.length).toBeGreaterThan(0);
      expect(parts.map((p) => p.text).join('')).toBe(step.replace(/`/g, ''));

      const protoReason = rng.pick([...PROTO_KEYS, 'blocked', 'in_use', 'no_microphone', 'not_supported', 'unavailable']);
      const msg = micUnavailableText(protoReason as DeviceErrorReason);
      expect(typeof msg).toBe('string');
      expect(msg.length).toBeGreaterThan(0);
      expect(deviceErrorFromMedia(rng.bool() ? null : { name: protoReason })).not.toBeUndefined();

      const rawStates: SessionAttention[] = Array.from({ length: rng.int(0, 6) }, () => {
        const pick = rng.nextFloat() < 0.2 ? rng.pick(PROTO_KEYS) : rng.pick(ATTENTION_STATES);
        return pick as SessionAttention;
      });
      const merged = mergeSessionAttention(rawStates);
      expect(ATTENTION_STATES).toContain(merged);
      expect(needsAttention(merged)).toBe(merged === 'approveQuestion');

      const devs = Array.from({ length: rng.int(0, 6) }, (_, idx) => makeDevice(rng, idx, true));
      const grouped = devicesByKind(devs);
      const validCount = devs.filter((d) => DEVICE_KINDS.includes(d.kind)).length;
      expect(grouped.audioinput.length + grouped.audiooutput.length + grouped.videoinput.length).toBe(validCount);
      const sorted = sortDevicesByLabel(devs);
      expect(sorted).toHaveLength(devs.length);

      const items = Array.from({ length: rng.int(0, 30) }, (_, idx) => idx);
      const cap = edgeNum(rng, -5, 40);
      const bounded = boundEvents(items, cap);
      if (Number.isNaN(cap) || cap <= 0) expect(bounded).toHaveLength(0);
      else expect(bounded.length).toBeLessThanOrEqual(Math.min(items.length, Math.floor(cap)));

      const delta = ttfaMs(edgeNum(rng, -1e6, 1e6), edgeNum(rng, -1e6, 1e6));
      if (delta !== null) {
        expect(Number.isFinite(delta)).toBe(true);
        expect(delta).toBeGreaterThanOrEqual(0);
        expect(Object.is(delta, -0)).toBe(false);
      }
    }
  });

function checkBudgetAndCatalog(rng: Prng, i: number): void {
  const bars = contextBudgetBars({
    tts: edgeNum(rng, -5, 5),
    conv: edgeNum(rng, -5, 5),
    thoughts: edgeNum(rng, -5, 5),
  });
  expect(bars).toHaveLength(3);
  for (const bar of bars) {
    expect(Number.isFinite(bar.fill) && bar.fill >= 0 && bar.fill <= 1).toBe(true);
  }
  const cat = voiceCatalog({
    status: rng.pick(['ready', 'loading', 'error']),
    error: rng.bool() ? adversarialText(rng) : '',
    options: [{ id: `v-${i}`, label: adversarialText(rng), group: adversarialText(rng), percent: edgeNum(rng, -2, 2) }],
  });
  for (const g of cat.groups) {
    for (const opt of g.options) {
      const pct = opt.percent ?? 0;
      expect(Number.isFinite(pct) && pct >= 0 && pct <= 1).toBe(true);
    }
  }
}

function checkControlsAndLifecycle(rng: Prng, i: number): void {
  const led = phaseLed(rng.pick(LED_MODES), true);
  expect(led.animated).toBe(false);
  expect(led.mode === 'on' || led.mode === 'off').toBe(true);

  const role = rng.pick(SOUND_ROLES);
  expect(earcon(role, { reducedMotion: 'force-on', heroEnabled: true }).allowed).toBe(false);
  expect(earconAllowed('force-on', false)).toBe(false);
  if (role.startsWith('hero.')) {
    expect(earcon(role, { reducedMotion: 'force-off', heroEnabled: false }).allowed).toBe(false);
  }

  const lc = deviceLifecycle({
    permission: rng.pick(['notAsked', 'denied', 'granted']),
    probing: rng.bool(),
    devices: rng.bool() ? [makeDevice(rng, i, false)] : [],
    active: rng.bool(),
    hidden: rng.bool(),
  });
  expect(DEVICE_LIFECYCLE_PHASES).toContain(lc.phase);

  const cCase = confirmationCase({
    offered: rng.bool(),
    settled: rng.pick(['confirm', 'cancel', null]),
    humanOwned: rng.bool(),
    returned: rng.bool(),
    inflight: rng.bool(),
  });
  expect(CONFIRMATION_CASE_STATUSES).toContain(cCase.status);
  if (cCase.cancelInFlight) expect(cCase.status).toBe('confirmed');

  const consent = trackConsent({ consent: rng.bool(), consentPending: rng.bool(), stopped: rng.bool(), stopAcked: rng.bool() });
  if (consent.pending) expect(consent.enabled).toBe(false);

  const ctrl = connectControl(rng.pick(['disconnected', 'initialized', 'connecting', 'connected', 'ready', 'error']));
  expect(ctrl.disabled).toBe(ctrl.loading);
  expect(captionText('partial', adversarialText(rng))).toBeNull();

  const rawQuit = rng.bool() ? rng.pick(QUIT_MODES) : rng.pick(PROTO_KEYS);
  const rows = describeWindowLifecycle({ quitMode: rawQuit as (typeof QUIT_MODES)[number] });
  expect(rows).toHaveLength(15);
  expect(QUIT_MODES.some((mode) => mode === rows[0]!.value)).toBe(true);
}

  test('budget, catalog, phaseLed, earcon, lifecycle, case, consent, window & busyHold (300 trials)', () => {
    const rng = makePrng(0x5655_1404);
    for (let i = 0; i < TRIALS; i += 1) {
      checkBudgetAndCatalog(rng, i);
      checkControlsAndLifecycle(rng, i);
    }
    const hold = createBusyHold();
    hold.hold('');
    expect(hold.active()).toBe(false);
    hold.hold('toString');
    expect(hold.active()).toBe(true);
    hold.release('toString');
    expect(hold.active()).toBe(false);
  });
});

type TestPropValue = number | bigint | string | TestPropRecord;
type TestPropRecord = { [key: string]: TestPropValue };

function runConfirmationSteps(rng: Prng, id: string): void {
  const handle = createConfirmation(id, {
    streaming: rng.bool(),
    expired: rng.nextFloat() < 0.2,
    attempt: edgeNum(rng, -5, 10),
  });
  expect(Number.isInteger(handle.attempt) && handle.attempt >= 1).toBe(true);
  let firstDecision: string | null = handle.expired ? 'expired' : null;
  for (let step = 0; step < 5; step += 1) {
    const op = rng.int(0, 3);
    if (op === 0) handle.ready();
    else if (op === 1) handle.visualClose();
    else if (op === 2) {
      handle.expire();
      firstDecision ??= 'expired';
    } else {
      const choice = handle.decide(rng.bool() ? 'confirm' : 'cancel');
      firstDecision ??= choice;
      expect(choice).toBe(firstDecision);
    }
    const rendered = confirmationRender(handle);
    expect(rendered.respond !== undefined).toBe(rendered.status === 'executable');
  }
}

describe('vulpine-voice-ui formal invariants: confirmation, decisionModel & tableHints', () => {
  test('confirmationActionId key-order invariance, circular/BigInt safety, and state-machine immutability (300 trials)', () => {
    const rng = makePrng(0x5655_1405);
    for (let i = 0; i < TRIALS; i += 1) {
      const k1 = rng.pick(PROTO_KEYS);
      const k2 = `k_${i}`;
      const propsA: TestPropRecord = {};
      const propsB: TestPropRecord = {};
      Object.defineProperty(propsA, k1, { value: i, enumerable: true });
      Object.defineProperty(propsA, k2, { value: BigInt(i), enumerable: true });
      Object.defineProperty(propsB, k2, { value: BigInt(i), enumerable: true });
      Object.defineProperty(propsB, k1, { value: i, enumerable: true });
      const idA = confirmationActionId({ name: 'act', path: '/p', props: propsA });
      const idB = confirmationActionId({ name: 'act', path: '/p', props: propsB });
      expect(idA).toBe(idB);
      expect(idA).toMatch(/^vui:[0-9a-f]{16}$/);
      runConfirmationSteps(rng, idA);
    }
  });

  test('decisionModel System One request round-trip & invalid response rejection (300 trials)', () => {
    const rng = makePrng(0x5655_1406);
    for (let i = 0; i < TRIALS; i += 1) {
      const schema = buildDecisionSchema(rng);
      const state = rng.bool() ? adversarialText(rng) : { text: adversarialText(rng), turn: i };
      const req = toSystemOneRequest(schema, state, `model-${i}`);
      const back = fromSystemOneRequest(req);
      expect(back.model).toBe(`model-${i}`);
      expect(Object.keys(back.schema).sort()).toEqual(Object.keys(schema).sort());

      const badResp = {
        model: `model-${i}`,
        answers: Object.fromEntries(
          Object.keys(schema).map((key) => [
            key,
            { type: 'noul', noul: rng.pick([Number.NaN, -0.1, 1.1, Number.POSITIVE_INFINITY]) },
          ]),
        ),
      };
      expect(() => fromSystemOneResponse(schema, badResp)).toThrow();
    }
  });

  test('validateTableHints CSSV §11 security & row/cellClassNames prototype safety (300 trials)', () => {
    const rng = makePrng(0x5655_1407);
    for (let i = 0; i < TRIALS; i += 1) {
      const colCount = rng.int(1, 6);
      const rowCount = rng.int(1, 12);
      const forbidden = rng.pick(FORBIDDEN_STYLE_KEYS);
      const badBlock: TestPropRecord = {};
      Object.defineProperty(badBlock, forbidden, { value: 'color:red', enumerable: true });
      expect(() => validateTableHints(badBlock, colCount, rowCount)).toThrow();
      expect(() => validateTableHints({ hints: badBlock }, colCount, rowCount)).toThrow();

      const validHints: TablePresentationHints = {
        keyColumn: rng.int(0, colCount - 1),
        emphasizedRow: rng.int(0, rowCount - 1),
        rowTones: Array.from({ length: rowCount }, () => (rng.bool() ? rng.pick(TABLE_ROW_TONES) : null)),
        columnFormats: Array.from({ length: colCount }, () => (rng.bool() ? rng.pick(TABLE_COLUMN_FORMATS) : null)),
      };
      const checked = validateTableHints({ hints: validHints }, colCount, rowCount);
      expect(checked.keyColumn).toBe(validHints.keyColumn);

      const protoTone = rng.pick(PROTO_KEYS) as (typeof TABLE_ROW_TONES)[number];
      const protoFmt = rng.pick(PROTO_KEYS) as (typeof TABLE_COLUMN_FORMATS)[number];
      const rCls = rowClassNames(0, { rowTones: [protoTone] });
      const cCls = cellClassNames(0, '12.5%', { columnFormats: [protoFmt] });
      if (rCls) expect(rCls).not.toContain('[native code]');
      if (cCls) expect(cCls).not.toContain('[native code]');
    }
  });
});

describe('vulpine-voice-ui formal invariants: React SSR XSS, a11y & NaN safety', () => {
  test('PanelCard, PanelPage, PanelSkeleton, ConnectionsPage & chrome SSR invariants (300 trials)', () => {
    const rng = makePrng(0x5655_1408);
    for (let i = 0; i < TRIALS; i += 1) {
      const { spec: cardSpec, multiline } = buildAdversarialCard(rng, i);
      const cardHtml = renderToStaticMarkup(createElement(PanelCard, { spec: cardSpec }));
      assertMarkupSafe(cardHtml);
      expect(hasUnsafeControl(cardHtml, { multiline })).toBe(false);
      expect(cardHtml).toContain('aria-label=');

      const unsafePage = { name: 'p', title: adversarialText(rng), summary: 's', url: rng.pick(XSS_STRINGS) };
      expect(renderToStaticMarkup(createElement(PanelPage, { spec: unsafePage }))).toBe('');

      const skelHtml = renderToStaticMarkup(
        createElement(PanelSkeleton, { shape: rng.pick(['card', 'chart', 'page']), words: rng.bool() ? adversarialText(rng) : undefined }),
      );
      assertMarkupSafe(skelHtml);
      expect(hasUnsafeControl(skelHtml)).toBe(false);

      const protoKey = rng.pick(PROTO_KEYS);
      const skyHtml = renderToStaticMarkup(createElement(SkyIcon, { sky: protoKey as Sky }));
      assertMarkupSafe(skyHtml);
      expect(skyHtml).toContain('role="img"');

      const glyphHtml = renderToStaticMarkup(createElement(KindGlyph, { kind: protoKey }));
      assertMarkupSafe(glyphHtml);

      const budgetHtml = renderToStaticMarkup(
        createElement(ContextBudgetBars, {
          tts: edgeNum(rng, -5, 5),
          conv: edgeNum(rng, -5, 5),
          thoughts: edgeNum(rng, -5, 5),
        }),
      );
      assertMarkupSafe(budgetHtml);

      const ttfaHtml = renderToStaticMarkup(
        createElement(TtfaStamp, { vadStopMs: edgeNum(rng, -1e6, 1e6), firstAudioMs: edgeNum(rng, -1e6, 1e6) }),
      );
      assertMarkupSafe(ttfaHtml);

      const row: ConnectionRow = {
        id: `c-${i}`,
        label: adversarialText(rng),
        state: protoKey,
        unlocks: adversarialText(rng),
        tools: [adversarialText(rng)],
        action: 'Link',
        guide: 'README.md',
        steps: [`Run \`${adversarialText(rng)}\``],
      };
      const source = (rng.bool() ? protoKey : 'this_mac') as ConnectionsView['source'];
      const view: ConnectionsView = {
        source,
        rows: [row],
        left: 1,
        all_set: false,
        summary: connectionsSummary([row]),
      };
      const connHtml = renderToStaticMarkup(createElement(ConnectionsPage, { view }));
      assertMarkupSafe(connHtml);
      expect(hasUnsafeControl(connHtml)).toBe(false);

      const voiceHtml = renderToStaticMarkup(
        createElement(VoiceCatalog, {
          status: rng.pick(['ready', 'loading', 'error']),
          error: adversarialText(rng),
          options: [{ id: 'v', label: adversarialText(rng), group: 'g', percent: edgeNum(rng, -2, 2) }],
        }),
      );
      assertMarkupSafe(voiceHtml);
      expect(hasUnsafeControl(voiceHtml)).toBe(false);

      const bannerHtml = renderToStaticMarkup(
        createElement(SttFaultBanner, { reading: { sttBanner: adversarialText(rng), micReason: null } }),
      );
      assertMarkupSafe(bannerHtml);
      expect(hasUnsafeControl(bannerHtml)).toBe(false);
      expect(bannerHtml).toContain('role="alert"');

      const noticeHtml = renderToStaticMarkup(
        createElement(WireNoticeLine, { reading: { sttBanner: null, micReason: null, read: adversarialText(rng), door: null, position: null } }),
      );
      assertMarkupSafe(noticeHtml);
      expect(hasUnsafeControl(noticeHtml)).toBe(false);
      expect(noticeHtml).toContain('role="status"');
    }
    expect(connectionsFromCensus({ rows: [], connections: [] })).toEqual([]);
  });

  test('all non-panel chrome SSR components enforce hasUnsafeControl and finite numeric invariants (300 trials)', () => {
    const rng = makePrng(0x5655_1409);
    const noop = () => {};
    for (let i = 0; i < TRIALS; i += 1) {
      const dirty = adversarialText(rng);
      const dirty2 = adversarialText(rng);
      const dev: DeviceInventoryRowModel = {
        deviceId: dirty,
        label: dirty2,
        kind: (rng.bool() ? dirty : rng.pick(DEVICE_KINDS)) as DeviceKind,
        groupId: dirty,
        readyState: (rng.bool() ? dirty : 'live') as 'live' | 'ended',
        supportedConstraints: [dirty, dirty2],
        enabled: rng.bool(),
        muted: rng.bool(),
      };
      const connRow: ConnectionRow = {
        id: dirty,
        label: dirty2,
        state: dirty,
        why: dirty2,
        next_step: dirty,
        unlocks: dirty2,
        tools: [dirty],
        action: dirty2,
        guide: dirty,
        steps: [`Run \`${dirty}\` ${dirty2}`],
        facts: [{ label: dirty, says: dirty2 }],
      };
      const connView: ConnectionsView = {
        source: 'this_mac',
        rows: [connRow],
        left: edgeNum(rng, -5, 1e12),
        all_set: false,
        summary: dirty2,
      };
      const outputs = [
        renderToStaticMarkup(createElement(BoundedEventList, { events: [{ id: dirty, text: dirty2 }], cap: edgeNum(rng, -5, 20) })),
        renderToStaticMarkup(createElement(CaptionStrip, { kind: 'final', speaker: dirty, text: `${dirty2} ok` })),
        renderToStaticMarkup(
          createElement(ClientAgentStatus, {
            client: dirty as ClientTransportStatus,
            agent: dirty2 as AgentRuntimeStatus,
          }),
        ),
        renderToStaticMarkup(
          createElement(ConfirmationFrame, {
            id: `${dirty}id`,
            planId: `${dirty}p`,
            activePlanId: `${dirty}p`,
            attempt: edgeNum(rng, -5, 20),
            previousError: dirty2,
            title: dirty,
            confirmLabel: dirty2,
            cancelLabel: dirty,
            role: (rng.bool() ? 'alertdialog' : dirty) as 'dialog' | 'alertdialog',
            onDecision: noop,
          }),
        ),
        renderToStaticMarkup(
          createElement(ConnectControl, {
            state: dirty as TransportConnectState,
            onConnect: noop,
            onDisconnect: noop,
          }),
        ),
        renderToStaticMarkup(createElement(ConnectionsPage, { view: connView, initialOpen: [dirty], error: dirty })),
        renderToStaticMarkup(createElement(ConnectionsNext, { view: connView, onOpen: noop })),
        renderToStaticMarkup(createElement(DeviceInventoryRow, { device: dev })),
        renderToStaticMarkup(createElement(DeviceLifecycle, { permission: 'granted', devices: [dev], selectedDeviceId: dev.deviceId })),
        renderToStaticMarkup(createElement(DevicePicker, { devices: [{ ...dev, kind: 'audioinput' }], onConfirm: noop, onCancel: noop })),
        renderToStaticMarkup(
          createElement(DiagnosticEntryRows, {
            entries: [{ id: dirty, at: edgeNum(rng, -1e6, 1e6), source: dirty, event: dirty2, data: { msg: dirty } }],
            formatTime: () => dirty,
          }),
        ),
        renderToStaticMarkup(
          createElement(MicUnavailableText, {
            reason: dirty as DeviceErrorReason,
          }),
        ),
        renderToStaticMarkup(
          createElement(ReadinessPills, {
            pills: [{ id: dirty as WorkerId, level: dirty2 as ReadinessLevel }],
          }),
        ),
        renderToStaticMarkup(
          createElement(SessionAttentionMark, {
            state: dirty as SessionAttention,
          }),
        ),
        renderToStaticMarkup(
          createElement(SoundCue, {
            role: dirty as SoundRole,
          }),
        ),
        renderToStaticMarkup(createElement(WindowLifecycle, { kind: dirty, app_id: dirty2 })),
        renderToStaticMarkup(
          createElement(WireNoticeLine, {
            reading: {
              sttBanner: null,
              micReason: null,
              read: null,
              door: { tool: dirty, outcome: dirty2 as 'busy', word: dirty },
              position: null,
            },
          }),
        ),
        renderToStaticMarkup(
          createElement(VoiceProgressLine, {
            notice: { kind: 'tool_progress', subject: dirty, detail: dirty2, percent: edgeNum(rng, -20, 200), elapsedMs: edgeNum(rng, -100, 1e12) },
          }),
        ),
        renderToStaticMarkup(
          createElement(ReadingPositionLine, {
            reading: { read: null, position: { line: `${dirty}pos`, wordsRemaining: edgeNum(rng, -10, 1e12), state: dirty2 } },
          }),
        ),
        renderToStaticMarkup(
          createElement(DictationInsertNotice, {
            outcome: { refused: { reason: dirty, expected: dirty2, actual: dirty } },
          }),
        ),
        renderToStaticMarkup(
          createElement(WriteConfirm, {
            control: {
              step: { kind: 'asking', plan: { id: `${dirty}p1`, title: dirty, words: dirty2, confirmLabel: dirty } },
              open: true,
              ask: noop,
              keep: noop,
              confirm: noop,
            },
          }),
        ),
      ];
      for (const html of outputs) {
        assertMarkupSafe(html);
        expect(hasUnsafeControl(html)).toBe(false);
        expect(html).not.toMatch(/data-cap="(?:NaN|Infinity|-Infinity)"/);
        expect(html).not.toMatch(/\((?:NaN|Infinity|-Infinity)\)/);
      }
    }
  });
});

describe('vulpine-voice-ui minimal regression pins', () => {
  test('dampedSpring settles without runaway divergence on dt=1e9 and sanitizes NaN target', () => {
    const res = dampedSpring({ value: 0, velocity: 0 }, 1, 1e9, { response: 0.314, dampingRatio: 1 });
    expect(res).toEqual({ value: 1, velocity: 0 });
    const nanTarget = dampedSpring({ value: Number.NaN, velocity: Number.POSITIVE_INFINITY }, Number.NaN, 1 / 60, {
      reducedMotion: true,
    });
    expect(nanTarget).toEqual({ value: 0, velocity: 0 });
  });

  test('prototype keys never leak functions in status, budget, devices, icons, drawBlock, or tableHints', () => {
    expect(connectionStatus('toString')).toBe('toString');
    const fb = frameBudget({ quality: 'toString' as VisualizerQuality, lastFrameMs: 0, nowMs: 10 });
    expect(fb.targetFps).toBe(60);
    expect(micUnavailableText('toString' as DeviceErrorReason)).toBe('Microphone unavailable');
    expect(devicesByKind([{ deviceId: '1', label: 'x', kind: 'toString' as DeviceKind, groupId: 'g' }]).audioinput).toEqual([]);
    const fakeBlock: CardBlockModel = { index: 0, kind: 'toString', known: true, block: { type: 'text.v1', text: 'safe text' }, text: 'safe text' };
    const blockHtml = renderToStaticMarkup(drawBlock(fakeBlock));
    expect(blockHtml).toContain('safe text');
    expect(blockHtml).not.toContain('[object');
    expect(cellClassNames(0, 'text', { columnFormats: ['toString' as (typeof TABLE_COLUMN_FORMATS)[number]] })).toBeUndefined();
  });

  test('boundEvents handles NaN/fractional caps, ttfaMs guards overflow, and circular/BigInt payloads never crash', () => {
    expect(boundEvents([1, 2, 3], Number.NaN)).toEqual([]);
    expect(boundEvents([1, 2, 3], 2.7)).toEqual([2, 3]);
    expect(ttfaMs(-1e308, 1e308)).toBeNull();
    expect(Object.is(ttfaMs(0, -0), 0)).toBe(true);

    const cyclic: TestPropRecord = { big: 42n };
    cyclic.self = cyclic;
    expect(confirmationActionId({ name: 'test', props: cyclic })).toMatch(/^vui:[0-9a-f]{16}$/);
    const diagHtml = renderToStaticMarkup(
      createElement(DiagnosticEntryRows, {
        entries: [{ id: 'e1', at: 0, source: 'gw', event: 'mic_ready', data: cyclic }],
        formatTime: () => '00:00',
      }),
    );
    expect(diagHtml).toContain('[unserializable:');
  });
});

const LONE_SURROGATE_STRINGS: readonly string[] = [
  '\uD800',
  '\uDC00',
  'a\uD800b',
  'a\uDC00b',
  'a\uDC00\uD800b',
  '\x1b\uD800[31mRed',
  'x\uD800\uD83D\uDE00y',
];
const CLOSED_MIC_REASONS: ReadonlySet<string> = new Set([
  'blocked',
  'in_use',
  'no_microphone',
  'not_supported',
  'unavailable',
]);
const CLOSED_CLIENT_STATUSES: ReadonlySet<string> = new Set([
  'disconnected',
  'initialized',
  'connecting',
  'connected',
  'ready',
  'error',
]);
const CLOSED_AGENT_STATUSES: ReadonlySet<string> = new Set([
  'disconnected',
  'connecting',
  'connected',
  'ready',
]);
const CLOSED_DOOR_OUTCOMES: ReadonlySet<string> = new Set([
  'done',
  'busy',
  'timeout',
  'quiet',
  'failed',
]);
const CLOSED_READING_STATES: ReadonlySet<string> = new Set(['reading', 'paused', 'finished']);
const CLOSED_DEVICE_KINDS: ReadonlySet<string> = new Set(['', 'audioinput', 'audiooutput', 'videoinput']);
const CLOSED_DEVICE_READY_STATES: ReadonlySet<string> = new Set(['', 'live', 'ended']);
const CLOSED_SOUND_ROLES: ReadonlySet<string> = new Set(['', ...SOUND_ROLES]);

function callRaw(fn: (...args: never[]) => unknown, ...args: unknown[]): unknown {
  return Reflect.apply(fn, undefined, args);
}

function renderRaw(component: (...args: never[]) => unknown, props: object): string {
  return renderToStaticMarkup(Reflect.apply(createElement, undefined, [component, props]));
}

function makeInherited<T extends object>(proto: T, own?: Partial<T>): T {
  return own ? Object.assign(Object.create(proto), own) : Object.create(proto);
}

function makeSparse<T>(rng: Prng, factory: (index: number) => T): T[] {
  const len = rng.int(2, 6);
  const out: T[] = [];
  out.length = len;
  for (let i = 1; i < len; i += 1) {
    if (rng.bool()) out[i] = factory(i);
  }
  return out;
}

function randLoneString(rng: Prng): string {
  const base = rng.pick(LONE_SURROGATE_STRINGS);
  return rng.bool() ? `p${rng.int(0, 99)}_${base}_s${rng.int(0, 99)}` : base;
}

describe('vulpine-voice-ui formal invariants: prototype-inherited, sparse-array & lone-surrogate (ny-s1)', () => {
  test('prototype-inherited objects never leak inherited properties across non-panel helpers and React shells', () => {
    const rng = makePrng(0x5655_1410);
    const leak = 'INHERITED_LEAK';
    const noop = () => {};

    for (let i = 0; i < 60; i += 1) {
      const spring = dampedSpring(
        makeInherited({ value: 99, velocity: 88 }),
        1,
        1 / 60,
        makeInherited({ reducedMotion: true, response: 10, dampingRatio: 10 }),
      );
      expect(spring.velocity).toBe(0);
      expect(spring.value).toBe(1);

      const fb = frameBudget(
        makeInherited({ reducedMotion: true, quality: 'safe' as const, lastFrameMs: 0, nowMs: 16 }),
      );
      expect(fb.cssFallback).toBe(false);
      expect(fb.targetFps).toBe(60);

      const vsMissing = visualizerSession(makeInherited({ contextLost: true, frames: 999_999, elapsedMs: 999_999 }));
      expect(vsMissing).toEqual({ retire: true, reason: 'frames' });
      const vsOwn = visualizerSession(makeInherited({ contextLost: true, frames: 999_999, elapsedMs: 999_999 }, { frames: 1, elapsedMs: 1 }));
      expect(vsOwn).toEqual({ retire: false, reason: null });

      const bars = contextBudgetBars(makeInherited({ tts: 0.9, conv: 0.8, thoughts: 0.7 }));
      expect(bars.every((b) => b.fill === 0)).toBe(true);

      const winRows = describeWindowLifecycle(makeInherited({ quitMode: 'explicit' as const, app_id: leak, show: false }));
      expect(winRows.find((r) => r.id === 'quitMode')?.value).toBe('default');
      expect(winRows.find((r) => r.id === 'app_id')?.value).toBe('');

      const cat = voiceCatalog(
        makeInherited({
          status: 'ready' as const,
          error: leak,
          options: [{ id: leak, label: leak, group: leak, percent: 0.5 }],
        }),
      );
      expect(cat.status).toBe('error');
      expect(cat.groups).toEqual([]);
      expect(cat.error).toBe('error');

      expect(earcon('hero.complete', makeInherited({ heroEnabled: true, reducedMotion: 'force-off' as const })).allowed).toBe(false);
      expect(
        deviceLifecycle(
          makeInherited({
            permission: 'granted' as const,
            active: true,
            hidden: true,
            devices: [{ deviceId: leak, label: leak, kind: 'audioinput' as const, groupId: 'g' }],
          }),
        ).phase,
      ).toBe('uninitialized');
      expect(confirmationCase(makeInherited({ offered: true, settled: 'confirm' as const, inflight: true })).status).toBe('none');
      expect(trackConsent(makeInherited({ consent: true, consentPending: true })).enabled).toBe(false);
      expect(inflightCancel(true, makeInherited({ connectState: 'error' as const, readiness: [{ id: 'llm' as const, level: 'down' as const }] })).disabled).toBe(false);
      expect(connectionWaiting(makeInherited({ state: 'degraded' }))).toBe(false);
      expect(connectionsFromCensus(makeInherited({ rows: [{ id: 'a', label: leak, state: 'ok' }], connections: [] }))).toEqual([]);
      expect(connectionsSummary([makeInherited({ id: 'a', label: leak, state: 'ok', unlocks: '', tools: [], action: '', guide: '', steps: [] })])).toBe('0 of 1 connected');

      const inheritedDev = makeInherited({
        deviceId: leak,
        label: leak,
        kind: 'audioinput' as const,
        groupId: leak,
        readyState: 'ended' as const,
        stale: true,
        enabled: true,
        muted: true,
        supportedConstraints: [leak],
      });
      expect(isDeviceSelectable(inheritedDev)).toBe(true);
      expect(devicesByKind([inheritedDev]).audioinput).toEqual([]);
      expect(isPickerSelectionConfirmable([inheritedDev], makeInherited({ audioinput: leak }))).toBe(true);
      expect(sortDevicesByLabel([inheritedDev])).toHaveLength(1);

      const actId = confirmationActionId(makeInherited({ name: leak, path: leak, props: { k: leak } }));
      expect(actId).toBe(confirmationActionId({ name: '' }));
      const conf = createConfirmation('c1', makeInherited({ expired: true, streaming: true, attempt: 9, previousError: leak }));
      expect(conf.expired).toBe(false);
      expect(conf.streaming).toBe(false);
      expect(conf.attempt).toBe(1);
      expect(conf.previousError).toBeNull();

      expect(doorNoticeText(makeInherited({ tool: leak, outcome: 'failed' as const, word: leak }))).toBe('tool: failed');
      expect(voiceProgressText(makeInherited({ kind: 'recovery' as const, stage: leak }), makeInherited({ progress: leak }))).toBe('');
      expect(wireNoticeText(makeInherited({ sttBanner: null, micReason: null, read: leak, door: { tool: leak, outcome: 'busy' as const, word: leak }, progress: leak, position: null }))).toBe('');
      expect(readingPositionText(makeInherited({ read: null, position: { line: leak, wordsRemaining: 5, state: 'reading' } }))).toBe('');
      expect(rowClassNames(0, makeInherited({ rowTones: ['positive' as const], emphasizedRow: 0 }))).toBeUndefined();
      expect(cellClassNames(0, 'abc', makeInherited({ keyColumn: 0, columnFormats: ['number' as const] }))).toBeUndefined();

      const inheritedConnRow = makeInherited({
        id: leak,
        label: leak,
        state: 'not_set_up',
        why: leak,
        next_step: leak,
        unlocks: leak,
        tools: [leak],
        action: leak,
        guide: leak,
        steps: [leak],
        facts: [{ label: leak, says: leak }],
      });
      const inheritedConnView = makeInherited({
        source: 'stale' as const,
        rows: [inheritedConnRow],
        left: 3,
        all_set: true,
        summary: leak,
      });
      const inheritedStep = makeInherited({
        kind: rng.bool() ? ('asking' as const) : ('idle' as const),
        plan: { id: 'p1', title: leak, words: leak, confirmLabel: leak },
        receipt: { ok: true, words: leak, planId: 'p1' },
      });
      const inheritedControl = makeInherited({
        step: { kind: 'asking' as const, plan: { id: 'p2', title: leak, words: leak, confirmLabel: leak } },
        open: false,
        ask: noop,
        keep: noop,
        confirm: noop,
      });

      const htmls = [
        renderRaw(BoundedEventList, { events: [makeInherited({ id: leak, text: leak })] }),
        renderRaw(ConnectionsPage, { view: inheritedConnView }),
        renderRaw(ConnectionsPage, { view: { source: 'this_mac', rows: [inheritedConnRow], left: 1, all_set: false, summary: 'ok' } }),
        renderRaw(ConnectionsNext, { view: inheritedConnView, onOpen: noop }),
        renderRaw(DeviceInventoryRow, { device: inheritedDev }),
        renderRaw(DeviceLifecycle, { permission: 'granted', devices: [inheritedDev], selectedDeviceId: leak }),
        renderRaw(DevicePicker, { devices: [inheritedDev], selected: makeInherited({ audioinput: leak }), onConfirm: noop, onCancel: noop }),
        renderRaw(DiagnosticEntryRows, {
          entries: [makeInherited({ id: leak, at: 100, source: leak, event: leak, data: { secret: leak } })],
          formatTime: () => '00:00',
        }),
        renderRaw(DictationInsertNotice, { outcome: makeInherited({ refused: { reason: leak, expected: leak, actual: leak } }) }),
        renderRaw(ReadinessPills, { pills: [makeInherited({ id: leak, level: 'up' })] }),
        renderRaw(ReadingPositionLine, { reading: makeInherited({ read: null, position: { line: leak, wordsRemaining: 10, state: leak } }) }),
        renderRaw(SttFaultBanner, { reading: makeInherited({ sttBanner: leak, micReason: 'blocked' }) }),
        renderRaw(VoiceCatalog, { status: 'ready', options: [makeInherited({ id: leak, label: leak, group: leak, percent: 0.5 })] }),
        renderRaw(VoiceProgressLine, { notice: makeInherited({ kind: 'tool_progress', subject: leak }), reading: makeInherited({ progress: leak }) }),
        renderRaw(WireNoticeLine, { reading: makeInherited({ sttBanner: null, micReason: null, read: leak, door: null, position: null }) }),
        renderRaw(WriteConfirm, { control: inheritedControl }),
        renderRaw(WriteConfirm, {
          control: { step: inheritedStep, open: true, ask: noop, keep: noop, confirm: noop },
          classes: makeInherited({ card: leak, receipt: leak, words: leak }),
        }),
      ];
      for (const html of htmls) {
        assertMarkupSafe(html);
        expect(html).not.toContain(leak);
      }
    }
  });

  test('sparse arrays under Array.prototype[0] pollution never leak holes into helpers or React shells', () => {
    const rng = makePrng(0x5655_1411);
    const hole = 'POLLUTED_HOLE';
    const noop = () => {};
    Object.defineProperty(Array.prototype, 0, {
      value: {
        id: hole,
        text: hole,
        deviceId: hole,
        label: hole,
        kind: 'audioinput',
        groupId: hole,
        state: 'ok',
        unlocks: hole,
        tools: [hole],
        action: hole,
        guide: hole,
        steps: [hole],
        source: hole,
        event: hole,
        at: 1,
        level: 'down',
        group: hole,
        toString: () => hole,
      },
      configurable: true,
      writable: true,
    });
    try {
      for (let i = 0; i < 60; i += 1) {
        const sparseNums = makeSparse(rng, (idx) => idx);
        expect(boundEvents(sparseNums, 10).every((v) => typeof v === 'number')).toBe(true);

        const sparseAttn = makeSparse(rng, () => rng.pick(ATTENTION_STATES));
        expect(ATTENTION_STATES).toContain(mergeSessionAttention(sparseAttn));

        const sparseDevs = makeSparse(rng, (idx) => ({
          deviceId: `d-${idx}`,
          label: `Mic ${idx}`,
          kind: 'audioinput' as const,
          groupId: 'g',
          supportedConstraints: makeSparse(rng, (c) => `c-${c}`),
        }));
        const grouped = devicesByKind(sparseDevs);
        expect(grouped.audioinput.every((d) => d.deviceId !== hole)).toBe(true);
        expect(sortDevicesByLabel(sparseDevs).every((d) => d.deviceId !== hole)).toBe(true);
        expect(isPickerSelectionConfirmable(sparseDevs, { audioinput: hole })).toBe(false);

        const sparseRows = makeSparse(rng, (idx) => ({
          id: `r-${idx}`,
          label: `Row ${idx}`,
          state: 'ok',
          unlocks: 'u',
          tools: makeSparse(rng, (t) => `t-${t}`),
          action: 'a',
          guide: 'g',
          steps: makeSparse(rng, (s) => `s-${s}`),
          facts: makeSparse(rng, (f) => ({ label: `f-${f}`, says: 'ok' })),
        }));
        expect(connectionsFromCensus({ rows: sparseRows, connections: sparseRows }).every((r) => r.id !== hole)).toBe(true);
        expect(connectionsSummary(sparseRows)).not.toContain(hole);

        const sparseCat = voiceCatalog({
          status: 'ready',
          options: makeSparse(rng, (idx) => ({ id: `v-${idx}`, label: `Voice ${idx}`, group: 'g', percent: 0.5 })),
        });
        expect(JSON.stringify(sparseCat)).not.toContain(hole);

        expect(deviceLifecycle({ permission: 'granted', devices: sparseDevs, selectedDeviceId: hole }).selected).toBeNull();
        const sparsePills = makeSparse(rng, () => ({ id: 'tts' as const, level: 'up' as const }));
        expect(inflightCancel(true, { connectState: 'ready', readiness: sparsePills }).disabled).toBe(false);

        const sparsePropArr = makeSparse(rng, (idx) => idx);
        const denseNullPropArr = sparsePropArr.map((_, idx) => (Object.hasOwn(sparsePropArr, idx) ? sparsePropArr[idx] : null));
        expect(confirmationActionId({ name: 'a', props: { arr: sparsePropArr } })).toBe(
          confirmationActionId({ name: 'a', props: { arr: denseNullPropArr } }),
        );

        const sparseTones = makeSparse(rng, () => 'positive' as const);
        expect(rowClassNames(0, { rowTones: sparseTones })).toBeUndefined();
        const sparseFormats = makeSparse(rng, () => 'number' as const);
        expect(cellClassNames(0, 'abc', { columnFormats: sparseFormats })).toBeUndefined();

        const sparseEvents = makeSparse(rng, (idx) => ({ id: `e-${idx}`, text: `ev ${idx}` }));
        const sparseDiag = makeSparse(rng, (idx) => ({
          id: `diag-${idx}`,
          at: idx,
          source: 'gw',
          event: 'ok',
          data: { items: makeSparse(rng, (k) => `ok-${k}`) },
        }));
        const htmls = [
          renderRaw(BoundedEventList, { events: sparseEvents }),
          renderRaw(ConnectionsPage, {
            view: { source: 'this_mac', rows: sparseRows, left: 0, all_set: true, summary: 'ok' },
            initialOpen: makeSparse(rng, (idx) => `r-${idx}`),
          }),
          renderRaw(ConnectionsNext, { view: { source: 'this_mac', rows: sparseRows, left: 1, all_set: false, summary: 'ok' }, onOpen: noop }),
          renderRaw(DeviceInventoryRow, {
            device: { deviceId: 'd1', label: 'Mic', kind: 'audioinput', groupId: 'g', supportedConstraints: makeSparse(rng, (c) => `c-${c}`) },
          }),
          renderRaw(DeviceLifecycle, { permission: 'granted', devices: sparseDevs, selectedDeviceId: hole }),
          renderRaw(DevicePicker, { devices: sparseDevs, onConfirm: noop, onCancel: noop }),
          renderRaw(DiagnosticEntryRows, { entries: sparseDiag, formatTime: () => '00:00' }),
          renderRaw(InflightCancel, { inflight: true, connectState: 'ready', readiness: sparsePills }),
          renderRaw(ReadinessPills, { pills: sparsePills }),
          renderRaw(VoiceCatalog, {
            status: 'ready',
            options: makeSparse(rng, (idx) => ({ id: `v-${idx}`, label: `Voice ${idx}`, group: 'g' })),
          }),
        ];
        for (const html of htmls) {
          assertMarkupSafe(html);
          expect(html).not.toContain(hole);
        }
      }
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
  });

  test('lone UTF-16 surrogates never escape non-panel helpers or React shells and closed attributes hold', () => {
    const rng = makePrng(0x5655_1412);
    const noop = () => {};

    for (let i = 0; i < 80; i += 1) {
      const lone1 = randLoneString(rng);
      const lone2 = randLoneString(rng);

      expect(hasLoneSurrogate(connectionStatus(lone1))).toBe(false);
      expect(hasLoneSurrogate(captionText('final', `${lone1} ok`) ?? '')).toBe(false);
      expect(hasLoneSurrogate(doorNoticeText({ tool: lone1, outcome: 'failed', word: lone2 }, lone1))).toBe(false);
      expect(hasLoneSurrogate(voiceProgressText({ kind: 'tool_progress', subject: lone1, detail: lone2 }))).toBe(false);
      expect(hasLoneSurrogate(wireNoticeText({ sttBanner: null, micReason: null, read: lone1, door: null, position: null }))).toBe(false);
      expect(hasLoneSurrogate(readingPositionText({ read: null, position: { line: lone1, wordsRemaining: 3, state: lone2 } }))).toBe(false);

      const conf = createConfirmation(lone1, { registrationAgentId: lone1, runtimeAgentId: lone2, previousError: lone1 });
      expect(hasLoneSurrogate(conf.id)).toBe(false);
      expect(hasLoneSurrogate(conf.registrationAgentId ?? '')).toBe(false);
      expect(hasLoneSurrogate(conf.runtimeAgentId ?? '')).toBe(false);
      expect(hasLoneSurrogate(conf.previousError ?? '')).toBe(false);

      expect(() => toSystemOneRequest({ q: { kind: 'boolean' } }, lone1)).toThrow();

      const connRow: ConnectionRow = {
        id: lone1,
        label: lone2,
        state: lone1,
        why: lone2,
        next_step: lone1,
        unlocks: lone2,
        tools: [lone1],
        action: lone2,
        guide: lone1,
        steps: [`Run \`${lone1}\` ${lone2}`],
        facts: [{ label: lone1, says: lone2 }],
      };
      const connView: ConnectionsView = {
        source: 'this_mac',
        rows: [connRow],
        left: 1,
        all_set: false,
        summary: lone2,
      };
      const dev: DeviceInventoryRowModel = {
        deviceId: lone1,
        label: lone2,
        kind: 'audioinput',
        groupId: lone1,
        readyState: 'live',
        supportedConstraints: [lone1, lone2],
      };

      const micHtml = renderRaw(MicUnavailableText, { reason: rng.bool() ? lone1 : rng.pick(['blocked', 'in_use', 'no_microphone', 'not_supported', 'unavailable']) });
      const micReasonMatch = micHtml.match(/data-reason="([^"]*)"/);
      expect(micReasonMatch).not.toBeNull();
      expect(CLOSED_MIC_REASONS.has(micReasonMatch![1]!)).toBe(true);

      const statusHtml = renderRaw(ClientAgentStatus, {
        client: rng.bool() ? lone1 : rng.pick(['disconnected', 'initialized', 'connecting', 'connected', 'ready', 'error']),
        agent: rng.bool() ? lone2 : rng.pick(['disconnected', 'connecting', 'connected', 'ready']),
      });
      const clientMatch = statusHtml.match(/data-kind="client" data-status="([^"]*)"/);
      const agentMatch = statusHtml.match(/data-kind="agent" data-status="([^"]*)"/);
      expect(clientMatch).not.toBeNull();
      expect(agentMatch).not.toBeNull();
      expect(CLOSED_CLIENT_STATUSES.has(clientMatch![1]!)).toBe(true);
      expect(CLOSED_AGENT_STATUSES.has(agentMatch![1]!)).toBe(true);

      const doorHtml = renderRaw(WireNoticeLine, {
        reading: {
          sttBanner: null,
          micReason: null,
          read: null,
          door: { tool: lone1, outcome: rng.bool() ? lone2 : rng.pick(['done', 'busy', 'timeout', 'quiet', 'failed']), word: lone1 },
          position: null,
        },
      });
      const doorOutcomeMatch = doorHtml.match(/data-outcome="([^"]*)"/);
      expect(doorOutcomeMatch).not.toBeNull();
      expect(CLOSED_DOOR_OUTCOMES.has(doorOutcomeMatch![1]!)).toBe(true);

      const posHtml = renderRaw(ReadingPositionLine, {
        reading: {
          read: null,
          position: { line: `${lone1}ok`, wordsRemaining: 2, state: rng.bool() ? lone2 : rng.pick(['reading', 'paused', 'finished']) },
        },
      });
      const posStateMatch = posHtml.match(/data-state="([^"]*)"/);
      expect(posStateMatch).not.toBeNull();
      expect(CLOSED_READING_STATES.has(posStateMatch![1]!)).toBe(true);

      const rowHtml = renderRaw(DeviceInventoryRow, {
        device: {
          deviceId: lone1,
          label: lone2,
          kind: rng.bool() ? lone1 : rng.pick(DEVICE_KINDS),
          groupId: lone1,
          readyState: rng.bool() ? lone2 : rng.pick(['live', 'ended']),
          supportedConstraints: [lone1, lone2],
        },
      });
      const rowKindMatch = rowHtml.match(/data-kind="([^"]*)"/);
      const rowReadyMatch = rowHtml.match(/data-ready-state="([^"]*)"/);
      expect(rowKindMatch).not.toBeNull();
      expect(rowReadyMatch).not.toBeNull();
      expect(CLOSED_DEVICE_KINDS.has(rowKindMatch![1]!)).toBe(true);
      expect(CLOSED_DEVICE_READY_STATES.has(rowReadyMatch![1]!)).toBe(true);

      const soundHtml = renderRaw(SoundCue, { role: rng.bool() ? lone1 : rng.pick(SOUND_ROLES) });
      const soundRoleMatch = soundHtml.match(/data-role="([^"]*)"/);
      expect(soundRoleMatch).not.toBeNull();
      expect(CLOSED_SOUND_ROLES.has(soundRoleMatch![1]!)).toBe(true);

      const htmls = [
        micHtml,
        statusHtml,
        doorHtml,
        posHtml,
        rowHtml,
        soundHtml,
        renderRaw(BoundedEventList, { events: [{ id: lone1, text: lone2 }] }),
        renderRaw(CaptionStrip, { kind: 'final', speaker: lone1, text: `${lone2} ok` }),
        renderRaw(ConfirmationCase, { offered: true, settled: null }),
        renderRaw(ConfirmationFrame, { id: `${lone1}id`, title: lone1, confirmLabel: lone2, cancelLabel: lone1, previousError: lone2, onDecision: noop }),
        renderRaw(ConnectControl, { state: lone1, onConnect: noop, onDisconnect: noop }),
        renderRaw(ConnectionsPage, { view: connView, initialOpen: [lone1], error: lone2 }),
        renderRaw(ConnectionsNext, { view: connView, onOpen: noop }),
        renderRaw(ContextBudgetBars, { tts: 0.5, conv: 0.5, thoughts: 0.5 }),
        renderRaw(DeviceInventoryRow, { device: dev }),
        renderRaw(DeviceLifecycle, { permission: 'granted', devices: [dev], selectedDeviceId: lone1 }),
        renderRaw(DevicePicker, { devices: [dev], onConfirm: noop, onCancel: noop }),
        renderRaw(DiagnosticEntryRows, { entries: [{ id: lone1, at: 1, source: lone1, event: lone2, data: { v: lone1 } }], formatTime: () => lone2 }),
        renderRaw(DictationInsertNotice, { outcome: { refused: { reason: lone1, expected: lone2, actual: lone1 } } }),
        renderRaw(InflightCancel, { inflight: true }),
        renderRaw(PhaseLed, { mode: lone1 }),
        renderRaw(ReadinessPills, { pills: [{ id: lone1, level: lone2 }] }),
        renderRaw(SessionAttentionMark, { state: lone1 }),
        renderRaw(SttFaultBanner, { reading: { sttBanner: `${lone1}err`, micReason: null } }),
        renderRaw(TrackConsent, { consent: true }),
        renderRaw(TtfaStamp, { vadStopMs: 10, firstAudioMs: 25 }),
        renderRaw(VoiceCatalog, { status: 'error', error: lone1, options: [{ id: lone1, label: lone2, group: lone1 }] }),
        renderRaw(WindowLifecycle, { kind: lone1, app_id: lone2 }),
        renderRaw(WireNoticeLine, { reading: { sttBanner: null, micReason: null, read: `${lone1}r`, door: null, position: null } }),
        renderRaw(VoiceProgressLine, { notice: { kind: 'tool_progress', subject: lone1, detail: lone2 } }),
        renderRaw(WriteConfirm, {
          control: {
            step: { kind: 'asking', plan: { id: `${lone1}p`, title: lone1, words: lone2, confirmLabel: lone1 } },
            open: true,
            ask: noop,
            keep: noop,
            confirm: noop,
          },
        }),
      ];
      for (const html of htmls) {
        assertMarkupSafe(html);
        expect(hasLoneSurrogate(html)).toBe(false);
        expect(hasUnsafeControl(html)).toBe(false);
      }
      expect(callRaw(micUnavailableText, lone1)).toBe('Microphone unavailable');
    }
  });
});

type PickerNodeProps = {
  children?: ReactNode;
  device?: DeviceInventoryRowModel;
  onSelect?: () => void;
  onClick?: () => void;
  disabled?: boolean;
  'data-action'?: string;
};

function collectElements(node: ReactNode, out: ReactElement<PickerNodeProps>[] = []): ReactElement<PickerNodeProps>[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return out;
  }
  if (!isValidElement<PickerNodeProps>(node)) return out;
  out.push(node);
  collectElements(node.props.children, out);
  return out;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function assertCleanSelectionObject(sel: DevicePickerSelection): void {
  expect(Object.getPrototypeOf(sel)).toBe(Object.prototype);
  for (const key of Object.keys(sel)) {
    expect(DEVICE_KINDS.some((kind) => kind === key)).toBe(true);
    const val: unknown = Reflect.get(sel, key);
    expect(val === null || typeof val === 'string').toBe(true);
  }
}

function makeAdversarialReceipt(rng: Prng): unknown {
  const mode = rng.int(0, 6);
  if (mode === 0) return { ok: true, words: `ok-${rng.int(0, 99)}` };
  if (mode === 1) return { ok: false, words: adversarialText(rng) };
  if (mode === 2) return null;
  if (mode === 3) return [];
  if (mode === 4) return new Date(0);
  if (mode === 5) return makeInherited({ ok: true, words: 'PROTO_RECEIPT_LEAK' });
  return { ok: 'yes', words: randLoneString(rng) };
}

type PendingFlight = {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  kind: 'ok' | 'reject';
};

type WriteFuzzCtx = {
  rng: Prng;
  trial: number;
  ctrls: ReturnType<typeof createWriteConfirmController>[];
  disposed: boolean[];
  pending: PendingFlight[];
  activeFlights: number;
  maxConcurrent: number;
};

function runWriteAskStep(ctx: WriteFuzzCtx, ctrl: ReturnType<typeof createWriteConfirmController>, stepIdx: number): void {
  const { rng } = ctx;
  const plan: WritePlan =
    rng.nextFloat() < 0.75
      ? { id: `p-${ctx.trial}-${stepIdx}`, title: adversarialText(rng), words: adversarialText(rng), confirmLabel: 'Go' }
      : makeInherited({ id: 'PROTO_PLAN', title: 't', words: 'w', confirmLabel: 'c' });
  const badThunk = rng.nextFloat() < 0.15;
  const thunk = badThunk
    ? (rng.bool() ? null : {})
    : () =>
        new Promise<WriteReceipt>((resolve, reject) => {
          ctx.activeFlights += 1;
          ctx.maxConcurrent = Math.max(ctx.maxConcurrent, ctx.activeFlights);
          ctx.pending.push({
            resolve: (v) => {
              ctx.activeFlights -= 1;
              callRaw(resolve, v);
            },
            reject: (e) => {
              ctx.activeFlights -= 1;
              reject(e);
            },
            kind: rng.nextFloat() < 0.25 ? 'reject' : 'ok',
          });
        });
  const prevStep = ctrl.getStep();
  callRaw(ctrl.ask, plan, thunk);
  if (badThunk) expect(ctrl.getStep()).toBe(prevStep);
}

function pickPlanIdArg(rng: Prng, step: ReturnType<ReturnType<typeof createWriteConfirmController>['getStep']>): string | undefined {
  if (rng.bool() && step.kind === 'asking') return step.plan.id;
  return rng.bool() ? 'wrong-id' : undefined;
}

async function runWriteFuzzStep(ctx: WriteFuzzCtx, stepIdx: number): Promise<void> {
  const { rng } = ctx;
  const ctrlIdx = rng.int(0, 1);
  const ctrl = ctx.ctrls[ctrlIdx]!;
  const op = rng.int(0, 5);
  if (op === 0) runWriteAskStep(ctx, ctrl, stepIdx);
  else if (op === 1) ctrl.keep(pickPlanIdArg(rng, ctrl.getStep()));
  else if (op === 2) ctrl.confirm(pickPlanIdArg(rng, ctrl.getStep()));
  else if (op === 3) {
    await flushMicrotasks();
    const job = ctx.pending.shift();
    if (job) {
      if (job.kind === 'reject') job.reject(rng.bool() ? new Error(adversarialText(rng)) : Object.create(null));
      else job.resolve(makeAdversarialReceipt(rng));
      await flushMicrotasks();
    }
  } else if (op === 4 && stepIdx > 8) {
    ctx.disposed[ctrlIdx] = true;
    ctrl.dispose();
  }
  expect(ctx.maxConcurrent).toBeLessThanOrEqual(1);
  const s = ctrl.getStep();
  if (s.kind === 'idle' && s.receipt) {
    expect(s.receipt.words).not.toContain('PROTO_RECEIPT_LEAK');
    expect(hasUnsafeControl(s.receipt.words)).toBe(false);
    expect(hasLoneSurrogate(s.receipt.words)).toBe(false);
  }
}

type GateFuzzState = {
  rng: Prng;
  trial: number;
  gate: ReturnType<typeof createConfirmationGate>;
  liveHandle: ReturnType<ReturnType<typeof createConfirmationGate>['open']> | null;
  expectedSettlement: string | null;
};

function isHandleLive(h: GateFuzzState['liveHandle']): boolean {
  return h !== null && h.settled === null && !h.expired;
}

function stepGateOpen(st: GateFuzzState, stepIdx: number): void {
  const { rng } = st;
  const opts =
    rng.nextFloat() < 0.2
      ? makeInherited({ expired: true, streaming: true, attempt: 9, previousError: 'PROTO_ERR' })
      : {
          expired: rng.nextFloat() < 0.2,
          streaming: rng.bool(),
          attempt: edgeNum(rng, -3, 10),
          previousError: rng.bool() ? randLoneString(rng) : null,
        };
  const h = st.gate.open(rng.bool() ? randLoneString(rng) : `id-${st.trial}-${stepIdx}`, opts);
  void h.choice.catch(() => {});
  if (isHandleLive(st.liveHandle)) {
    expect(h).toBe(st.liveHandle);
    return;
  }
  st.liveHandle = h;
  st.expectedSettlement = h.expired ? 'expired' : null;
  if (h.expired) expect(h.streaming).toBe(false);
  expect(h.previousError).not.toBe('PROTO_ERR');
  expect(hasLoneSurrogate(h.id)).toBe(false);
  expect(hasLoneSurrogate(h.previousError ?? '')).toBe(false);
}

function stepGateAwaitChoice(st: GateFuzzState, stepIdx: number): void {
  const { rng } = st;
  const p = st.gate.awaitChoice({
    name: rng.bool() ? randLoneString(rng) : `act-${stepIdx}`,
    props: rng.bool() ? makeInherited({ leaked: 'x' }) : { k: stepIdx },
  });
  void p.catch(() => {});
  const cur = st.gate.open('probe');
  void cur.choice.catch(() => {});
  if (isHandleLive(st.liveHandle)) {
    expect(cur).toBe(st.liveHandle);
    return;
  }
  st.liveHandle = cur;
  st.expectedSettlement = null;
}

async function stepGateSettle(st: GateFuzzState, op: number): Promise<void> {
  const h = st.liveHandle;
  if (!h) return;
  if (op === 2) {
    h.ready();
    if (isHandleLive(h)) expect(confirmationRender(h).status).toBe('executable');
  } else if (op === 3) {
    h.visualClose();
    if (st.expectedSettlement === null) {
      expect(h.settled).toBeNull();
      expect(h.expired).toBe(false);
    }
  } else if (op === 4) {
    const out = h.decide(st.rng.bool() ? 'confirm' : 'cancel');
    st.expectedSettlement ??= out;
    expect(out).toBe(st.expectedSettlement);
    if (h.aborted) await expect(h.choice).rejects.toThrow('aborted');
    else expect(await h.choice).toBe(st.expectedSettlement);
  } else if (op === 5) {
    if (st.rng.bool()) {
      const wasLive = st.expectedSettlement === null;
      h.abort();
      if (wasLive) {
        st.expectedSettlement = 'expired';
        await expect(h.choice).rejects.toThrow('aborted');
      }
    } else {
      h.expire();
      st.expectedSettlement ??= 'expired';
    }
  }
}

async function stepGateRestart(st: GateFuzzState): Promise<void> {
  const prev = st.liveHandle;
  const prevSettled = st.expectedSettlement;
  st.gate.restart();
  if (prev && prevSettled === null) {
    expect(prev.expired).toBe(true);
    expect(await prev.choice).toBe('expired');
  } else if (prev && prevSettled !== null && !prev.aborted) {
    expect(await prev.choice).toBe(prevSettled);
  }
  st.liveHandle = null;
  st.expectedSettlement = null;
}

describe('vulpine-voice-ui stateful fuzz invariants: WriteConfirmController, ConfirmationGate & DevicePicker (nz-s1)', () => {
  test('createWriteConfirmController never wedges on non-plain receipts, bad thunks, concurrency, or dispose (120 trials)', async () => {
    const rng = makePrng(0x5655_1413);
    for (let trial = 0; trial < 120; trial += 1) {
      const ctx: WriteFuzzCtx = {
        rng,
        trial,
        ctrls: [createWriteConfirmController(), createWriteConfirmController()],
        disposed: [false, false],
        pending: [],
        activeFlights: 0,
        maxConcurrent: 0,
      };
      try {
        for (let stepIdx = 0; stepIdx < 12; stepIdx += 1) {
          await runWriteFuzzStep(ctx, stepIdx);
        }
      } finally {
        await flushMicrotasks();
        while (ctx.pending.length > 0) {
          ctx.pending.shift()!.resolve(makeAdversarialReceipt(rng));
          await flushMicrotasks();
        }
      }
      for (let idx = 0; idx < ctx.ctrls.length; idx += 1) {
        if (!ctx.disposed[idx]) expect(ctx.ctrls[idx]!.getStep().kind).not.toBe('sending');
        ctx.ctrls[idx]!.dispose();
      }
    }

    const probe = createWriteConfirmController();
    probe.ask({ id: 'final', title: 'T', words: 'W', confirmLabel: 'Go' }, async () => ({ ok: true, words: 'Clear.' }));
    probe.confirm('final');
    await flushMicrotasks();
    const finalStep = probe.getStep();
    expect(finalStep.kind).toBe('idle');
    if (finalStep.kind === 'idle') {
      expect(finalStep.receipt?.ok).toBe(true);
      expect(finalStep.receipt?.words).not.toContain(ANOTHER_WRITE);
    }
    probe.dispose();
  });

  test('createConfirmationGate maintains single live handle, destructured awaitChoice, and immutable settlement (150 trials)', async () => {
    const rng = makePrng(0x5655_1414);
    for (let trial = 0; trial < 150; trial += 1) {
      const { open, restart, awaitChoice } = createConfirmationGate();
      const st: GateFuzzState = {
        rng,
        trial,
        gate: { open, restart, awaitChoice },
        liveHandle: null,
        expectedSettlement: null,
      };
      for (let stepIdx = 0; stepIdx < 12; stepIdx += 1) {
        const op = rng.int(0, 6);
        if (op === 0) stepGateOpen(st, stepIdx);
        else if (op === 1) stepGateAwaitChoice(st, stepIdx);
        else if (op === 6) await stepGateRestart(st);
        else await stepGateSettle(st, op);
        if (st.liveHandle) {
          const r = confirmationRender(st.liveHandle);
          expect(r.respond !== undefined).toBe(r.status === 'executable');
        }
      }
      restart();
    }
  });

  test('DevicePicker callbacks never leak prototypes/extra keys and never confirm unconfirmable state (150 trials)', () => {
    const rng = makePrng(0x5655_1415);
    for (let trial = 0; trial < 150; trial += 1) {
      const devices: DeviceInventoryRowModel[] = Array.from({ length: rng.int(1, 6) }, (_, idx) => {
        if (rng.nextFloat() < 0.15) {
          return makeInherited({
            deviceId: `proto-${idx}`,
            label: 'ProtoMic',
            kind: 'audioinput' as const,
            groupId: 'g',
            readyState: 'live' as const,
          });
        }
        return {
          deviceId: rng.nextFloat() < 0.1 ? '' : `dev-${idx}`,
          label: rng.bool() ? randLoneString(rng) : `Device ${idx}`,
          kind: rng.pick(DEVICE_KINDS),
          groupId: 'g',
          readyState: rng.bool() ? 'live' : 'ended',
          stale: rng.bool(),
        };
      });

      const rawSelected: unknown =
        rng.nextFloat() < 0.25
          ? makeInherited({ audioinput: 'proto-mic', videoinput: 'proto-cam' })
          : rng.nextFloat() < 0.2
            ? ['arr-leak']
            : Object.assign(
                {
                  audioinput: rng.bool() ? `dev-${rng.int(0, 5)}` : null,
                  audiooutput: rng.bool() ? `dev-${rng.int(0, 5)}` : undefined,
                },
                rng.bool() ? { extraLeak: 'evil' } : {},
              );

      const selectedCalls: DevicePickerSelection[] = [];
      const confirmCalls: DevicePickerSelection[] = [];
      let cancelCalls = 0;

      const tree: ReactNode = Reflect.apply(DevicePicker, undefined, [
        {
          devices,
          selected: rawSelected,
          onSelect: (next: DevicePickerSelection) => selectedCalls.push(next),
          onConfirm: (next: DevicePickerSelection) => confirmCalls.push(next),
          onCancel: () => {
            cancelCalls += 1;
          },
        },
      ]);
      const els = collectElements(tree);
      const rows = els.filter((el) => el.type === DeviceInventoryRow);
      for (const row of rows) {
        const dev = row.props.device!;
        const selectable = isDeviceSelectable(dev);
        expect(row.props.onSelect !== undefined).toBe(selectable);
        row.props.onSelect?.();
      }
      for (const next of selectedCalls) {
        assertCleanSelectionObject(next);
        expect(Reflect.get(next, 'extraLeak')).toBeUndefined();
        expect(Object.hasOwn(next, '0')).toBe(false);
        expect(next.audioinput).not.toBe('proto-mic');
        expect(next.videoinput).not.toBe('proto-cam');
      }

      const confirmBtn = els.find((el) => el.type === 'button' && el.props['data-action'] === 'confirm')!;
      const cancelBtn = els.find((el) => el.type === 'button' && el.props['data-action'] === 'cancel')!;
      const expectedConfirmable = callRaw(
        isPickerSelectionConfirmable,
        devices,
        Array.isArray(rawSelected) ? {} : rawSelected,
      );
      expect(confirmBtn.props.disabled).toBe(!expectedConfirmable);
      confirmBtn.props.onClick?.();
      if (expectedConfirmable) {
        expect(confirmCalls).toHaveLength(1);
        assertCleanSelectionObject(confirmCalls[0]!);
        expect(Reflect.get(confirmCalls[0]!, 'extraLeak')).toBeUndefined();
        expect(confirmCalls[0]!.audioinput).not.toBe('proto-mic');
        expect(confirmCalls[0]!.videoinput).not.toBe('proto-cam');
      } else {
        expect(confirmCalls).toHaveLength(0);
      }

      cancelBtn.props.onClick?.();
      expect(cancelCalls).toBe(1);
    }
  });
});