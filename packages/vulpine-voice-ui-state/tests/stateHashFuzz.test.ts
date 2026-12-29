import { describe, expect, test } from 'bun:test';

import {
  NO_PANEL_HOLD,
  OWN_READS_KEPT,
  STT_WAKING_WORDS,
  WIRE_NOTICE_HOLD_MS,
  WRITE_IDLE,
  capabilitiesFromPcm,
  deriveVoiceChrome,
  describeVoiceChrome,
  dictationInsertLine,
  doorFromToolActivity,
  holdPanel,
  initialWireNotices,
  isWireNoticeError,
  nextWriteStep,
  panelTimerDelay,
  readWireNotices,
  reduceWireNotices,
  refusedReceipt,
  releasePanel,
  writeOpen,
  type DictationInsertOutcome,
  type PanelHold,
  type ReducedMotionMode,
  type VoiceChrome,
  type VoiceChromeEndedReason,
  type VoiceChromeInput,
  type VoiceChromeRow,
  type VoiceSessionPhase,
  type WireErrorEvent,
  type WireNoticeReading,
  type WireNotices,
  type WriteEvent,
  type WriteStep,
} from '../src/index';
import { hasUnsafeControl } from '../src/sanitizeText';

const WIRE_ACTION_ALPHABET = [
  'stt_loading',
  'stt_ready',
  'stt_error',
  'stt_recovered',
  'tool_receipt',
  'read_requested',
  'error_typed',
  'error_legacy',
  'reading_progress',
  'user_transcript',
  'dictation_partial',
  'dictation_inserted',
  'tool_activity',
  'session',
  'disconnected',
  'unknown_notice',
  'chrome_phase',
  'chrome_levels',
  'chrome_prefs',
  'write_ask',
  'write_keep',
  'write_confirm',
  'write_settle',
  'panel_hold',
  'panel_release',
  'panel_expiry',
  'tick',
] as const;

type ActionKind = (typeof WIRE_ACTION_ALPHABET)[number];

type WirePayload =
  | { type: 'stt_loading'; sttLoading: { session_id?: string } }
  | { type: 'stt_ready'; sttReady: { session_id?: string } }
  | { type: 'stt_error'; sttError: { reason: string; recoverable: boolean; session_id?: string } }
  | { type: 'stt_recovered'; sttRecovered: { session_id?: string } }
  | { type: 'tool_receipt'; tool: string; ok: boolean; code: string | null; requestId?: string }
  | { type: 'read_requested'; requestId: string }
  | ({ type: 'error' } & WireErrorEvent)
  | {
      type: 'reading_progress';
      active: boolean;
      position: string;
      wordsRemaining: number;
      state: string;
      requestId?: string;
    }
  | { type: 'user_transcript'; text: string; final: boolean }
  | { type: 'dictation_partial'; text: string }
  | { type: 'session'; sessionId: string | null }
  | { type: 'disconnected' }
  | { type: string };

type FuzzAction =
  | { kind: 'stt_loading'; sessionId?: string }
  | { kind: 'stt_ready'; sessionId?: string }
  | { kind: 'stt_error'; reason: string; recoverable: boolean; sessionId?: string }
  | { kind: 'stt_recovered'; sessionId?: string }
  | { kind: 'tool_receipt'; tool: string; ok: boolean; code: string | null; requestId?: string }
  | { kind: 'read_requested'; requestId: string }
  | { kind: 'error_typed'; code: string; requestId?: string; message: string }
  | { kind: 'error_legacy'; message: string }
  | {
      kind: 'reading_progress';
      active: boolean;
      position: string;
      wordsRemaining: number;
      state: string;
      requestId?: string;
    }
  | { kind: 'user_transcript'; text: string; final: boolean }
  | { kind: 'dictation_partial'; text: string }
  | { kind: 'dictation_inserted'; outcome: DictationInsertOutcome }
  | { kind: 'tool_activity'; activity: string; outcome: string | null; errorOffsetMs: number; code?: string | null }
  | { kind: 'session'; sessionId: string | null }
  | { kind: 'disconnected' }
  | { kind: 'unknown_notice'; eventType: string }
  | {
      kind: 'chrome_phase';
      session: VoiceSessionPhase;
      asleep: boolean;
      endedReason: VoiceChromeEndedReason | null;
      errorMessage: string | null;
    }
  | { kind: 'chrome_levels'; inputLevel: number; outputLevel: number }
  | {
      kind: 'chrome_prefs';
      reducedMotion: ReducedMotionMode;
      prefersReducedMotion: boolean;
      inputPcm: boolean;
      outputPcm: boolean;
    }
  | { kind: 'write_ask'; id: string; title: string; words: string; confirmLabel: string }
  | { kind: 'write_keep' }
  | { kind: 'write_confirm' }
  | { kind: 'write_settle'; ok: boolean; words: string; planId?: string; fromRefused: boolean }
  | { kind: 'panel_hold' }
  | { kind: 'panel_release' }
  | { kind: 'panel_expiry'; expiryOffsetMs: number | null }
  | { kind: 'tick'; deltaMs: number };

