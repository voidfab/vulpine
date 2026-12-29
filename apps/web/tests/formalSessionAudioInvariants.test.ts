import { describe, expect, test } from 'bun:test';
import {
  ASCII_CELL_MIN,
  asciiCellDot,
  asciiGrid,
  asciiUniforms,
  fitRect,
  glyphIndex,
  sampleLod,
} from '../src/effects/asciiShader';
import { FrameStatsWindow, percentile } from '../src/effects/frameStats';
import { bustFraming, maskRenderTextures, textureSize } from '../src/live2d/framing';
import { checkChoice, choiceMargin, pickFromAvatarAction } from '../src/live2d/expressionPick';
import { blendParam, Live2DPuppet, parseExpression, type PuppetModel } from '../src/live2d/puppet';
import { frameIndexAt } from '../src/portrait/apng';
import { avatarRequestFor, heldRequest, requestedClipEntry } from '../src/portrait/avatarRequest';
import { clipsFolderParam, roamAfterParam, withRoamAfter } from '../src/portrait/clipRigLoad';
import {
  clipFor,
  manifestFromClawdTheme,
  resolveAvatarRenderPlan,
  resolveCell,
  validatePortraitManifest,
  type ClipSet,
  type PersonaPortraitManifest,
} from '../src/portrait/manifest';
import { live2dModelParam, portraitSetting } from '../src/portrait/portraitSetting';
import { clipFiles, rigReport, rigReportWire } from '../src/portrait/rig';
import { folderFile, parseWebpSidecar, sidecarPictures } from '../src/portrait/webpSidecar';
import { renderKindWords } from '../src/render/panelWords';
import { isChartSpec, isHeatmapSpec, isTableSpec, shortNumber } from '../src/render/shapes';
import { noticeFromChip, reduceVigilNotice, vigilRefusal, type VigilNotice } from '../src/session/gatewaySignals';
import { loadMicChoice, MAX_INPUT_CHANNEL, micChoiceDefaults, resolveMicDevice } from '../src/session/micChoice';
import { observeParam, reduceObserved } from '../src/session/observeSession';
import {
  canAttemptRenewal,
  evaluatePinRenewal,
  OPUS_LOOKAHEAD_SAMPLES,
  parsePinsFileSync,
  ReplyLookaheadTrimmer,
  selectVigilVoiceTransport,
} from '../src/session/reachDoorRenewal';
import { storedReplyNotice } from '../src/session/replyNotice';
import { createReplyNoticeCoordinator, evaluateRoomLineAlert, FIXED_REPLY_NOTICE_TEXT } from '../src/session/replyNoticeRound2';
import { motionPlanParam, roomLabel, roomParam } from '../src/session/sessionChoices';
import type { TranscriptLine } from '../src/session/useVigilSession';
import { observeSwitchOf, readVigilSettings, searchWithSetting, storedObserve } from '../src/settings';
import { vigilVoiceChrome } from '../src/voiceChrome';

const TRIALS = 384;
const PROTO_KEYS = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'] as const;
const ADVERSARIAL_NUMS = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -0,
  0,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  Number.EPSILON,
  -1,
  -1e9,
  1e12,
  1e308,
  -1e308,
] as const;

function makeSplitMix32(seed: number) {
  let state = seed >>> 0;
  const nextU32 = (): number => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  const nextFloat = (): number => nextU32() / 0x1_0000_0000;
  const pick = <T,>(items: readonly T[]): T => items[nextU32() % items.length]!;
  const num = (): number => {
    const r = nextU32() % 5;
    if (r === 0) return pick(ADVERSARIAL_NUMS);
    if (r === 1) return (nextFloat() - 0.5) * 4;
    if (r === 2) return (nextFloat() - 0.5) * 2000;
    if (r === 3) return nextFloat() * 1e6;
    return -nextFloat() * 1e4;
  };
  const str = (maxLen: number): string => {
    const alphabet = 'abcXYZ012_-./:\\<>&"\' \t\r\n\u0000\u007f';
    const len = nextU32() % (maxLen + 1);
    let out = '';
    for (let i = 0; i < len; i += 1) out += alphabet[nextU32() % alphabet.length];
    return out;
  };
  return { nextU32, nextFloat, pick, num, str };
}

