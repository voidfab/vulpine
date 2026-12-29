/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { Effect, Result } from 'effect';
import { type Bytes, type DoorPins } from '@voidfab/vulpine-voice-client/reach/doorWire';
import type { DoorRecord } from '@voidfab/vulpine-voice-client/reach/door';
import { agentAvatarPath, agentWorkspaceIdsFrom, OPERATOR_PERSONA, operatorPortraitFace } from './catalogPaths';
import { MicrophoneStartCoordinator } from './microphoneStartCoordinator';
import { SHOWCASE_SERVED, VIGIL_PAGES } from './pages';
import {
  MIC_BLOCKED,
  MIC_GONE,
  MIC_MISSING,
  NO_LINK,
  NO_MIC_API,
  micFaultFrom,
  micFaultOnDeviceChange,
  micFaultOnPermission,
  micRetryable,
  microphoneApiFault,
  noLinkLine,
  talkBlocked,
} from './session/actionGate';
import {
  answersAvatarSend,
  avatarRefusedStatus,
  avatarSendName,
  isAvatarAnswerError,
} from './session/avatarSend';
import { classifyCueEvent, cueDiagnosticData, reduceCueNotice, type CueNotice } from './session/cueNotices';
import {
  moodFromChip,
  noticeAfterTap,
  noticeFromChip,
  reduceVigilNotice,
  vigilPhaseFromPresence,
  vigilRefusal,
  type VigilNotice,
} from './session/gatewaySignals';
import { loadMicChoice, MAX_INPUT_CHANNEL, micChoiceDefaults, micStreamerOptions, resolveMicDevice } from './session/micChoice';
import { observeParam, observerDeclaration, reduceObserved } from './session/observeSession';
import {
  acceptRenewedPins,
  canAttemptRenewal,
  createDoorPinRenewalCoordinator,
  DoorVoiceBridge,
  evaluatePinRenewal,
  OPUS_LOOKAHEAD_SAMPLES,
  parsePinsFileSync,
  pinsFileToWire,
  ReplyLookaheadTrimmer,
  selectVigilVoiceTransport,
  VOICE_FRAME_SAMPLES,
  type DoorVoiceSessionLike,
} from './session/reachDoorRenewal';
import { persistReplyNotice, REPLY_NOTICE_TAG, storedReplyNotice } from './session/replyNotice';
import {
  classifyWebPushCapability,
  createReplyNoticeCoordinator,
  evaluateRoomLineAlert,
  FIXED_REPLY_NOTICE_TEXT,
} from './session/replyNoticeRound2';
import { motionPlanParam, roomLabel, roomParam } from './session/sessionChoices';
import { SessionWakeLock, type WakeLockSentinelLike } from './session/useSessionWakeLock';
import type { TranscriptLine } from './session/useVigilSession';
import {
  observeSwitchOf,
  persistClipRoute,
  persistVigilSetting,
  portraitSettingOf,
  readVigilSettings,
  searchWithSetting,
  SETTING_KEYS,
  storedClipRoute,
  storedObserve,
  type SettingsStorage,
} from './settings';
import { applyVigilMicrophoneStartSettlement, runVigilMicrophoneStart, type VigilMicrophoneUiState } from './vigilCaptureStart';
import { gatewayEnv, vigilEnv } from './vigilEnv';
import {
  bindVigilPhysicalPlayback,
  resetVigilOutputOnDisconnect,
  type VigilPhysicalPlaybackPlayer,
} from './vigilPlaybackAuthority';
import { vigilPortraitActivity, vigilVoiceChrome } from './voiceChrome';
import {
  registerVigilWebMcpTools,
  type ModelContextLike,
  type ModelContextTool,
  type VigilWebMcpClient,
} from './webmcp/vigilTools';

const TRIALS = 256;
const PROTO_KEYS = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'] as const;
const ADVERSARIAL_NUMS = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -0,
  0,
  -1,
  1,
  Number.MIN_VALUE,
  Number.MAX_SAFE_INTEGER,
  -Number.MAX_SAFE_INTEGER,
  1e308,
  -1e308,
] as const;

interface SeededRng {
  nextU32(): number;
  nextFloat(): number;
  pick<T>(items: readonly T[]): T;
  num(): number;
  str(maxLen: number): string;
}

function mulberry32(seed: number): SeededRng {
  let state = seed >>> 0;
  const nextU32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const nextFloat = (): number => nextU32() / 0x1_0000_0000;
  const pick = <T,>(items: readonly T[]): T => items[nextU32() % items.length]!;
  const num = (): number => {
    const mode = nextU32() % 5;
    if (mode === 0) return pick(ADVERSARIAL_NUMS);
    if (mode === 1) return (nextFloat() - 0.5) * 4;
    if (mode === 2) return (nextFloat() - 0.5) * 10_000;
    if (mode === 3) return nextFloat() * 1e9;
    return -nextFloat() * 1e6;
  };
  const str = (maxLen: number): string => {
    const alphabet = 'abcXYZ012_-./:\\<>&"\' \t\r\n\u0000\u007f%';
    const len = nextU32() % (maxLen + 1);
    let out = '';
    for (let i = 0; i < len; i += 1) out += alphabet[nextU32() % alphabet.length];
    return out;
  };
  return { nextU32, nextFloat, pick, num, str };
}

function hasAsciiControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function filledBytes(byte: number, length: number): Bytes {
  return new Uint8Array(length).fill(byte);
}

function makeDoorRecord(gateway: Bytes, pins: DoorPins['pins'], port = 28844): DoorRecord {
  return {
    label: 'laptop',
    pins: { gateway, port, pins },
    hosts: ['localhost'],
    rtcPort: 28845,
    passkey: null,
    relay: null,
  };
}

function makeMemoryStorage(initial?: Iterable<readonly [string, string]>): SettingsStorage & { data: Map<string, string> } {
  const data = new Map<string, string>(initial);
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

function makeThrowingStorage(): SettingsStorage {
  return {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
}

interface RecordedToolCall {
  method: string;
  args: readonly unknown[];
}

function makeMockWebMcpClient(): { client: VigilWebMcpClient; calls: RecordedToolCall[] } {
  const calls: RecordedToolCall[] = [];
  const client: VigilWebMcpClient = {
    sendUtterance(text, options) {
      calls.push({ method: 'sendUtterance', args: [text, options] });
      return true;
    },
    speakText(text, room) {
      calls.push({ method: 'speakText', args: [text, room] });
      return true;
    },
    startRead(source) {
      calls.push({ method: 'startRead', args: [source] });
      return true;
    },
    readingControl(action, requestId) {
      calls.push({ method: 'readingControl', args: [action, requestId] });
      return true;
    },
    interrupt() {
      calls.push({ method: 'interrupt', args: [] });
      return true;
    },
    requestState() {
      calls.push({ method: 'requestState', args: [] });
      return true;
    },
    newSession() {
      calls.push({ method: 'newSession', args: [] });
      return true;
    },
  };
  return { client, calls };
}

function makeFakeModelContext(): { modelContext: ModelContextLike; tools: Map<string, ModelContextTool> } {
  const tools = new Map<string, ModelContextTool>();
  const modelContext: ModelContextLike = {
    registerTool(tool) {
      tools.set(tool.name, tool);
      return Promise.resolve();
    },
  };
  return { modelContext, tools };
}

describe('formal invariants: catalogPaths path-traversal resistance', () => {
  test('agentWorkspaceIdsFrom and agentAvatarPath reject traversal, dotfiles, parked dirs, backslashes, and control bytes', () => {
    const rng = mulberry32(0xf670_0001);
    const badSegments = ['..', '.', '.git', '.env', '_parked', '_hidden', 'a..b', 'a\\b', 'a\u0000b', 'a\nb', 'foo\x7fbar'];
    for (const seg of badSegments) {
      expect(agentWorkspaceIdsFrom([`../../../../catalog/agents/${seg}/SYSTEM.md`]).size).toBe(0);
      expect(agentAvatarPath(`../../../../catalog/agents/${seg}/assets/avatar/norm/frame.png`)).toBeUndefined();
      if (!seg.startsWith('_')) {
        expect(agentAvatarPath(`../../../../catalog/agents/operator/assets/avatar/${seg}/frame.png`)).toBeUndefined();
        expect(agentAvatarPath(`../../../../catalog/agents/operator/assets/avatar/norm/${seg}.png`)).toBeUndefined();
      }
    }
    expect(agentAvatarPath('../../../../catalog/agents/operator/assets/avatar/norm/.png')).toBeUndefined();
    expect(agentAvatarPath('../../../../catalog/agents/operator/assets/avatar/norm/..png')).toBeUndefined();
    expect(agentWorkspaceIdsFrom(['bad\u0000/catalog/agents/operator/SYSTEM.md']).size).toBe(0);
    expect(agentWorkspaceIdsFrom(['..\\catalog/agents/operator/SYSTEM.md']).size).toBe(0);

    for (let i = 0; i < TRIALS; i += 1) {
      const a = rng.str(16);
      const b = rng.str(16);
      const f = rng.str(16);
      const ws = agentWorkspaceIdsFrom([`../../../../catalog/agents/${a}/SYSTEM.md`]);
      for (const id of ws) {
        expect(id).not.toBe('.');
        expect(id).not.toBe('..');
        expect(id.startsWith('.')).toBe(false);
        expect(id.startsWith('_')).toBe(false);
        expect(id.includes('..')).toBe(false);
        expect(id.includes('\\')).toBe(false);
        expect(hasAsciiControl(id)).toBe(false);
      }
      const av = agentAvatarPath(`../../../../catalog/agents/${a}/assets/avatar/${b}/${f}.png`);
      if (av) {
        for (const seg of [av.characterId, av.avatarId]) {
          expect(seg.length).toBeGreaterThan(0);
          expect(seg.startsWith('.')).toBe(false);
          expect(seg.includes('..')).toBe(false);
          expect(seg.includes('\\')).toBe(false);
          expect(hasAsciiControl(seg)).toBe(false);
        }
        expect(av.characterId.startsWith('_')).toBe(false);
      }
    }

    const fallback = operatorPortraitFace(new Map(), '/placeholder.svg');
    expect(fallback).toEqual({ base: '/placeholder.svg', mouth1: '/placeholder.svg', mouth2: '/placeholder.svg' });
    expect(OPERATOR_PERSONA).toBe('vulpi-operator');
    expect(SHOWCASE_SERVED).toBe(true);
    expect(Object.keys(VIGIL_PAGES).sort()).toEqual(['door', 'index', 'showcase']);
  });
});

describe('formal invariants: URL/origin sanitization, settings & storage corruption resilience', () => {
  test('settings, roomLabel, observeSession, micChoice & vigilEnv survive corrupted storage, dangerous schemes, and adversarial inputs', () => {
    const rng = mulberry32(0xf670_0002);
    const throwing = makeThrowingStorage();
    const badSchemes = [
      'javascript:alert(1)',
      'data:text/html,<script>1</script>',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'blob:https://example.test/id',
    ];

    expect(storedClipRoute(throwing)).toBe(false);
    expect(() => persistClipRoute(throwing, true)).not.toThrow();

    const nullProtoVal: unknown = Object.create(null);
    const nullProtoEnv = { VITE_VULPINE_VIGIL_AUTO_MIC: nullProtoVal };
    expect(vigilEnv(nullProtoEnv, 'AUTO_MIC')).toBeUndefined();
    expect(gatewayEnv({ VITE_VULPINE_GATEWAY_URL: nullProtoVal }, 'URL')).toBeUndefined();

    for (let i = 0; i < TRIALS; i += 1) {
      const corrupt = rng.pick([
        '{broken',
        'null',
        '[]',
        '42',
        '"str"',
        JSON.stringify({ kind: rng.str(12), folder: rng.pick(badSchemes), model: rng.pick(badSchemes) }),
        JSON.stringify({ ms: rng.num() }),
        JSON.stringify({ on: true, sessionId: rng.str(90) }),
        JSON.stringify({ room: rng.str(60) }),
        JSON.stringify({ placement: rng.str(12), look: rng.str(12) }),
      ]);
      const storage = makeMemoryStorage(
        Object.values(SETTING_KEYS).map((k) => [k, corrupt] as const),
      );
      const settings = readVigilSettings({
        env: {},
        search: `?room=${encodeURIComponent(rng.str(50))}&observe=${encodeURIComponent(rng.str(80))}&roamAfter=${encodeURIComponent(String(rng.num()))}`,
        origin: 'https://vigil.example.test',
        storage: i % 7 === 0 ? throwing : storage,
      });

      expect(Number.isFinite(settings.roamAfterMs)).toBe(true);
      expect(settings.roamAfterMs).toBeGreaterThanOrEqual(0);
      expect(settings.roamAfterMs).toBeLessThanOrEqual(3_600_000);
      if (settings.room !== '') {
        expect(settings.room.length).toBeLessThanOrEqual(40);
        expect(/^[a-z0-9][a-z0-9_-]*$/.test(settings.room)).toBe(true);
      }

      const roomQuery = searchWithSetting('', 'room', { ...settings, room: rng.pick(['../etc', 'http://x', 'bad\r\nroom', 'kitchen']) });
      const writtenRoom = new URLSearchParams(roomQuery).get('room');
      if (writtenRoom !== null) {
        expect(roomLabel(writtenRoom)).toBe(writtenRoom);
      }
      expect(searchWithSetting('', 'roamAfterMs', { ...settings, roamAfterMs: rng.num() })).not.toContain('NaN');

      const scheme = rng.pick(badSchemes);
      expect(portraitSettingOf({ kind: 'clip', folder: scheme, model: '/live2d' }, 'https://vigil.example.test')).toBe('refused');
      expect(portraitSettingOf({ kind: 'live2d', folder: '/clips', model: scheme }, 'https://vigil.example.test')).toBe('refused');

      expect(() =>
        persistVigilSetting('effect', settings, {
          storage: throwing,
          location: { pathname: '/', search: '?a=1', hash: '' },
          history: {
            replaceState: () => {
              throw new Error('SecurityError');
            },
          },
        }),
      ).not.toThrow();

      const obs = observeParam(`?observe=${encodeURIComponent(rng.str(90))}`);
      if (typeof obs === 'string') {
        expect(obs.length).toBeGreaterThan(0);
        expect(obs.length).toBeLessThanOrEqual(64);
        expect(hasAsciiControl(obs)).toBe(false);
      }
      const storedObs = storedObserve(storage);
      expect(storedObs.sessionId.length).toBeLessThanOrEqual(64);
      expect(hasAsciiControl(storedObs.sessionId)).toBe(false);
      const sw = observeSwitchOf({ on: true, sessionId: rng.str(90) });
      if (typeof sw === 'string') {
        expect(sw.length).toBeLessThanOrEqual(64);
        expect(hasAsciiControl(sw)).toBe(false);
      }
      expect(Object.keys(observerDeclaration(sw))).toEqual(sw === null ? [] : ['kind', 'role', 'audio']);

      const defaults = micChoiceDefaults({ VITE_VULPINE_VIGIL_MIC_CHANNEL: String(rng.num()) });
      const loaded = loadMicChoice(storage, defaults);
      const opts = micStreamerOptions({ ...loaded, inputChannel: rng.num() }, [
        { deviceId: 'mic-1', label: 'Studio Mic', kind: 'audioinput' },
      ]);
      expect(Number.isInteger(opts.inputChannel)).toBe(true);
      expect(opts.inputChannel).toBeGreaterThanOrEqual(1);
      expect(opts.inputChannel).toBeLessThanOrEqual(MAX_INPUT_CHANNEL);
      expect(typeof resolveMicDevice(loaded, [])).toBe('string');

      expect([true, false, null]).toContain(motionPlanParam(`?motionPlan=${encodeURIComponent(rng.str(12))}`));
      const rp = roomParam(`?room=${encodeURIComponent(rng.str(50))}`);
      if (rp !== null && rp !== '') expect(/^[a-z0-9][a-z0-9_-]*$/.test(rp)).toBe(true);
    }

    let observedLines: TranscriptLine[] = [];
    for (let i = 0; i < 600; i += 1) {
      observedLines = reduceObserved(
        observedLines,
        { type: 'user_transcript', sessionId: 's1', text: `line-${i}`, final: true },
        '00:00',
        (c) => c,
      );
      expect(observedLines.length).toBeLessThanOrEqual(500);
    }
  });
});

describe('formal invariants: actionGate authority & fail-closed permission transitions', () => {
  test('link always takes precedence, unknown permission states never lift MIC_BLOCKED, and noLinkLine is well-formed', () => {
    const rng = mulberry32(0xf670_0003);
    const faults = ['', MIC_BLOCKED, MIC_MISSING, MIC_GONE, NO_MIC_API] as const;

    for (let i = 0; i < TRIALS; i += 1) {
      const fault = rng.pick(faults);
      const connected = rng.nextU32() % 2 === 0;
      const blocked = talkBlocked(connected, fault);
      if (!connected) expect(blocked).toBe(NO_LINK);
      else expect(blocked).toBe(fault);

      const unknownState = rng.pick(['', 'unknown', 'revoked', 'error', rng.str(10)]);
      if (unknownState !== 'granted' && unknownState !== 'prompt' && unknownState !== 'denied') {
        expect(micFaultOnPermission(unknownState, MIC_BLOCKED)).toBe(MIC_BLOCKED);
      }
      expect(micFaultOnPermission('denied', fault)).toBe(MIC_BLOCKED);
      expect(micFaultOnPermission('granted', MIC_BLOCKED)).toBe('');
      expect(micFaultOnPermission('prompt', MIC_BLOCKED)).toBe('');

      expect(micFaultOnDeviceChange(MIC_BLOCKED)).toBe(MIC_BLOCKED);
      expect(micFaultOnDeviceChange(NO_MIC_API)).toBe(NO_MIC_API);
      expect(micFaultOnDeviceChange(MIC_MISSING)).toBe('');
      expect(micFaultOnDeviceChange(MIC_GONE)).toBe('');

      expect(micRetryable(fault)).toBe(fault !== '' && fault !== NO_MIC_API);

      const line = noLinkLine(rng.pick(['', '   ', 'call', 'interrupt', rng.str(16)]));
      expect(line.startsWith(`${NO_LINK} `)).toBe(true);
      expect(line.endsWith(' not sent.')).toBe(true);
      expect(line.includes('  ')).toBe(false);
    }

    expect(micFaultFrom('NotAllowedError')).toBe(MIC_BLOCKED);
    expect(micFaultFrom('SecurityError')).toBe(MIC_BLOCKED);
    expect(micFaultFrom('NotFoundError')).toBe(MIC_MISSING);
    expect(micFaultFrom('OverconstrainedError')).toBe(MIC_GONE);
    expect(microphoneApiFault(undefined)).toBe(NO_MIC_API);
    expect(microphoneApiFault({ getUserMedia: () => null })).toBe('');
  });
});

describe('formal invariants: reachDoorRenewal bounds, pin-set bijection & coordinator reset fencing', () => {
  test('parsePinsFileSync rejects extra row fields, acceptRenewedPins uses true multiset+expiry equality, and non-finite clocks fail closed', async () => {
    const rng = mulberry32(0xf670_0004);
    const gateway = filledBytes(0x42, 32);
    const sig = filledBytes(0x99, 64);
    const baseTime = 1_800_000_000;

    const validWire = pinsFileToWire(
      {
        gateway,
        port: 28844,
        pins: [{ sha256: filledBytes(0x11, 32), notAfter: baseTime + 1000 }],
      },
      sig,
    );
    expect(() =>
      parsePinsFileSync({
        ...validWire,
        pins: [{ ...validWire.pins[0]!, unexpected: 'evil' }],
      }),
    ).toThrow();

    const h1 = filledBytes(0xaa, 32);
    const h2 = filledBytes(0xbb, 32);
    const recDup = makeDoorRecord(gateway, [
      { sha256: h1, notAfter: baseTime + 20_000 },
      { sha256: h1, notAfter: baseTime + 20_000 },
    ]);
    const wireDistinct = pinsFileToWire(
      {
        gateway,
        port: 28844,
        pins: [
          { sha256: h1, notAfter: baseTime + 20_000 },
          { sha256: h2, notAfter: baseTime + 20_000 },
        ],
      },
      sig,
    );
    const alwaysValidVerifier = async () => true;
    const distinctRes = await Effect.runPromise(
      acceptRenewedPins(recDup, wireDistinct, { nowSeconds: baseTime, verifier: alwaysValidVerifier }),
    );
    expect(distinctRes.renewed).toBe(true);

    const recOldExpiry = makeDoorRecord(gateway, [
      { sha256: h1, notAfter: baseTime + 5_000 },
      { sha256: h2, notAfter: baseTime + 20_000 },
    ]);
    const wireUpdatedExpiry = pinsFileToWire(
      {
        gateway,
        port: 28844,
        pins: [
          { sha256: h1, notAfter: baseTime + 15_000 },
          { sha256: h2, notAfter: baseTime + 20_000 },
        ],
      },
      sig,
    );
    const updatedRes = await Effect.runPromise(
      acceptRenewedPins(recOldExpiry, wireUpdatedExpiry, { nowSeconds: baseTime, verifier: alwaysValidVerifier }),
    );
    expect(updatedRes.renewed).toBe(true);

    for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const assess = evaluatePinRenewal(recOldExpiry, badNow);
      expect(assess.status).toBe('expired');
      expect(assess.requiresManualLink).toBe(true);
      expect(Number.isFinite(assess.secondsRemaining)).toBe(true);
      expect(assess.secondsRemaining).toBe(0);

      const exit = await Effect.runPromise(
        Effect.result(acceptRenewedPins(recOldExpiry, wireUpdatedExpiry, { nowSeconds: badNow, verifier: alwaysValidVerifier })),
      );
      expect(Result.isFailure(exit)).toBe(true);
    }

    const trimmer = new ReplyLookaheadTrimmer();
    for (let i = 0; i < TRIALS; i += 1) {
      const nowSec = rng.num();
      const assess = evaluatePinRenewal(recOldExpiry, nowSec, {
        leadSeconds: rng.num(),
        urgentLeadSeconds: rng.num(),
      });
      expect(Number.isFinite(assess.secondsRemaining)).toBe(true);
      expect(assess.secondsRemaining).toBeGreaterThanOrEqual(0);
      expect(['unpaired', 'fresh', 'due', 'urgent', 'expired']).toContain(assess.status);

      const allowed = canAttemptRenewal(rng.nextU32() % 4 === 0 ? null : rng.num(), rng.num(), rng.num());
      expect(typeof allowed).toBe('boolean');

      const plan = selectVigilVoiceTransport({
        isSecureContext: rng.nextU32() % 2 === 0,
        hasDoorTransport: rng.nextU32() % 2 === 0,
        hasNativeOpus: rng.nextU32() % 2 === 0,
        hasWasmOpus: rng.nextU32() % 2 === 0,
        isPaired: rng.nextU32() % 2 === 0,
        pinsValid: rng.nextU32() % 2 === 0,
        preferDoor: rng.nextU32() % 2 === 0,
        hasWebSocketFallback: rng.nextU32() % 2 === 0,
      });
      if (!plan.canUseDoor) expect(plan.transport).not.toBe('door_opus');

      const out = trimmer.trim(rng.nextU32() % 4, new Float32Array(rng.nextU32() % 256));
      expect(out.length).toBeGreaterThanOrEqual(0);
    }

    let resolveFetch!: (val: unknown) => void;
    let persisted = 0;
    const coord = createDoorPinRenewalCoordinator({
      readRecord: async () => makeDoorRecord(gateway, [{ sha256: h1, notAfter: baseTime + 100 }]),
      fetchPins: () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      persistRecord: async () => {
        persisted += 1;
      },
      verifier: alwaysValidVerifier,
      nowSeconds: () => baseTime,
      nowMs: () => 50_000,
    });
    const pending = coord.checkAndRenew(true);
    await Promise.resolve();
    coord.reset();
    resolveFetch(wireDistinct);
    const snap = await pending;
    expect(persisted).toBe(0);
    expect(snap.phase).toBe('idle');
    expect(snap.renewalCount).toBe(0);

    const session: DoorVoiceSessionLike = {
      accept: { media: 'datagram', epoch: 0, uplinkKbps: 24, replyKbps: 32 },
      via: 'webtransport',
      relayed: false,
      sendControl: async () => undefined,
      sendMedia: async () => undefined,
      close: () => undefined,
    };
    const bridge = new DoorVoiceBridge(
      session,
      { encodeFrame: () => undefined, close: () => undefined },
      { decodePacket: () => undefined, close: () => undefined },
    );
    expect(() => bridge.handleControlText('{malformed')).not.toThrow();
    expect(() => bridge.handleControlText('null')).not.toThrow();
    await expect(bridge.sendMicPcmFrame(new Int16Array(VOICE_FRAME_SAMPLES - 1))).rejects.toThrow();
    expect(OPUS_LOOKAHEAD_SAMPLES).toBe(156);
  });
});

describe('formal invariants: replyNotice, cueNotices, gatewaySignals & avatarSend safety', () => {
  test('replyNoticeRound2 blocks spoofed .localhost origins, rejects whitespace endpoints, and fences async coordinator races', async () => {
    const rng = mulberry32(0xf670_0005);
    const spoofedLocalhosts = ['.localhost', 'evil..localhost', '-bad.localhost', 'bad-.localhost', 'a/b.localhost', 'a\r\n.localhost', 'evil.localhost.'];
    for (const host of spoofedLocalhosts) {
      const cap = classifyWebPushCapability({
        protocol: 'http:',
        hostname: host,
        userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
        hasServiceWorker: true,
        hasPushManager: true,
        hasNotification: true,
        notificationPermission: 'granted',
      });
      expect(cap.secureContext).toBe(false);
      expect(cap.status).toBe('insecure');
    }

    for (const validHost of ['localhost', '127.0.0.1', '[::1]', 'sub.localhost', 'a-1.b-2.localhost']) {
      const cap = classifyWebPushCapability({
        protocol: 'http:',
        hostname: validHost,
        userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
        hasServiceWorker: true,
        hasPushManager: true,
        hasNotification: true,
        notificationPermission: 'granted',
      });
      expect(cap.secureContext).toBe(true);
      expect(cap.status).toBe('supported');
    }

    expect(
      evaluateRoomLineAlert({
        replyNoticeOn: true,
        state: 'on',
        endpoint: '   \t  ',
        linkConnected: false,
        pageVisible: false,
      }).eligible,
    ).toBe(false);

    const throwing = makeThrowingStorage();
    expect(storedReplyNotice(throwing)).toBe(false);
    expect(persistReplyNotice(throwing, true)).toBe('Error');

    let resolveRehydrate!: (v: { endpoint: string } | null) => void;
    const store1 = makeMemoryStorage([['vigil.replyNotice.v1', '1']]);
    const coord1 = createReplyNoticeCoordinator({
      storage: store1,
      environment: {
        isSecureContext: true,
        protocol: 'https:',
        hostname: 'vigil.example.test',
        userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
        hasServiceWorker: true,
        hasPushManager: true,
        hasNotification: true,
        notificationPermission: 'granted',
      },
      readExistingSubscription: () =>
        new Promise((resolve) => {
          resolveRehydrate = resolve;
        }),
      subscribeWithKey: async () => ({ endpoint: 'https://push.example.test/fresh' }),
      registerWebPush: () => true,
    });
    const rehydrating = coord1.rehydrate();
    await coord1.onWebPushKey('K'.repeat(87));
    resolveRehydrate(null);
    await rehydrating;
    expect(coord1.getSnapshot().endpoint).toBe('https://push.example.test/fresh');
    expect(coord1.getSnapshot().state).toBe('on');

    let resolveDrop!: (v: boolean) => void;
    const coord2 = createReplyNoticeCoordinator({
      storage: makeMemoryStorage([['vigil.replyNotice.v1', '1']]),
      environment: {
        isSecureContext: true,
        protocol: 'https:',
        hostname: 'vigil.example.test',
        userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
        hasServiceWorker: true,
        hasPushManager: true,
        hasNotification: true,
        notificationPermission: 'granted',
      },
      dropSubscription: () =>
        new Promise((resolve) => {
          resolveDrop = resolve;
        }),
      registerWebPush: () => true,
    });
    const disabling = coord2.setEnabled(false);
    const enabling = coord2.setEnabled(true);
    await enabling;
    resolveDrop(true);
    await disabling;
    expect(coord2.getSnapshot().on).toBe(true);
    expect(coord2.getSnapshot().state).toBe('waiting');

    for (let i = 0; i < TRIALS; i += 1) {
      const turnId = `t-${rng.nextU32() % 20}`;
      const decision = coord1.canAlertForRoomLine({
        linkConnected: false,
        pageVisible: false,
        subscriptionRoom: 'kitchen',
        lineRoom: rng.pick(['kitchen', 'office']),
        turnId,
        hasPayload: rng.nextU32() % 3 === 0,
        noticeText: rng.nextU32() % 3 === 0 ? rng.str(12) : FIXED_REPLY_NOTICE_TEXT,
      });
      if (decision.eligible) {
        expect(decision.noticeText).toBe(FIXED_REPLY_NOTICE_TEXT);
        coord1.recordRoomLineAlert(turnId);
        expect(
          coord1.canAlertForRoomLine({
            linkConnected: false,
            pageVisible: false,
            subscriptionRoom: 'kitchen',
            lineRoom: 'kitchen',
            turnId,
          }).eligible,
        ).toBe(false);
      }
    }
    expect(REPLY_NOTICE_TAG).toBe('vigil-reply');
  });

  test('cueNotices, gatewaySignals, and avatarSend resist malformed events and prototype keys', () => {
    const rng = mulberry32(0xf670_0006);
    let cue: CueNotice | null = null;
    let notice: VigilNotice | null = null;

    for (let i = 0; i < TRIALS; i += 1) {
      const event = rng.pick<unknown>([
        null,
        undefined,
        42,
        'str',
        [],
        { type: rng.pick(PROTO_KEYS) },
        { type: 'announce_cue', id: 'ann-1', source: 'timer', critical: true, here: true },
        { type: 'announce_cue', id: 'bad id', source: 'timer', critical: true, here: true },
        { type: 'laughter', after_reply: true, since_reply_ms: rng.nextU32() % 5000 },
        { type: 'laughter', after_reply: true, since_reply_ms: -5 },
        { type: 'disconnected' },
        { type: 'ready' },
      ]);
      const classified = classifyCueEvent(event);
      if (classified) {
        const diag = cueDiagnosticData(classified);
        expect(diag.feature).toBe(classified.feature);
      }
      cue = reduceCueNotice(cue, event);
      if (event && typeof event === 'object' && !Array.isArray(event)) {
        const typeVal = Reflect.get(event, 'type');
        if (typeVal === 'disconnected' || typeVal === 'ready') expect(cue).toBeNull();
      }

      const key = rng.pick([...PROTO_KEYS, 'mood:', 'mood:   ', 'mood:calm', 'alarm_ringing', rng.str(14)]);
      const chip = {
        id: rng.nextU32() % 5,
        kind: rng.pick(['radio', 'alarm', 'mood']),
        text_key: key,
        tone: rng.pick(['armed', 'ok', 'lost', 'info', 'other']),
        seq: rng.num(),
        action: rng.pick([null, 'run_as_turn', 'other']),
      };
      const mood = moodFromChip(chip);
      if (mood !== null) expect(mood.trim().length).toBeGreaterThan(0);
      const next = noticeFromChip(chip);
      if (next !== null) {
        expect(typeof next.text).toBe('string');
        const tapped = noticeAfterTap(next, next.id);
        expect(tapped?.action).toBeUndefined();
      }
      notice = reduceVigilNotice(notice, { type: 'chip', chip });
      if (i % 13 === 0) {
        const malformedState: { type: string } = { type: 'state' };
        expect(reduceVigilNotice(notice, malformedState)).toBeNull();
      }
      expect(vigilPhaseFromPresence(rng.pick(['idle', 'listening', 'armed', 'thinking', 'speaking', rng.str(8)]))).not.toBeUndefined();
      const ref = vigilRefusal(rng.str(30), { sessionConfirmed: rng.nextU32() % 2 === 0, workspaceOverride: '' });
      expect(typeof ref.text).toBe('string');
      expect(typeof ref.stopMicrophone).toBe('boolean');

      const name = avatarSendName({ type: rng.str(8), animation: rng.nextU32() % 2 === 0 ? rng.str(8) : '' });
      expect(name.length).toBeGreaterThan(0);
      expect(isAvatarAnswerError('avatar_action_refused')).toBe(true);
      expect(isAvatarAnswerError('avatar_session_full')).toBe(true);
      expect(isAvatarAnswerError(rng.pick(PROTO_KEYS))).toBe(false);
      expect(avatarRefusedStatus(name, 'avatar_action_refused', 'avatar_action_refused: busy').tone).toBe('refused');
      expect(answersAvatarSend(name, { animation: name })).toBe(true);
    }
  });
});

describe('formal invariants: playbackAuthority, captureStart, wakeLock & voiceChrome state machines', () => {
  test('playbackAuthority always stops on error, captureStart never leaks coordinator lock, and wakeLock isolates stale sentinels', async () => {
    const rng = mulberry32(0xf670_0007);

    let stopped = 0;
    expect(() =>
      resetVigilOutputOnDisconnect(
        {
          stop: () => {
            stopped += 1;
          },
          resetOutput: () => {
            throw new Error('reset failed');
          },
        },
        () => {
          throw new Error('trace failed');
        },
      ),
    ).toThrow('trace failed');
    expect(stopped).toBe(1);

    const events: string[] = [];
    const fakePlayer: VigilPhysicalPlaybackPlayer = {};
    bindVigilPhysicalPlayback(fakePlayer, {
      finishAudioPlayback: (t, p) => events.push(`finish:${t}:${p}`),
      notePlaying: () => events.push('playing'),
      noteStopped: () => events.push('stopped'),
      noteOutputStalled: (l, s) => events.push(`stall:${l.turnId}:${s.edge}`),
    });
    fakePlayer.onPlaying?.();
    fakePlayer.onOutputStalled?.({ turnId: 't1', playbackId: 'p1' }, { edge: 'first_edge', lag_ms: 250, context_state: 'running' });
    fakePlayer.onPlaybackFinished?.({ turnId: 't1', playbackId: 'p1' });
    fakePlayer.onStopped?.();
    expect(events).toEqual(['playing', 'stall:t1:first_edge', 'finish:t1:p1', 'stopped']);

    const coord = new MicrophoneStartCoordinator();
    const hostileError = {};
    Object.defineProperty(hostileError, 'name', {
      get() {
        throw new Error('hostile getter');
      },
    });
    const hostileOutcome = await runVigilMicrophoneStart({
      coordinator: coord,
      startGeneration: 1,
      currentGeneration: () => 1,
      start: async () => {
        throw hostileError;
      },
    });
    expect(hostileOutcome.kind).toBe('failed');
    expect(coord.inFlight).toBe(false);

    let genCalls = 0;
    await expect(
      runVigilMicrophoneStart({
        coordinator: coord,
        startGeneration: 1,
        currentGeneration: () => {
          genCalls += 1;
          if (genCalls > 2) throw new Error('gen exploded');
          return 1;
        },
        start: async () => {
          throw new Error('boom');
        },
      }),
    ).rejects.toThrow('gen exploded');
    expect(coord.inFlight).toBe(false);

    for (let i = 0; i < 64; i += 1) {
      const ui: VigilMicrophoneUiState = {
        phase: rng.pick(['idle', 'armed', 'thinking', 'speaking', 'error']),
        error: rng.nextU32() % 2 === 0 ? 'gateway-err' : null,
        captureError: null,
        captureActive: false,
        pttActive: false,
      };
      const outcome = rng.pick([
        { kind: 'refused' as const },
        { kind: 'retired' as const },
        { kind: 'started' as const },
        { kind: 'false_start' as const },
        { kind: 'cancelled' as const },
        { kind: 'failed' as const, error: 'denied' },
      ]);
      const next = applyVigilMicrophoneStartSettlement(ui, outcome, rng.nextU32() % 2 === 0);
      expect(next.phase).toBe(ui.phase);
      expect(next.error).toBe(ui.error);
    }

    const releaseCallbacks: Array<() => void> = [];
    const traces: Array<object> = [];
    const wakeLock = new SessionWakeLock(
      {
        request: async (): Promise<WakeLockSentinelLike> => ({
          release: async () => undefined,
          addEventListener: (_type, cb) => {
            releaseCallbacks.push(cb);
          },
        }),
      },
      {
        visibilityState: 'visible',
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      (_event, data) => {
        traces.push(data);
      },
    );
    wakeLock.setActive(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(wakeLock.held).toBe(true);
    wakeLock.setActive(false);
    wakeLock.setActive(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(wakeLock.held).toBe(true);
    expect(releaseCallbacks.length).toBe(2);
    releaseCallbacks[0]!();
    expect(wakeLock.held).toBe(true);
    wakeLock.dispose();

    let rejectReq!: (err: Error) => void;
    const postDisposeTraces: Array<object> = [];
    const lock2 = new SessionWakeLock(
      {
        request: () =>
          new Promise<WakeLockSentinelLike>((_res, rej) => {
            rejectReq = rej;
          }),
      },
      {
        visibilityState: 'visible',
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      (_e, d) => {
        postDisposeTraces.push(d);
      },
    );
    lock2.setActive(true);
    lock2.dispose();
    rejectReq(new Error('late refusal'));
    await Promise.resolve();
    await Promise.resolve();
    expect(postDisposeTraces).toEqual([]);

    for (let i = 0; i < 64; i += 1) {
      const chrome = vigilVoiceChrome({
        session: rng.pick(['idle', 'listening', 'armed', 'thinking', 'speaking']),
        inputLevel: rng.num(),
        outputLevel: rng.num(),
      });
      expect(Number.isFinite(chrome.effectiveLevel)).toBe(true);
      expect(chrome.effectiveLevel).toBeGreaterThanOrEqual(0);
      expect(chrome.effectiveLevel).toBeLessThanOrEqual(1);
      const act = vigilPortraitActivity(chrome.presentation);
      expect(act.support && act.operator).toBe(false);
    }
  });
});

describe('formal invariants: WebMCP vigilTools argument validation & security', () => {
  test('rejects dangerous URL schemes, control chars, non-plain objects, throwing getters, and post-abort calls without invoking client', async () => {
    const rng = mulberry32(0xf670_0008);
    const { client, calls } = makeMockWebMcpClient();
    const { modelContext, tools } = makeFakeModelContext();
    const cleanup = registerVigilWebMcpTools(client, modelContext);

    const invalid = { ok: false, accepted: false, error: 'invalid_arguments' } as const;

    const badUrls = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'vbscript:msgbox(1)',
      'gopher://127.0.0.1:6379/_INFO',
      'ftp://example.test/file',
      'not-a-url',
      'http://',
      'https://example.test/\r\nX-Injected: 1',
      'https://example.test/\u0000path',
    ];
    for (const url of badUrls) {
      expect(await tools.get('start_read')!.execute({ url })).toEqual(invalid);
    }

    for (const badId of ['kitchen\r\n', 'room\u0000', 'req\x7f1', 'a\nb']) {
      expect(await tools.get('speak_text')!.execute({ text: 'hello', room: badId })).toEqual(invalid);
      expect(await tools.get('start_read')!.execute({ text: 'hello', requestId: badId })).toEqual(invalid);
      expect(await tools.get('reading_control')!.execute({ action: 'pause', requestId: badId })).toEqual(invalid);
    }

    const throwingObj = {};
    Object.defineProperty(throwingObj, 'text', {
      enumerable: true,
      get() {
        throw new Error('hostile getter');
      },
    });
    const badInputs: readonly unknown[] = [
      new Date(),
      new Map(),
      new Set(),
      /regex/,
      ['array'],
      throwingObj,
      { unexpected: 1 },
    ];
    for (const tool of tools.values()) {
      for (const bad of badInputs) {
        expect(await tool.execute(bad)).toEqual(invalid);
      }
    }

    const allTools = [...tools.values()];
    for (let i = 0; i < TRIALS; i += 1) {
      const tool = rng.pick(allTools);
      const fuzzInput = rng.pick<unknown>([
        null,
        undefined,
        rng.num(),
        rng.str(32),
        { text: '', extra: true },
        { url: rng.str(40) },
        { action: rng.str(16) },
        { text: 'x'.repeat(20001) },
      ]);
      const res = await tool.execute(fuzzInput);
      expect(res.ok).toBe(false);
    }
    expect(calls).toHaveLength(0);

    expect(await tools.get('start_read')!.execute({ url: 'https://example.test/doc' })).toEqual({ ok: true, accepted: true });
    expect(await tools.get('speak_text')!.execute({ text: 'ready', room: 'kitchen' })).toEqual({ ok: true, accepted: true });
    expect(await tools.get('reading_control')!.execute({ action: 'where', requestId: 'req-42' })).toEqual({ ok: true, accepted: true });
    expect(calls).toHaveLength(3);

    cleanup();
    for (const tool of tools.values()) {
      expect(await tool.execute({})).toEqual({ ok: false, accepted: false, error: 'aborted' });
    }
    expect(calls).toHaveLength(3);
  });
});