type ViewModelState = {
  nowMs: number;
  skin: string;
  notices: WireNotices;
  chromeInput: VoiceChromeInput;
  writeStep: WriteStep;
  panelHold: PanelHold;
  panelExpiry: number | null;
  lastDictation: string | null;
  lastToolDoor: WireNoticeReading['door'];
};

type ViewModelSnapshot = {
  notices: WireNotices;
  reading: WireNoticeReading;
  chrome: VoiceChrome;
  chromeRows: readonly VoiceChromeRow[];
  writeStep: WriteStep;
  writeOpen: boolean;
  panelHold: PanelHold;
  panelDelay: number | null;
  lastDictation: string | null;
  lastToolDoor: WireNoticeReading['door'];
};

const FNV32_OFFSET_A = 0x811c9dc5;
const FNV32_OFFSET_B = 0x9e3779b9;
const FNV32_PRIME_A = 0x01000193;
const FNV32_PRIME_B = 0x85ebca6b;

function canonicalNumber(value: number): string {
  if (Number.isNaN(value)) return '"__NaN__"';
  if (!Number.isFinite(value)) return value > 0 ? '"__Inf__"' : '"__-Inf__"';
  return String(Object.is(value, -0) ? 0 : value);
}

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return canonicalNumber(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([ka], [kb]) => (ka < kb ? -1 : ka > kb ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return 'null';
}

function fnv1aDual32Hex(input: string): string {
  let h1 = FNV32_OFFSET_A;
  let h2 = FNV32_OFFSET_B;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ (code & 0xff), FNV32_PRIME_A);
    h1 = Math.imul(h1 ^ (code >>> 8), FNV32_PRIME_A);
    h2 = Math.imul(h2 ^ (code >>> 8) ^ i, FNV32_PRIME_B);
    h2 = Math.imul(h2 ^ (code & 0xff), FNV32_PRIME_B);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function stateHash(snapshot: unknown): string {
  return fnv1aDual32Hex(canonicalJson(snapshot));
}

function entryMap(obj: object): Map<string, unknown> {
  return new Map(Object.entries(obj));
}

function diffSnapshots(left: unknown, right: unknown, prefix = ''): string[] {
  if (Object.is(left, right)) return [];
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return [prefix || '$'];
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return [prefix || '$'];
    const maxLen = Math.max(left.length, right.length);
    const out: string[] = [];
    for (let i = 0; i < maxLen; i += 1) out.push(...diffSnapshots(left[i], right[i], `${prefix}[${i}]`));
    return out;
  }
  const mapA = entryMap(left);
  const mapB = entryMap(right);
  const keys = [...new Set([...mapA.keys(), ...mapB.keys()])].sort();
  const diffs: string[] = [];
  for (const key of keys) {
    diffs.push(...diffSnapshots(mapA.get(key), mapB.get(key), prefix ? `${prefix}.${key}` : key));
  }
  return diffs;
}

function initialViewModelState(skin = 'Vigil'): ViewModelState {
  return {
    nowMs: 10_000,
    skin,
    notices: initialWireNotices,
    chromeInput: {
      session: 'idle',
      inputLevel: 0,
      outputLevel: 0,
      error: null,
      reducedMotion: 'system',
      prefersReducedMotion: false,
      asleep: false,
      capabilities: { speech: true, dictation: true, voice: true },
      endedReason: null,
    },
    writeStep: WRITE_IDLE,
    panelHold: NO_PANEL_HOLD,
    panelExpiry: null,
    lastDictation: null,
    lastToolDoor: null,
  };
}

function reduceWire(state: ViewModelState, payload: WirePayload): ViewModelState {
  return { ...state, notices: reduceWireNotices(state.notices, payload, state.nowMs) };
}

type ActionHandler<K extends ActionKind> = (
  state: ViewModelState,
  action: Extract<FuzzAction, { kind: K }>,
) => ViewModelState;