function makeFakePuppetModel(): { model: PuppetModel; values: Map<string, number> } {
  const values = new Map<string, number>([
    ['ParamMouthOpenY', 0],
    ['ParamMouthForm', 0],
    ['ParamEyeLSmile', 0],
  ]);
  const model: PuppetModel = {
    parameterIds: () => [...values.keys()],
    get: (id) => values.get(id) ?? 0,
    set: (id, value) => {
      values.set(id, value);
    },
  };
  return { model, values };
}

function hasControlCode(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

describe('formal invariants: session reducers, prototype safety & bounded growth', () => {
  test('gatewaySignals chip reducer never leaks prototype functions and survives adversarial seq/keys', () => {
    const rng = makeSplitMix32(0x1f31_0001);
    let current: VigilNotice | null = null;
    for (let i = 0; i < TRIALS; i += 1) {
      const key = i < PROTO_KEYS.length ? PROTO_KEYS[i]! : rng.nextU32() % 4 === 0 ? rng.pick(PROTO_KEYS) : rng.str(20);
      const kind = rng.pick(['radio', 'alarm', 'mood', 'unknown']);
      const tone = rng.pick(['armed', 'ok', 'lost', 'info', 'weird']);
      const chip = { id: rng.nextU32() % 8, kind, text_key: key, tone, seq: rng.num(), action: rng.pick([null, 'run_as_turn', 'other']) };
      const notice = noticeFromChip(chip);
      if (notice !== null) {
        expect(typeof notice.text).toBe('string');
        expect(['radio', 'alarm']).toContain(notice.kind);
        expect(['armed', 'ok', 'lost', 'info']).toContain(notice.tone);
      }
      const evKind = rng.nextU32() % 3;
      if (evKind === 0) {
        const next = reduceVigilNotice(current, { type: 'chip', chip });
        if (current?.kind === 'alarm' && notice && notice.kind !== 'alarm') expect(next).toBe(current);
        current = next;
      } else if (evKind === 1) {
        current = reduceVigilNotice(current, { type: 'chip_cleared', cleared: { id: rng.nextU32() % 8 } });
      } else {
        current = reduceVigilNotice(current, {
          type: 'state',
          state: { chips: [chip, { ...chip, id: (chip.id + 1) % 8, seq: rng.num(), text_key: rng.pick(PROTO_KEYS) }] },
        });
      }
      if (current !== null) expect(typeof current.text).toBe('string');
    }
    const refusal = vigilRefusal('loadout_resolution_failed: Failed.', { sessionConfirmed: false, workspaceOverride: '  ' });
    expect(refusal.stopMicrophone).toBe(true);
  });

  test('observeParam rejects control chars & oversized ids; reduceObserved bounds transcript and turn text', () => {
    const rng = makeSplitMix32(0x1f31_0002);
    for (let i = 0; i < TRIALS; i += 1) {
      const raw = rng.str(90);
      const parsed = observeParam(`?observe=${encodeURIComponent(raw)}`);
      if (typeof parsed === 'string') {
        expect(parsed.length).toBeGreaterThan(0);
        expect(parsed.length).toBeLessThanOrEqual(64);
        expect(hasControlCode(parsed)).toBe(false);
        expect(parsed.trim().length).toBeGreaterThan(0);
      }
    }
    let lines: TranscriptLine[] = [];
    for (let i = 0; i < 650; i += 1) {
      lines = reduceObserved(lines, { type: 'user_transcript', sessionId: 's1', text: `msg-${i}`, final: true }, `t${i}`, (c) => c);
      expect(lines.length).toBeLessThanOrEqual(500);
    }
    let turnLines = reduceObserved([], { type: 'turn_started', turnId: 't1', character: 'fox' }, 't0', (c) => c);
    const bigChunk = 'a'.repeat(4096);
    for (let i = 0; i < 20; i += 1) {
      turnLines = reduceObserved(turnLines, { type: 'assistant_delta', turnId: 't1', delta: bigChunk }, 't0', (c) => c);
    }
    expect(turnLines[0]!.text.length).toBeLessThanOrEqual(32_768);
  });

  test('replyNotice storage failure degrades safely and coordinator bounds pushedTurnIds', () => {
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(storedReplyNotice(throwingStorage)).toBe(false);
    const coord = createReplyNoticeCoordinator({ storage: throwingStorage });
    for (let i = 0; i < 700; i += 1) {
      coord.recordRoomLineAlert(`turn-${i}`);
    }
    const rng = makeSplitMix32(0x1f31_0003);
    for (let i = 0; i < TRIALS; i += 1) {
      const hasPayload = rng.nextU32() % 2 === 0;
      const noticeText = rng.nextU32() % 3 === 0 ? FIXED_REPLY_NOTICE_TEXT : rng.str(24);
      const decision = evaluateRoomLineAlert({
        replyNoticeOn: rng.nextU32() % 2 === 0,
        state: rng.pick(['off', 'waiting', 'on', 'failed']),
        endpoint: rng.nextU32() % 2 === 0 ? 'https://push.example/sub' : null,
        linkConnected: rng.nextU32() % 2 === 0,
        pageVisible: rng.nextU32() % 2 === 0,
        subscriptionRoom: rng.pick([null, 'kitchen', 'office']),
        lineRoom: rng.pick([null, 'kitchen', 'office']),
        turnId: `t-${rng.nextU32() % 5}`,
        hasPayload,
        noticeText,
      });
      if (hasPayload) expect(decision.eligible).toBe(false);
      if (noticeText !== FIXED_REPLY_NOTICE_TEXT) expect(decision.eligible).toBe(false);
      if (decision.eligible) expect(decision.noticeText).toBe(FIXED_REPLY_NOTICE_TEXT);
    }
  });

  test('settings, roomLabel, micChoice & URL parsers enforce strict bounds and reject dangerous schemes', () => {
    const rng = makeSplitMix32(0x1f31_0004);
    const schemes = ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:msgbox(1)'];
    for (let i = 0; i < TRIALS; i += 1) {
      const rawRoom = rng.str(60);
      const normalized = roomLabel(rawRoom);
      if (normalized !== null && normalized !== '') {
        expect(normalized.length).toBeLessThanOrEqual(40);
        expect(/^[a-z0-9][a-z0-9_-]*$/.test(normalized)).toBe(true);
      }
      expect(roomParam(`?room=${encodeURIComponent(rawRoom)}`)).toBe(normalized);
      expect(motionPlanParam(`?motionPlan=${encodeURIComponent(rng.str(10))}`)).toBeOneOf([true, false, null]);

      const badUrl = i < schemes.length ? schemes[i]! : rng.pick([...schemes, rng.str(40)]);
      const clipFolder = clipsFolderParam(`?clips=${encodeURIComponent(badUrl)}`, 'https://vigil.example');
      if (clipFolder !== null) expect(clipFolder.startsWith('http://') || clipFolder.startsWith('https://')).toBe(true);
      const l2d = live2dModelParam(`?live2d=${encodeURIComponent(badUrl)}`, 'https://vigil.example');
      if (l2d !== null) expect(l2d.startsWith('http://') || l2d.startsWith('https://')).toBe(true);

      const roam = roamAfterParam(`?roamAfter=${encodeURIComponent(String(rng.num()))}`);
      if (roam !== null) {
        expect(Number.isFinite(roam)).toBe(true);
        expect(roam).toBeGreaterThanOrEqual(0);
        expect(roam).toBeLessThanOrEqual(3_600_000);
      }

      const envVal = rng.str(16);
      const defaults = micChoiceDefaults({ MIC_CHANNEL: envVal, VITE_VULPINE_VIGIL_MIC_CHANNEL: envVal });
      expect(defaults.inputChannel).toBeGreaterThanOrEqual(1);
      expect(defaults.inputChannel).toBeLessThanOrEqual(MAX_INPUT_CHANNEL);
      const badStore = { getItem: () => rng.pick(['null', '[]', '{bad', '{"inputChannel":999}', '{"deviceId":1}']), setItem: () => {} };
      const loaded = loadMicChoice(badStore, defaults);
      expect(loaded.inputChannel).toBeGreaterThanOrEqual(1);
      expect(loaded.inputChannel).toBeLessThanOrEqual(MAX_INPUT_CHANNEL);
      expect(typeof resolveMicDevice(loaded, [{ deviceId: 'd1', label: 'Mic', kind: 'audioinput' }])).toBe('string');
    }

    const storage = { getItem: () => JSON.stringify({ on: true, sessionId: 'bad\r\nid' }), setItem: () => {} };
    expect(storedObserve(storage).sessionId).toBe('');
    expect(observeSwitchOf({ on: true, sessionId: 'bad\u0000id' })).toBeNull();
    const baseSettings = readVigilSettings({ env: {}, search: '', origin: 'https://vigil.example', storage: null });
    const nanSearch = searchWithSetting('', 'roamAfterMs', { ...baseSettings, roamAfterMs: Number.NaN });
    expect(nanSearch).not.toContain('NaN');
    const p = portraitSetting({ env: {}, search: '?portrait=clip&clips=javascript:alert(1)', origin: 'https://vigil.example' });
    expect(p.kind).toBe('portrait');
  });
});

describe('formal invariants: audio DSP, lookahead trimming, voice chrome & renewal', () => {
  test('ReplyLookaheadTrimmer handles NaN/random epochs and never loses finite steady-state samples', () => {
    const rng = makeSplitMix32(0x1f31_0005);
    const trimmer = new ReplyLookaheadTrimmer();
    const firstNan = trimmer.trim(Number.NaN, new Float32Array(200));
    expect(firstNan.length).toBe(200 - OPUS_LOOKAHEAD_SAMPLES);
    const secondNan = trimmer.trim(Number.NaN, new Float32Array(200));
    expect(secondNan.length).toBe(200);

    let activeEpoch = -1;
    let remaining = 0;
    for (let i = 0; i < TRIALS; i += 1) {
      const epoch = rng.nextU32() % 6 === 0 ? rng.nextU32() % 5 : activeEpoch < 0 ? 1 : activeEpoch;
      const len = rng.nextU32() % 320;
      const pcm = new Float32Array(len);
      if (epoch !== activeEpoch) {
        activeEpoch = epoch;
        remaining = OPUS_LOOKAHEAD_SAMPLES;
      }
      const expected = len <= remaining ? 0 : len - remaining;
      remaining = Math.max(0, remaining - len);
      const out = trimmer.trim(epoch, pcm);
      expect(out.length).toBe(expected);
    }
  });

  test('vigilVoiceChrome, pin renewal, transport selection & pins parsing stay finite and fail closed', () => {
    const rng = makeSplitMix32(0x1f31_0006);
    const phases = ['idle', 'listening', 'armed', 'thinking', 'speaking'] as const;
    for (let i = 0; i < TRIALS; i += 1) {
      const chrome = vigilVoiceChrome({
        session: rng.pick(phases),
        inputLevel: rng.num(),
        outputLevel: rng.num(),
        prefersReducedMotion: rng.nextU32() % 2 === 0,
      });
      expect(Number.isFinite(chrome.effectiveLevel)).toBe(true);
      expect(chrome.effectiveLevel).toBeGreaterThanOrEqual(0);
      expect(chrome.effectiveLevel).toBeLessThanOrEqual(1);
      expect(chrome.activityLevel === undefined || (Number.isFinite(chrome.activityLevel) && chrome.activityLevel >= 0 && chrome.activityLevel <= 1)).toBe(true);

      const allowed = canAttemptRenewal(rng.nextU32() % 5 === 0 ? null : rng.num(), rng.num(), rng.num());
      expect(typeof allowed).toBe('boolean');
      expect(canAttemptRenewal(1000, Number.NaN, 100)).toBe(false);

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
      expect(['door_opus', 'websocket_pcm', 'unavailable']).toContain(plan.transport);

      expect(() => parsePinsFileSync(rng.pick([null, 42, 'x', [], { v: 1, extra: 1 }]))).toThrow();
    }

    const fakeRecord = {
      gateway: '00'.repeat(32),
      url: 'https://door.example',
      pins: { gateway: new Uint8Array(32), port: 443, pins: [{ sha256: new Uint8Array(32), notAfter: 2000 }] },
      pairedAt: 1000,
    };
    const urgentWithNanPolicy = evaluatePinRenewal(fakeRecord, 1900, {
      leadSeconds: Number.NaN,
      urgentLeadSeconds: Number.NaN,
    });
    expect(urgentWithNanPolicy.status).toBe('urgent');
    expect(urgentWithNanPolicy.needsRenewal).toBe(true);
  });
});

describe('formal invariants: ASCII shader, frame stats, APNG, Live2D & render guards', () => {
  test('ASCII shader math and FrameStatsWindow never leak NaN/Infinity or grow unboundedly', () => {
    const rng = makeSplitMix32(0x1f31_0007);
    const win = new FrameStatsWindow(Number.NaN);
    for (let i = 0; i < TRIALS; i += 1) {
      const u = asciiUniforms({ cell: rng.num(), tint: rng.num(), curve: rng.num(), level: rng.num(), scanlines: rng.num() });
      expect(u.cell).toBeGreaterThanOrEqual(ASCII_CELL_MIN);
      expect(u.cell).toBeLessThanOrEqual(64);
      expect(u.tint).toBeGreaterThanOrEqual(0);
      expect(u.tint).toBeLessThanOrEqual(1);
      expect(u.curve).toBeGreaterThanOrEqual(0.25);
      expect(u.curve).toBeLessThanOrEqual(4);

      const dot = asciiCellDot(rng.num(), rng.num());
      if (dot !== null) {
        expect(Number.isFinite(dot)).toBe(true);
        expect(dot).toBeGreaterThanOrEqual(1);
      }

      const grid = asciiGrid(rng.num(), rng.num(), rng.num());
      expect(Number.isFinite(grid.cols) && grid.cols >= 0).toBe(true);
      expect(Number.isFinite(grid.rows) && grid.rows >= 0).toBe(true);

      const gi = glyphIndex(rng.num(), rng.num(), rng.num());
      expect(Number.isInteger(gi) && gi >= -1 && gi <= 8).toBe(true);

      const rect = fitRect(rng.pick(['contain', 'cover']), rng.num(), rng.num(), rng.num(), rng.num());
      expect(Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.w) && Number.isFinite(rect.h)).toBe(true);

      const lod = sampleLod(rng.num(), rng.num(), rng.num());
      expect(Number.isFinite(lod) && lod >= 0).toBe(true);

      const p = percentile([rng.num(), rng.num(), rng.num()], rng.num());
      expect(Number.isFinite(p)).toBe(true);

      win.record(rng.num(), rng.num());
      win.due(rng.num());
    }
    const snap = win.snapshot(Number.NaN);
    expect(Number.isFinite(snap.p50) && Number.isFinite(snap.p95)).toBe(true);
    expect(snap.frames).toBeLessThanOrEqual(60);
    const dueWin = new FrameStatsWindow(Number.NaN);
    expect(dueWin.due(Number.NaN)).toBe(false);
    expect(dueWin.due(1000)).toBe(true);
    expect(dueWin.due(1500)).toBe(false);
  });

  test('APNG frameIndexAt, portrait manifest, avatarRequest, rig & webpSidecar resist NaN and prototype keys', () => {
    const rng = makeSplitMix32(0x1f31_0008);
    const clipSet: ClipSet = {
      states: { idle: { file: 'assets/idle.apng', loop: true }, thinking: { file: 'assets/think.apng', loop: false, durationMs: 1200 } },
      fallbacks: { working: 'thinking' },
    };
    const manifest: PersonaPortraitManifest = {
      version: 1,
      id: 'fox',
      canvas: { w: 100, h: 100 },
      neutral: 'neutral.png',
      moods: { warm: { idle: 'warm.png', talk: 'warm-talk.png' } },
      mouths: ['m1.png', 'm2.png'],
      axes: {
        mood: ['neutral'],
        open: [0, 1],
        form: [0.5],
        blink: [0, 1],
        gaze: [0],
        cells: { 'neutral|0|0.5|0|0': 'c0.png', 'neutral|1|0.5|0|0': 'c1.png' },
      },
      clips: clipSet,
    };
    for (let i = 0; i < TRIALS; i += 1) {
      const delays = [rng.num(), rng.num(), rng.num(), rng.num()];
      const idx = frameIndexAt(delays, rng.num(), rng.nextU32() % 2 === 0);
      expect(Number.isInteger(idx) && idx >= 0 && idx < delays.length).toBe(true);

      const mood = rng.pick([...PROTO_KEYS, 'neutral', 'warm', rng.str(8)]);
      const plan = resolveAvatarRenderPlan(manifest, { mood, mouth: rng.num(), blink: rng.num() });
      expect(typeof plan.src).toBe('string');
      expect(plan.src.length).toBeGreaterThan(0);
      const cell = resolveCell(manifest, { mood, mouth: rng.num(), blink: rng.num(), form: rng.num(), gaze: rng.num() });
      expect(typeof cell).toBe('string');

      const protoKey = rng.pick(PROTO_KEYS);
      const entry = clipFor(clipSet, protoKey);
      expect(entry?.file).toBe('assets/idle.apng');
      expect(requestedClipEntry(clipSet, protoKey)).toBeNull();
      const req = avatarRequestFor({ type: 'set_state', state: protoKey }, rng.num());
      expect(req !== null && req !== 'clear' && req.clip === 'idle').toBe(true);
      expect(heldRequest(clipSet, { clip: protoKey, at: rng.num() }, rng.num())).toBeNull();
      expect(clipFiles({ baseUrl: 'https://vigil.example/clips', pictures: {} }, protoKey).picture).toContain(protoKey);
    }

    const nanRegionProblems = validatePortraitManifest({
      ...manifest,
      regions: { eyes: { x: Number.NaN, y: 0, w: Number.NaN, h: 10 } },
    });
    expect(nanRegionProblems.length).toBeGreaterThan(0);

    const rig = { kind: 'clip' as const, manifest, baseUrl: 'https://vigil.example/clips' };
    const roamed = withRoamAfter(rig, Number.NaN);
    expect(Number.isFinite(roamed.manifest.clips?.roamAfterMs)).toBe(true);
    const wire = rigReportWire(rigReport(rig, 'idle', { decode: 'snapshots', decodeMs: 10, heldBytes: Number.POSITIVE_INFINITY, scale: Number.POSITIVE_INFINITY }));
    expect(wire.heldBytes).toBeUndefined();
    expect(wire.scalePct).toBeUndefined();

    const parsedTheme = manifestFromClawdTheme({ name: 'fox', states: { idle: ['idle.apng'], toString: ['x.apng'] } });
    expect(parsedTheme.clips?.states.toString?.loop).toBe(true);

    expect(folderFile('../etc/passwd')).toBe(false);
    expect(folderFile('assets/a\u0000.png')).toBe(false);
    const sidecar = parseWebpSidecar({
      schema: 'vulpine-webp.v1',
      clips: [{ apng: { name: '__proto__', bytes: 10, sha256: 'a'.repeat(64), frames: 1 }, webp: { name: 'a.webp', bytes: 5, frames: 1 } }],
    });
    const pics = sidecarPictures(sidecar, ['__proto__']);
    expect(Object.getPrototypeOf(pics)).toBe(Object.prototype);
  });

  test('Live2D framing, expressionPick, puppet & render guards stay finite and prototype-safe', () => {
    const rng = makeSplitMix32(0x1f31_0009);
    const def = parseExpression('happy', { FadeInTime: 0.2, FadeOutTime: 0.2, Parameters: [{ Id: 'ParamEyeLSmile', Value: 1, Blend: 'Add' }] });
    const puppet = new Live2DPuppet([def], 'ParamMouthOpenY', 'ParamMouthForm');
    const { model, values } = makeFakePuppetModel();
    let nowMs = 0;

    for (let i = 0; i < TRIALS; i += 1) {
      const ts = textureSize(rng.num(), rng.num(), rng.num());
      expect(Number.isFinite(ts.width) && ts.width >= 1 && Number.isFinite(ts.height) && ts.height >= 1).toBe(true);
      const bf = bustFraming(rng.num(), rng.num(), rng.num(), rng.num(), rng.num());
      expect(Number.isFinite(bf.scale) && Number.isFinite(bf.x) && Number.isFinite(bf.y)).toBe(true);
      const masks = maskRenderTextures(rng.num());
      expect(Number.isFinite(masks) && masks >= 1).toBe(true);

      const b = blendParam(rng.num(), { id: 'p', value: 0.5, blend: rng.pick(['Add', 'Multiply', 'Overwrite']) }, rng.num());
      expect(Number.isFinite(b)).toBe(true);

      if (i % 7 === 0) {
        puppet.pick({ expression: rng.pick(['happy', null, 'missing']), intensity: rng.num(), holdMs: rng.num(), source: 'test' }, rng.nextU32() % 4 === 0 ? Number.NaN : nowMs, rng.nextU32() % 2 === 0);
      }
      nowMs += 16;
      puppet.apply(model, {
        level: i % 5 === 0 ? Number.NaN : rng.num(),
        form: rng.num(),
        reducedMotion: rng.nextU32() % 3 === 0,
        nowMs: i % 11 === 0 ? Number.NaN : nowMs,
      });
      expect(Number.isFinite(puppet.mouthOpen())).toBe(true);
      for (const v of values.values()) expect(Number.isFinite(v)).toBe(true);

      const protoKey = rng.pick(PROTO_KEYS);
      expect(typeof renderKindWords(protoKey)).toBe('string');
      expect(renderKindWords(protoKey)).toBe('Panel');
      const sn = shortNumber(rng.num());
      expect(sn.includes('NaN') || sn.includes('Infinity')).toBe(false);

      const m = choiceMargin({ a: rng.num(), b: rng.num() });
      expect(Number.isFinite(m)).toBe(true);
      const pick = pickFromAvatarAction({ type: 'set_expression', expression: 'happy', intensity: rng.num(), hold_ms: rng.num() }, ['happy']);
      if (pick) {
        expect(pick.intensity >= 0 && pick.intensity <= 1).toBe(true);
        expect(pick.holdMs >= 0 && pick.holdMs <= 30_000).toBe(true);
      }
    }

    expect(checkChoice({ type: 'choice', choice: 'toString', probabilities: { other: 1 } }, ['toString', 'other'])).toBe('argmax_is_not_choice');
    const badObj = { series: [{ label: 'a', values: [Number.NaN] }] };
    expect(isChartSpec(badObj)).toBe(false);
    expect(isTableSpec(badObj)).toBe(false);
    expect(isHeatmapSpec(badObj)).toBe(false);
  });
});