const ACTION_HANDLERS: { [K in ActionKind]: ActionHandler<K> } = {
  stt_loading: (s, a) =>
    reduceWire(s, { type: 'stt_loading', sttLoading: a.sessionId !== undefined ? { session_id: a.sessionId } : {} }),
  stt_ready: (s, a) =>
    reduceWire(s, { type: 'stt_ready', sttReady: a.sessionId !== undefined ? { session_id: a.sessionId } : {} }),
  stt_error: (s, a) =>
    reduceWire(s, {
      type: 'stt_error',
      sttError: {
        reason: a.reason,
        recoverable: a.recoverable,
        ...(a.sessionId !== undefined ? { session_id: a.sessionId } : {}),
      },
    }),
  stt_recovered: (s, a) =>
    reduceWire(s, {
      type: 'stt_recovered',
      sttRecovered: a.sessionId !== undefined ? { session_id: a.sessionId } : {},
    }),
  tool_receipt: (s, a) =>
    reduceWire(s, { type: 'tool_receipt', tool: a.tool, ok: a.ok, code: a.code, requestId: a.requestId }),
  read_requested: (s, a) => reduceWire(s, { type: 'read_requested', requestId: a.requestId }),
  error_typed: (s, a) => {
    const ev = { type: 'error', code: a.code, requestId: a.requestId, message: a.message };
    isWireNoticeError(ev);
    return reduceWire(s, ev);
  },
  error_legacy: (s, a) => {
    const ev = { type: 'error', message: a.message };
    isWireNoticeError(ev);
    return reduceWire(s, ev);
  },
  reading_progress: (s, a) =>
    reduceWire(s, {
      type: 'reading_progress',
      active: a.active,
      position: a.position,
      wordsRemaining: a.wordsRemaining,
      state: a.state,
      requestId: a.requestId,
    }),
  user_transcript: (s, a) => reduceWire(s, { type: 'user_transcript', text: a.text, final: a.final }),
  dictation_partial: (s, a) => reduceWire(s, { type: 'dictation_partial', text: a.text }),
  dictation_inserted: (s, a) => ({ ...s, lastDictation: dictationInsertLine(a.outcome) }),
  tool_activity: (s, a) => ({
    ...s,
    lastToolDoor: doorFromToolActivity(
      { activity: a.activity, outcome: a.outcome, errorUntil: s.nowMs + a.errorOffsetMs, code: a.code },
      s.nowMs,
    ),
  }),
  session: (s, a) => reduceWire(s, { type: 'session', sessionId: a.sessionId }),
  disconnected: (s) => reduceWire(s, { type: 'disconnected' }),
  unknown_notice: (s, a) => reduceWire(s, { type: a.eventType }),
  chrome_phase: (s, a) => ({
    ...s,
    chromeInput: {
      ...s.chromeInput,
      session: a.session,
      asleep: a.asleep,
      endedReason: a.endedReason,
      error: a.errorMessage !== null ? { message: a.errorMessage } : null,
    },
  }),
  chrome_levels: (s, a) => ({
    ...s,
    chromeInput: { ...s.chromeInput, inputLevel: a.inputLevel, outputLevel: a.outputLevel },
  }),
  chrome_prefs: (s, a) => ({
    ...s,
    chromeInput: {
      ...s.chromeInput,
      reducedMotion: a.reducedMotion,
      prefersReducedMotion: a.prefersReducedMotion,
      capabilities: capabilitiesFromPcm({ inputPcm: a.inputPcm, outputPcm: a.outputPcm }),
    },
  }),
  write_ask: (s, a) => ({
    ...s,
    writeStep: nextWriteStep(s.writeStep, {
      kind: 'ask',
      plan: { id: a.id, title: a.title, words: a.words, confirmLabel: a.confirmLabel },
    }),
  }),
  write_keep: (s) => ({ ...s, writeStep: nextWriteStep(s.writeStep, { kind: 'keep' }) }),
  write_confirm: (s) => ({ ...s, writeStep: nextWriteStep(s.writeStep, { kind: 'confirm' }) }),
  write_settle: (s, a) => {
    const ev: WriteEvent = {
      kind: 'settle',
      receipt: a.fromRefused
        ? refusedReceipt(new Error(a.words))
        : { ok: a.ok, words: a.words, planId: a.planId },
    };
    return { ...s, writeStep: nextWriteStep(s.writeStep, ev) };
  },
  panel_hold: (s) => ({ ...s, panelHold: holdPanel(s.panelHold) }),
  panel_release: (s) => ({ ...s, panelHold: releasePanel(s.panelHold, s.nowMs) }),
  panel_expiry: (s, a) => ({
    ...s,
    panelExpiry: a.expiryOffsetMs === null ? null : s.nowMs + a.expiryOffsetMs,
  }),
  tick: (s, a) => ({ ...s, nowMs: Math.max(0, s.nowMs + a.deltaMs) }),
};

function applyAction(state: ViewModelState, action: FuzzAction): ViewModelState {
  const handler = ACTION_HANDLERS[action.kind] as (s: ViewModelState, a: FuzzAction) => ViewModelState;
  return handler(state, action);
}

function snapshotOf(state: ViewModelState): ViewModelSnapshot {
  const reading = readWireNotices(state.notices, state.nowMs, state.skin);
  const chrome = deriveVoiceChrome(state.chromeInput);
  const chromeRows = describeVoiceChrome(chrome);
  const panelDelay = panelTimerDelay(state.panelExpiry, state.nowMs, state.panelHold);
  return {
    notices: state.notices,
    reading,
    chrome,
    chromeRows,
    writeStep: state.writeStep,
    writeOpen: writeOpen(state.writeStep),
    panelHold: state.panelHold,
    panelDelay,
    lastDictation: state.lastDictation,
    lastToolDoor: state.lastToolDoor,
  };
}

function replayTrace(
  trace: readonly FuzzAction[],
  skin = 'Vigil',
): {
  snapshot: ViewModelSnapshot;
  finalHash: string;
  stepHashes: string[];
  stepSnapshots: ViewModelSnapshot[];
} {
  let state = initialViewModelState(skin);
  const stepHashes: string[] = [];
  const stepSnapshots: ViewModelSnapshot[] = [];
  for (const action of trace) {
    state = applyAction(state, action);
    const snap = snapshotOf(state);
    stepSnapshots.push(snap);
    stepHashes.push(stateHash(snap));
  }
  const snapshot = stepSnapshots.at(-1) ?? snapshotOf(state);
  return { snapshot, finalHash: stepHashes.at(-1) ?? stateHash(snapshot), stepHashes, stepSnapshots };
}

function tryChunkReduction<T>(
  current: readonly T[],
  granularity: number,
  isFailing: (candidate: readonly T[]) => boolean,
): { next: T[]; granularity: number } | null {
  const chunkSize = Math.ceil(current.length / granularity);
  for (let start = 0; start < current.length; start += chunkSize) {
    const subset = current.slice(start, start + chunkSize);
    if (subset.length < current.length && isFailing(subset)) {
      return { next: subset, granularity: 2 };
    }
  }
  for (let start = 0; start < current.length; start += chunkSize) {
    const complement = [...current.slice(0, start), ...current.slice(start + chunkSize)];
    if (complement.length < current.length && isFailing(complement)) {
      return { next: complement, granularity: Math.max(granularity - 1, 2) };
    }
  }
  return null;
}

function shrinkTrace<T>(trace: readonly T[], isFailing: (candidate: readonly T[]) => boolean): T[] {
  if (!isFailing(trace)) return [...trace];
  if (isFailing([])) return [];
  let current = [...trace];
  let granularity = 2;

  while (current.length > 1) {
    const reduced = tryChunkReduction(current, granularity, isFailing);
    if (reduced !== null) {
      current = reduced.next;
      granularity = reduced.granularity;
      continue;
    }
    if (granularity >= current.length) break;
    granularity = Math.min(current.length, granularity * 2);
  }

  let changed = true;
  while (changed && current.length > 1) {
    changed = false;
    for (let i = 0; i < current.length; i += 1) {
      const candidate = [...current.slice(0, i), ...current.slice(i + 1)];
      if (isFailing(candidate)) {
        current = candidate;
        changed = true;
        break;
      }
    }
  }
  return current;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

const SESSION_POOL: readonly (string | undefined)[] = ['s1', 's2', 's3', '', undefined];
const REQUEST_IDS = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', ''] as const;
const PHASES: readonly VoiceSessionPhase[] = [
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
const TRICKY_STRINGS: readonly string[] = [
  '',
  '   ',
  'transport_closed',
  'transport_read_failed',
  'duplicate_ready',
  'target_changed_app',
  'insert_failed',
  '__proto__',
  'constructor',
  'toString',
  '\u202e',
  '\u202espoof\u2066rtl\u2069\u202c',
  '\x1b[31mred\x1b[0m\u009d0;title\x07',
  'line1\nline2\r\t\x00\x1f\x7f',
  '🦊 café naïve 日本語 مرحبا',
  'a'.repeat(512),
];
const EXTREME_FLOATS: readonly number[] = [
  0,
  -0,
  0.25,
  0.75,
  1,
  -1,
  2.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.MAX_SAFE_INTEGER,
];

const ACTION_BUILDERS: Record<ActionKind, (rng: () => number) => FuzzAction> = {
  stt_loading: (rng) => ({ kind: 'stt_loading', sessionId: pick(rng, SESSION_POOL) }),
  stt_ready: (rng) => ({ kind: 'stt_ready', sessionId: pick(rng, SESSION_POOL) }),
  stt_error: (rng) => ({
    kind: 'stt_error',
    reason: pick(rng, TRICKY_STRINGS),
    recoverable: rng() < 0.5,
    sessionId: pick(rng, SESSION_POOL),
  }),
  stt_recovered: (rng) => ({ kind: 'stt_recovered', sessionId: pick(rng, SESSION_POOL) }),
  tool_receipt: (rng) => ({
    kind: 'tool_receipt',
    tool: pick(rng, TRICKY_STRINGS),
    ok: rng() < 0.35,
    code: pick(rng, ['busy', 'timeout', 'runner_unavailable', 'toString', null]),
    requestId: pick(rng, REQUEST_IDS),
  }),
  read_requested: (rng) => ({ kind: 'read_requested', requestId: pick(rng, REQUEST_IDS) }),
  error_typed: (rng) => ({
    kind: 'error_typed',
    code: pick(rng, [
      'read_fetch_cancelled',
      'read_fetch_superseded',
      'read_fetch_failed',
      'read_fetch_custom_9',
      'stt_error',
      'reading_inactive',
      'owner_busy',
    ]),
    requestId: rng() < 0.7 ? pick(rng, REQUEST_IDS) : undefined,
    message: pick(rng, TRICKY_STRINGS),
  }),
  error_legacy: (rng) => ({
    kind: 'error_legacy',
    message: pick(rng, [
      'read_fetch_cancelled: stopped',
      'read_fetch_superseded: replaced',
      'read_fetch_failed: timeout',
      'stt_error: transport_closed',
      'owner_busy: retrying',
      pick(rng, TRICKY_STRINGS),
    ]),
  }),
  reading_progress: (rng) => ({
    kind: 'reading_progress',
    active: rng() < 0.75,
    position: pick(rng, TRICKY_STRINGS),
    wordsRemaining: pick(rng, EXTREME_FLOATS),
    state: pick(rng, ['reading', 'paused', 'finished', '', '\u202e', 'paused\x1b[31m']),
    requestId: rng() < 0.6 ? pick(rng, REQUEST_IDS) : undefined,
  }),
  user_transcript: (rng) => ({ kind: 'user_transcript', text: pick(rng, TRICKY_STRINGS), final: rng() < 0.5 }),
  dictation_partial: (rng) => ({ kind: 'dictation_partial', text: pick(rng, TRICKY_STRINGS) }),
  dictation_inserted: (rng) => ({
    kind: 'dictation_inserted',
    outcome:
      rng() < 0.4
        ? { refused: null }
        : {
            refused: {
              reason: pick(rng, TRICKY_STRINGS),
              expected: pick(rng, TRICKY_STRINGS),
              actual: pick(rng, TRICKY_STRINGS),
            },
          },
  }),
  tool_activity: (rng) => ({
    kind: 'tool_activity',
    activity: pick(rng, TRICKY_STRINGS),
    outcome: pick(rng, ['error', 'success', null]),
    errorOffsetMs: pick(rng, [-500, 0, 1500, 6000, Number.NaN]),
    code: pick(rng, ['busy', 'timeout', 'failed', null, undefined]),
  }),
  session: (rng) => ({ kind: 'session', sessionId: pick(rng, ['s1', 's2', 's3', '', null]) }),
  disconnected: () => ({ kind: 'disconnected' }),
  unknown_notice: (rng) => ({
    kind: 'unknown_notice',
    eventType: pick(rng, ['phase', 'barge_in', 'interrupt', 'cancel', 'noop']),
  }),
  chrome_phase: (rng) => ({
    kind: 'chrome_phase',
    session: pick(rng, PHASES),
    asleep: rng() < 0.3,
    endedReason: pick(rng, ENDED_REASONS),
    errorMessage: rng() < 0.4 ? pick(rng, TRICKY_STRINGS) : null,
  }),
  chrome_levels: (rng) => ({
    kind: 'chrome_levels',
    inputLevel: pick(rng, EXTREME_FLOATS),
    outputLevel: pick(rng, EXTREME_FLOATS),
  }),
  chrome_prefs: (rng) => ({
    kind: 'chrome_prefs',
    reducedMotion: pick(rng, MOTION_MODES),
    prefersReducedMotion: rng() < 0.5,
    inputPcm: rng() < 0.6,
    outputPcm: rng() < 0.6,
  }),
  write_ask: (rng) => ({
    kind: 'write_ask',
    id: `plan-${randInt(rng, 0, 7)}`,
    title: pick(rng, TRICKY_STRINGS),
    words: pick(rng, TRICKY_STRINGS),
    confirmLabel: 'Confirm',
  }),
  write_keep: () => ({ kind: 'write_keep' }),
  write_confirm: () => ({ kind: 'write_confirm' }),
  write_settle: (rng) => ({
    kind: 'write_settle',
    ok: rng() < 0.5,
    words: pick(rng, TRICKY_STRINGS),
    planId: `spoof-${randInt(rng, 0, 7)}`,
    fromRefused: rng() < 0.4,
  }),
  panel_hold: () => ({ kind: 'panel_hold' }),
  panel_release: () => ({ kind: 'panel_release' }),
  panel_expiry: (rng) => ({
    kind: 'panel_expiry',
    expiryOffsetMs: pick(rng, [null, -1000, 0, 2000, 12_000, Number.NaN, Number.POSITIVE_INFINITY]),
  }),
  tick: (rng) => ({
    kind: 'tick',
    deltaMs: pick(rng, [-200, 0, 250, 1500, WIRE_NOTICE_HOLD_MS, WIRE_NOTICE_HOLD_MS + 100]),
  }),
};

function generateBargeInBurst(rng: () => number): FuzzAction[] {
  const req = pick(rng, REQUEST_IDS);
  return [
    { kind: 'chrome_phase', session: 'speaking', asleep: false, endedReason: null, errorMessage: null },
    { kind: 'read_requested', requestId: req },
    { kind: 'chrome_phase', session: 'interrupted', asleep: false, endedReason: null, errorMessage: null },
    { kind: 'error_typed', code: 'read_fetch_superseded', requestId: req, message: 'superseded' },
    { kind: 'error_typed', code: 'read_fetch_cancelled', requestId: req, message: 'cancelled' },
    { kind: 'reading_progress', active: false, position: '', wordsRemaining: 0, state: 'stopped', requestId: req },
    { kind: 'chrome_phase', session: 'idle', asleep: false, endedReason: 'cancelled', errorMessage: null },
  ];
}

function generateSeededTrace(seed: number, length: number): FuzzAction[] {
  const rng = createMulberry32(seed);
  const trace: FuzzAction[] = [];
  while (trace.length < length) {
    if (rng() < 0.08 && trace.length + 7 <= length) {
      trace.push(...generateBargeInBurst(rng));
      continue;
    }
    trace.push(ACTION_BUILDERS[pick(rng, WIRE_ACTION_ALPHABET)](rng));
  }
  return trace;
}

function findNonFiniteNumber(value: unknown, path = '$'): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? null : `non-finite number at ${path}: ${value}`;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findNonFiniteNumber(value[i], `${path}[${i}]`);
      if (hit !== null) return hit;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const hit = findNonFiniteNumber(v, `${path}.${k}`);
      if (hit !== null) return hit;
    }
  }
  return null;
}

function findUnsafeRenderedString(snap: ViewModelSnapshot): string | null {
  const fields: readonly [string, string | null | undefined][] = [
    ['reading.sttBanner', snap.reading.sttBanner],
    ['reading.micReason', snap.reading.micReason],
    ['reading.door.tool', snap.reading.door?.tool],
    ['reading.door.word', snap.reading.door?.word],
    ['reading.read', snap.reading.read],
    ['reading.position.line', snap.reading.position?.line],
    ['reading.position.state', snap.reading.position?.state],
    ['reading.waking', snap.reading.waking],
    ['lastDictation', snap.lastDictation],
    ['lastToolDoor.tool', snap.lastToolDoor?.tool],
    ['lastToolDoor.word', snap.lastToolDoor?.word],
  ];
  for (const [name, text] of fields) {
    if (typeof text === 'string' && hasUnsafeControl(text)) return `unsafe control in ${name}`;
  }
  for (const row of snap.chromeRows) {
    if (hasUnsafeControl(row.value)) return `unsafe control in chromeRows.${row.id}`;
  }
  return null;
}

function isUnitLevel(n: number): boolean {
  return Number.isFinite(n) && n >= 0 && n <= 1 && !Object.is(n, -0);
}

function checkChromeInvariants(snap: ViewModelSnapshot): string | null {
  if (snap.chromeRows.length !== 10) return `chromeRows length ${snap.chromeRows.length}`;
  if (!isUnitLevel(snap.chrome.inputLevel)) return `invalid inputLevel ${snap.chrome.inputLevel}`;
  if (!isUnitLevel(snap.chrome.outputLevel)) return `invalid outputLevel ${snap.chrome.outputLevel}`;
  if (!isUnitLevel(snap.chrome.effectiveLevel)) return `invalid effectiveLevel ${snap.chrome.effectiveLevel}`;
  if (
    snap.chrome.reducedMotionActive &&
    (snap.chrome.inputLevel !== 0 || snap.chrome.outputLevel !== 0 || snap.chrome.effectiveLevel !== 0)
  ) {
    return 'non-zero level under reducedMotionActive';
  }
  const live = snap.chrome.session !== 'idle' && snap.chrome.session !== 'error';
  if (live && snap.chrome.endedReason !== null) return 'live session carried endedReason';
  return null;
}

function checkNoticeInvariants(snap: ViewModelSnapshot): string | null {
  const own = snap.notices.ownReads ?? [];
  if (own.length > OWN_READS_KEPT) return `ownReads exceeded bound: ${own.length}`;
  if (new Set(own).size !== own.length) return 'duplicate ownReads entry';
  if (snap.reading.read !== null && snap.reading.position !== null) return 'read and position shown together';
  if (snap.reading.waking !== null && snap.reading.waking !== undefined && snap.reading.waking !== STT_WAKING_WORDS) {
    return `unexpected waking copy: ${snap.reading.waking}`;
  }
  if (snap.reading.position) {
    if (snap.reading.position.state.length === 0) return 'empty reading position state';
    if (snap.reading.position.wordsRemaining < 0) return 'negative wordsRemaining';
  }
  return null;
}

function checkSnapshotInvariants(snap: ViewModelSnapshot): string | null {
  const nonFinite = findNonFiniteNumber(snap);
  if (nonFinite !== null) return nonFinite;
  const unsafeStr = findUnsafeRenderedString(snap);
  if (unsafeStr !== null) return unsafeStr;
  const noticeErr = checkNoticeInvariants(snap);
  if (noticeErr !== null) return noticeErr;
  const chromeErr = checkChromeInvariants(snap);
  if (chromeErr !== null) return chromeErr;
  if (snap.writeOpen !== (snap.writeStep.kind !== 'sending')) return 'writeOpen disagrees with writeStep.kind';
  if (snap.panelHold.held && snap.panelDelay !== null) return 'held panel scheduled expiry delay';
  if (!snap.panelHold.held && snap.panelDelay !== null && snap.panelDelay < 0) return 'negative panel delay';
  if (canonicalJson(snap).length >= 32_768) return 'unbounded snapshot serialization size';
  return null;
}

describe('Scout-style voice-ui view-model state-hash fuzzer & trace shrinker', () => {
  test('canonicalJson, stateHash, and diffSnapshots are deterministic and drift-sensitive', () => {
    const a = { b: 2, a: [1, { y: true, x: -0 }], dropped: undefined };
    const b = { a: [1, { x: 0, y: true }], b: 2 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(stateHash(a)).toBe(stateHash(b));
    expect(stateHash(a)).toMatch(/^[0-9a-f]{16}$/);

    const base = snapshotOf(initialViewModelState());
    const drifted = snapshotOf(
      applyAction(initialViewModelState(), {
        kind: 'stt_error',
        reason: 'transport_closed',
        recoverable: true,
        sessionId: 's1',
      }),
    );
    expect(stateHash(drifted)).not.toBe(stateHash(base));
    expect(diffSnapshots(base, base)).toEqual([]);
    const diffs = diffSnapshots(base, drifted);
    expect(diffs).toContain('reading.sttBanner');
    expect(diffs).toContain('reading.micReason');
  });

  test('shrinkTrace delta-debugs synthetic 1-step and 2-step failing traces to minimal reproductions', () => {
    const noisy1 = generateSeededTrace(0x5c01, 40);
    const trigger1: FuzzAction = { kind: 'stt_error', reason: 'unique_boom', recoverable: true, sessionId: 's-boom' };
    noisy1.splice(23, 0, trigger1);
    const shrunk1 = shrinkTrace(noisy1, (cand) =>
      replayTrace(cand).stepSnapshots.some((snap) => snap.notices.sttFault?.reason === 'unique_boom'),
    );
    expect(shrunk1).toEqual([trigger1]);

    const noisy2 = generateSeededTrace(0x5c02, 42).filter((a) => !a.kind.startsWith('write_'));
    const ask: FuzzAction = { kind: 'write_ask', id: 'p-min', title: 'T', words: 'W', confirmLabel: 'Go' };
    const confirm: FuzzAction = { kind: 'write_confirm' };
    noisy2.splice(9, 0, ask);
    noisy2.splice(31, 0, confirm);
    const shrunk2 = shrinkTrace(noisy2, (cand) =>
      replayTrace(cand).stepSnapshots.some((snap) => snap.writeStep.kind === 'sending' && snap.writeStep.plan.id === 'p-min'),
    );
    expect(shrunk2).toEqual([ask, confirm]);

    const excluded = new Set<ActionKind>([
      'stt_error',
      'stt_recovered',
      'user_transcript',
      'dictation_partial',
      'session',
      'error_typed',
      'error_legacy',
      'read_requested',
      'disconnected',
    ]);
    const noisy3: FuzzAction[] = generateSeededTrace(0x5c03, 32).filter((a) => !excluded.has(a.kind));
    const fault: FuzzAction = { kind: 'stt_error', reason: 'transport_closed', recoverable: true, sessionId: 's-race' };
    const cancel: FuzzAction = { kind: 'error_typed', code: 'read_fetch_cancelled', message: 'cancelled' };
    noisy3.splice(Math.min(4, noisy3.length), 0, fault);
    noisy3.splice(Math.min(12, noisy3.length), 0, cancel);
    const shrunk3 = shrinkTrace(noisy3, (cand) =>
      replayTrace(cand).stepSnapshots.some((snap) => snap.reading.sttBanner !== null && snap.reading.read === 'Read cancelled.'),
    );
    expect(shrunk3).toEqual([fault, cancel]);

    expect(shrinkTrace([ask], () => false)).toEqual([ask]);
    expect(shrinkTrace([ask, confirm], () => true)).toEqual([]);
  });

  test('450 seeded mulberry32 traces preserve all invariants, determinism, and wide state-graph coverage', () => {
    const TRACE_COUNT = 450;
    const STEPS_PER_TRACE = 28;
    const visitedFullHashes = new Set<string>();
    const visitedNoticeHashes = new Set<string>();
    const visitedChromeHashes = new Set<string>();
    const exercisedKinds = new Set<ActionKind>();

    for (let run = 0; run < TRACE_COUNT; run += 1) {
      const trace = generateSeededTrace(0x5a50_1d00 + run, STEPS_PER_TRACE);
      for (const action of trace) exercisedKinds.add(action.kind);

      const first = replayTrace(trace);
      const second = replayTrace(trace);
      expect(second.finalHash).toBe(first.finalHash);
      expect(second.stepHashes).toEqual(first.stepHashes);

      for (let i = 0; i < first.stepSnapshots.length; i += 1) {
        const snap = first.stepSnapshots[i]!;
        const violation = checkSnapshotInvariants(snap);
        if (violation !== null) {
          const minimal = shrinkTrace(trace.slice(0, i + 1), (cand) =>
            replayTrace(cand).stepSnapshots.some((s) => checkSnapshotInvariants(s) !== null),
          );
          throw new Error(`Invariant failed on run ${run} step ${i}: ${violation}; shrunk=${JSON.stringify(minimal)}`);
        }
        visitedFullHashes.add(first.stepHashes[i]!);
        visitedNoticeHashes.add(stateHash(snap.reading));
        visitedChromeHashes.add(stateHash(snap.chrome));
      }
    }

    expect(exercisedKinds.size).toBe(WIRE_ACTION_ALPHABET.length);
    expect(visitedFullHashes.size).toBeGreaterThan(2_000);
    expect(visitedNoticeHashes.size).toBeGreaterThan(250);
    expect(visitedChromeHashes.size).toBeGreaterThan(150);
  }, 60_000);

  test('shrunk regressions: empty session_id on stt_ready clears loading and control-only reading state stays non-empty', () => {
    const emptySessionReady: FuzzAction[] = [
      { kind: 'stt_loading', sessionId: 's1' },
      { kind: 'stt_ready', sessionId: '' },
    ];
    expect(replayTrace(emptySessionReady).snapshot.reading.waking).toBeNull();

    const bidiOnlyState: FuzzAction[] = [
      { kind: 'reading_progress', active: true, position: 'Chapter 1', wordsRemaining: 42, state: '\u202e' },
    ];
    const snap = replayTrace(bidiOnlyState).snapshot;
    expect(snap.reading.position?.state).toBe('reading');
    expect(hasUnsafeControl(snap.reading.position?.line ?? '')).toBe(false);
  });
});
