/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import type { DecisionAnswerValue, RenderData } from '@voidfab/vulpine-protocol';

import { ApngError, frameIndexAt, parseApng, pngChunk, PNG_SIGNATURE } from './portrait/apng';
import { folderFile, parseWebpSidecar, sidecarPictures, WEBP_QUALITY, WEBP_SIDECAR_SCHEMA } from './portrait/webpSidecar';
import {
  clipRigOptions,
  manifestFromClawdTheme,
  resolveAtlasFrame,
  resolveAvatarRenderPlan,
  resolveCell,
  validatePortraitManifest,
  type ClipSet,
  type PersonaPortraitManifest,
} from './portrait/manifest';
import { avatarRequestFor, heldRequest, requestedClipEntry, rigClipNames } from './portrait/avatarRequest';
import { rigReport, rigReportWire } from './portrait/rig';
import { ApngCompositor, clipFrameScale, LruLoads, scaledRect, snapshotSize, type Compose2D } from './portrait/clipFrames';
import { clipsFolderParam, manifestClipFiles, withRoamAfter } from './portrait/clipRigLoad';
import { faceAt } from './portrait/faceFrames';
import {
  live2dPlan,
  loadLive2DPlan,
  modelExpressions,
  mouthFormCandidates,
  mouthParamCandidates,
  NO_LIVE2D_MODEL,
  rendererSettings,
  type Live2DFetch,
  type Live2DJson,
} from './live2d/modelFiles';
import { checkChoice, choiceMargin, expressionQuestion, pickFromAvatarAction } from './live2d/expressionPick';
import { bustFraming, maskRenderTextures, textureSize } from './live2d/framing';
import { blendParam, Live2DPuppet, parseExpression, type PuppetModel } from './live2d/puppet';
import { hoodParam, hoodTarget } from './live2d/hood';
import { createRestLoop, type FrameClock } from './live2d/restLoop';
import { scriptedPick } from './live2d/showcaseLive2D';
import { renderKindWords } from './render/panelWords';
import { isChartSpec, isHeatmapSpec, isTableSpec, shortNumber } from './render/shapes';
import { openOnShowParam, showOpens } from './render/openOnShow';
import {
  applyHardpointOutcome,
  attachedModelFor,
  cancelHardpointTransition,
  confirmHardpointTransition,
  createHardpointTransitionState,
  HARDPOINT_SLOTS,
  openHardpointSlot,
  previewHardpointTransition,
  requestHardpointConfirm,
  requestHardpointRollback,
  selectHardpointCandidate,
  type HardpointModelOption,
  type HardpointSlotInventory,
  type HardpointSlotKind,
} from './operations/sections/hardpointTransitionModel';
import { applyRawHardpointReceipt, createEmptyHardpointBridgeState, ingestRawHardpointSnapshots } from './operations/sections/hardpointTransitionAdapter';
import { DEFAULT_WORKSPACE, readWorkspacePreferences } from './frame/workspacePreferences';
import { AUTOMATIC_CAMERA, cameraOptionLabel, loadCameraChoice, resolveCamera, type CameraDevice } from './effects/cameraChoice';
import { formatFrameStats, FrameStatsWindow, percentile } from './effects/frameStats';
import { asciiCellDot, asciiGrid, asciiUniforms, fitRect, glyphBitAt, glyphIndex, sampleLod } from './effects/asciiShader';

function untyped<T>(raw: unknown): T {
  return raw as T;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function u32be(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

function u16be(n: number): number[] {
  return [(n >>> 8) & 255, n & 255];
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function makeIhdr(w: number, h: number): Uint8Array {
  return pngChunk('IHDR', Uint8Array.from([...u32be(w), ...u32be(h), 8, 6, 0, 0, 0]));
}

function makeFctl(seq: number, w: number, h: number, x: number, y: number, num = 1, den = 25): Uint8Array {
  return pngChunk(
    'fcTL',
    Uint8Array.from([...u32be(seq), ...u32be(w), ...u32be(h), ...u32be(x), ...u32be(y), ...u16be(num), ...u16be(den), 0, 0]),
  );
}

const IEND_CHUNK = pngChunk('IEND', new Uint8Array(0));
const SHA256_HEX = 'a'.repeat(64);
const TEST_ORIGIN = 'https://vigil.test';

const HOSTILE_NUMBERS: readonly number[] = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -0,
  0,
  -1,
  -1e308,
  1e308,
  Number.MAX_VALUE,
  Number.MIN_VALUE,
  1e-320,
];

const TRAVERSAL_PATHS: readonly string[] = [
  '../secret.webp',
  'assets/../../secret.webp',
  'assets/..%2f..%2fsecret.webp',
  'assets/%2e%2e/secret.webp',
  'assets/..%5csecret.webp',
  'assets\\secret.webp',
  '/etc/passwd.webp',
  'https://evil.test/x.webp',
  'javascript:alert(1).webp',
  'assets/ok.webp?x=1',
  'assets/ok.webp#frag',
  'assets/bad\u0000name.webp',
  'assets/bad\nname.webp',
];

describe('APNG & WebP sidecar binary/manifest invariants', () => {
  test('parseApng refuses truncated, missing-IEND, duplicate-IHDR, IDAT-less, overflow-chunk, and fuzzed inputs', () => {
    expect(() => pngChunk('BAD', new Uint8Array(0))).toThrow(ApngError);
    expect(() => pngChunk('LONG5', new Uint8Array(0))).toThrow(ApngError);

    const missingIend = concatBytes([PNG_SIGNATURE, makeIhdr(4, 4), pngChunk('IDAT', Uint8Array.of(1, 2))]);
    expect(() => parseApng(missingIend)).toThrow(ApngError);

    const dupIhdr = concatBytes([PNG_SIGNATURE, makeIhdr(4, 4), makeIhdr(2, 2), pngChunk('IDAT', Uint8Array.of(1)), IEND_CHUNK]);
    expect(() => parseApng(dupIhdr)).toThrow(ApngError);

    const noIdat = concatBytes([PNG_SIGNATURE, makeIhdr(4, 4), IEND_CHUNK]);
    expect(() => parseApng(noIdat)).toThrow(ApngError);

    const overflowLen = new Uint8Array(20);
    overflowLen.set(PNG_SIGNATURE, 0);
    new DataView(overflowLen.buffer).setUint32(8, 0xffffffff);
    overflowLen.set([0x49, 0x48, 0x44, 0x52], 12);
    expect(() => parseApng(overflowLen)).toThrow(ApngError);

    const spuriousIdat = concatBytes([
      PNG_SIGNATURE,
      makeIhdr(4, 4),
      pngChunk('acTL', Uint8Array.from([...u32be(1), ...u32be(0)])),
      pngChunk('IDAT', Uint8Array.of(1)),
      makeFctl(0, 4, 4, 0, 0),
      pngChunk('IDAT', Uint8Array.of(2)),
      pngChunk('fdAT', Uint8Array.from([...u32be(1), 9])),
      IEND_CHUNK,
    ]);
    const parsedSpurious = parseApng(spuriousIdat);
    expect(parsedSpurious.frames).toHaveLength(1);
    expect(parseApng(parsedSpurious.frames[0]!.png).frames).toHaveLength(1);

    const rng = mulberry32(0x68a1b2c3);
    const baseValid = concatBytes([
      PNG_SIGNATURE,
      makeIhdr(8, 8),
      pngChunk('acTL', Uint8Array.from([...u32be(2), ...u32be(0)])),
      makeFctl(0, 8, 8, 0, 0, 1, 25),
      pngChunk('IDAT', Uint8Array.of(10, 20, 30)),
      makeFctl(1, 4, 4, 2, 2, 2, 25),
      pngChunk('fdAT', Uint8Array.from([...u32be(2), 40, 50])),
      IEND_CHUNK,
    ]);

    for (let i = 0; i < 200; i += 1) {
      let sample: Uint8Array;
      const mode = i % 4;
      if (mode === 0) {
        const len = Math.floor(rng() * 96);
        sample = new Uint8Array(len);
        for (let j = 0; j < len; j += 1) sample[j] = Math.floor(rng() * 256);
      } else if (mode === 1) {
        const cut = Math.floor(rng() * baseValid.length);
        sample = baseValid.subarray(0, cut);
      } else if (mode === 2) {
        sample = baseValid.slice();
        const flips = 1 + Math.floor(rng() * 4);
        for (let k = 0; k < flips; k += 1) sample[Math.floor(rng() * sample.length)]! ^= 1 << Math.floor(rng() * 8);
      } else {
        const x = rng() < 0.5 ? 0xffffffff : Math.floor(rng() * 16);
        const w = rng() < 0.5 ? 0xffffffff : Math.floor(rng() * 16);
        sample = concatBytes([
          PNG_SIGNATURE,
          makeIhdr(8, 8),
          pngChunk('acTL', Uint8Array.from([...u32be(1), ...u32be(0)])),
          makeFctl(0, w, 4, x, 0),
          pngChunk('IDAT', Uint8Array.of(1)),
          IEND_CHUNK,
        ]);
      }
      try {
        const apng = parseApng(sample);
        expect(apng.width).toBeGreaterThan(0);
        expect(apng.width).toBeLessThanOrEqual(4096);
        expect(apng.height).toBeGreaterThan(0);
        expect(apng.height).toBeLessThanOrEqual(4096);
        expect(apng.frames.length).toBeGreaterThan(0);
        for (const frame of apng.frames) {
          expect(frame.x + frame.width).toBeLessThanOrEqual(apng.width);
          expect(frame.y + frame.height).toBeLessThanOrEqual(apng.height);
          expect(Number.isFinite(frame.delayMs)).toBe(true);
          expect(frame.delayMs).toBeGreaterThanOrEqual(0);
        }
      } catch (err) {
        expect(err).toBeInstanceOf(ApngError);
      }
    }
  });

  test('frameIndexAt always stays within [0, max(0, count - 1)] under hostile delays and clocks', () => {
    const rng = mulberry32(0x68f1e2d3);
    for (let i = 0; i < 150; i += 1) {
      const len = Math.floor(rng() * 8);
      const delays = Array.from({ length: len }, () =>
        rng() < 0.3 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng() * 500,
      );
      for (const elapsed of [...HOSTILE_NUMBERS, rng() * 5000]) {
        for (const loop of [true, false]) {
          const idx = frameIndexAt(delays, elapsed, loop);
          expect(Number.isInteger(idx)).toBe(true);
          expect(idx).toBeGreaterThanOrEqual(0);
          expect(idx).toBeLessThanOrEqual(Math.max(0, len - 1));
        }
      }
    }
  });

  test('webpSidecar rejects path traversal, percent-encoded escapes, zero-byte APNGs, and out-of-range quality', () => {
    for (const bad of TRAVERSAL_PATHS) {
      expect(folderFile(bad)).toBe(false);
    }
    expect(folderFile('assets/idle.q80.webp')).toBe(true);

    const parsed = parseWebpSidecar({
      schema: WEBP_SIDECAR_SCHEMA,
      clips: [
        {
          apng: { name: 'assets/idle.apng', bytes: 100, sha256: SHA256_HEX, frames: 2, durationMs: 80 },
          webp: { name: 'assets/..%2fsecret.webp', bytes: 50, frames: 2, durationMs: 80 },
          quality: 80,
        },
        {
          apng: { name: 'assets/zero.apng', bytes: 0, sha256: SHA256_HEX, frames: 0, durationMs: 80 },
          webp: { name: 'assets/zero.q80.webp', bytes: 50, frames: 1, durationMs: 80 },
          quality: 80,
        },
        {
          apng: { name: 'assets/ok.apng', bytes: 100, sha256: SHA256_HEX, frames: 2, durationMs: 80 },
          webp: { name: 'assets/ok.q80.webp', bytes: 50, frames: 2, durationMs: 80 },
          quality: 999,
        },
      ],
    });
    expect(parsed?.clips).toHaveLength(1);
    expect(parsed?.clips[0]?.apng.name).toBe('assets/ok.apng');
    expect(parsed?.clips[0]?.quality).toBe(WEBP_QUALITY);

    const protoSidecar = parseWebpSidecar({
      schema: WEBP_SIDECAR_SCHEMA,
      clips: [
        {
          apng: { name: '__proto__', bytes: 100, sha256: SHA256_HEX, frames: 1, durationMs: 40 },
          webp: { name: 'safe.webp', bytes: 50, frames: 1, durationMs: 40 },
        },
      ],
    });
    const pics = sidecarPictures(protoSidecar, ['__proto__']);
    expect(Object.getPrototypeOf(pics)).toBe(Object.prototype);
    expect(Object.hasOwn(pics, '__proto__')).toBe(true);

    for (const multiEncoded of [
      'assets/%2500idle.webp',
      'assets/%25c2%2580idle.webp',
      'assets/%25e2%2580%25aeidle.webp',
      'javascript%253aalert(1).webp',
      'assets/%2525252e%2525252e/secret.webp',
    ]) {
      expect(folderFile(multiEncoded)).toBe(false);
    }

    const inheritedDoc = Object.create({
      schema: WEBP_SIDECAR_SCHEMA,
      clips: [
        {
          apng: { name: 'assets/ok.apng', bytes: 100, sha256: SHA256_HEX, frames: 2, durationMs: 80 },
          webp: { name: 'assets/ok.q80.webp', bytes: 50, frames: 2, durationMs: 80 },
        },
      ],
    });
    expect(parseWebpSidecar(inheritedDoc)).toBeNull();
    const inheritedClip = Object.create({
      apng: { name: 'assets/ok.apng', bytes: 100, sha256: SHA256_HEX, frames: 2, durationMs: 80 },
      webp: { name: 'assets/ok.q80.webp', bytes: 50, frames: 2, durationMs: 80 },
    });
    const inheritedApng = Object.create({ name: 'assets/ok.apng', bytes: 100, sha256: SHA256_HEX, frames: 2, durationMs: 80 });
    expect(
      parseWebpSidecar({
        schema: WEBP_SIDECAR_SCHEMA,
        clips: [
          inheritedClip,
          { apng: inheritedApng, webp: { name: 'assets/ok.q80.webp', bytes: 50, frames: 2, durationMs: 80 } },
        ],
      })?.clips,
    ).toEqual([]);
  });
});

describe('Manifest, rig, clipFrames, avatarRequest, and faceFrames invariants', () => {
  test('validatePortraitManifest handles hostile JSON, invalid canvas, and traversal clip paths without crashing', () => {
    expect(validatePortraitManifest(untyped<PersonaPortraitManifest>(null)).length).toBeGreaterThan(0);
    const badManifest: PersonaPortraitManifest = {
      version: 1,
      id: 'fox',
      canvas: { w: Number.NaN, h: -5 },
      neutral: 'neutral.png',
      moods: { broken: untyped<{ idle: string }>(null) },
      mouths: [],
      regions: { eyes: { x: 0, y: 0, w: 10, h: 10 } },
      clips: {
        states: {
          idle: { file: 'assets/..%2fescape.png', loop: true },
          slash: { file: 'assets\\escape.png', loop: true },
          query: { file: 'assets/ok.png?evil=1', loop: true },
          ctrl: { file: 'assets/ok\u0000.png', loop: true },
        },
      },
    };
    const problems = validatePortraitManifest(badManifest);
    expect(problems).toContain('canvas must have positive finite dimensions');
    expect(problems.some((p) => p.includes('mood broken'))).toBe(true);
    expect(problems.filter((p) => p.includes('must be relative to the rig folder')).length).toBe(4);

    expect(() =>
      validatePortraitManifest(untyped<PersonaPortraitManifest>({ version: 1, id: 'fox', neutral: 'n.png', mouths: [], canvas: null })),
    ).not.toThrow();
    expect(
      validatePortraitManifest(untyped<PersonaPortraitManifest>({ version: 1, id: 'fox', neutral: 'n.png', mouths: [], canvas: null })),
    ).toContain('canvas must have positive finite dimensions');
    expect(
      validatePortraitManifest({
        version: 1,
        id: 'fox',
        neutral: 'n.png',
        mouths: [],
        regions: { eyes: { x: -5, y: Number.NaN, w: 10, h: 10 } },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePortraitManifest({
        version: 1,
        id: 'fox\u202e',
        neutral: 'n.png',
        mouths: [],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePortraitManifest({
        version: 1,
        id: 'fox',
        neutral: 'n.png',
        mouths: [],
        clips: {
          states: { idle: { file: 'assets/idle.apng', loop: true }, alert: { file: 'assets/alert.apng', loop: false } },
          timings: { autoReturnMs: { alert: -50 } },
        },
      }),
    ).toContain('clip alert plays once but has no duration');
    expect(
      validatePortraitManifest({
        version: 1,
        id: 'fox',
        neutral: 'n.png',
        mouths: [],
        atlas: {
          sheet: 'sheet.png',
          frameWidth: 1e30,
          frameHeight: 64,
          columns: 1e30,
          rows: 1,
          neutral: { row: 0, col: 0 },
          states: { idle: { row: 0, frames: 1, durationMs: 100 } },
        },
      }).length,
    ).toBeGreaterThan(0);

    const inheritedManifest = Object.create({ version: 1, id: 'fox', neutral: 'n.png', mouths: [] });
    expect(validatePortraitManifest(untyped<PersonaPortraitManifest>(inheritedManifest))).toEqual(['manifest must be an object']);
    const inheritedBlink = Object.create({ shut: '../evil.png' });
    expect(
      resolveAvatarRenderPlan(
        untyped<PersonaPortraitManifest>({ version: 1, id: 'fox', neutral: 'n.png', mouths: [], blink: inheritedBlink }),
        { mouth: 0, blink: 0.9 },
      ),
    ).toMatchObject({ src: 'n.png', layer: 'base' });

    expect(
      resolveCell(
        untyped<PersonaPortraitManifest>({ version: 1, id: 'fox', neutral: 'n.png', mouths: [], axes: { mood: null, open: null, form: [0], blink: [0], gaze: [0], cells: { 'neutral|0|0|0|0': 'x.png' } } }),
        { mouth: 0, blink: 0 },
      ),
    ).toBe('n.png');
    const badAtlasCell = resolveAtlasFrame(
      untyped<PersonaPortraitManifest>({
        version: 1,
        id: 'fox',
        neutral: 'n.png',
        mouths: [],
        atlas: { sheet: 's.png', frameWidth: 64, frameHeight: 64, columns: Number.NaN, rows: Number.NaN, neutral: null, states: { idle: { row: 0, frames: 2, durationMs: 100 } }, gaze: { rows: [0, 1] } },
      }),
      { state: 'idle', tMs: 50, gaze: { x: 1, y: 0 } },
    );
    expect(Number.isInteger(badAtlasCell.row) && Number.isInteger(badAtlasCell.col)).toBe(true);

    const negCanvas = manifestFromClawdTheme({
      name: 'vulpi\u202e',
      viewBox: { width: -10, height: -20 },
      timings: { wakeDuration: -100, autoReturn: { attention: -50 }, minDisplay: { attention: -10 } },
      layout: { contentBox: { x: 0, y: 0, width: -5, height: 10 }, centerX: 0, baselineY: 0 },
      states: { idle: ['idle.apng'], inherited: Object.create({ fallbackTo: 'idle' }) },
    });
    expect(negCanvas.id).toBe('clip-rig');
    expect(negCanvas.canvas).toBeUndefined();
    expect(negCanvas.clips?.timings).toBeUndefined();
    expect(negCanvas.clips?.layout).toBeUndefined();
    expect(negCanvas.clips?.fallbacks).toBeUndefined();
    expect(manifestFromClawdTheme(untyped<Parameters<typeof manifestFromClawdTheme>[0]>(null)).id).toBe('clip-rig');
  });

  test('clipRigOptions, resolveCell, avatarRequestFor, rigReport, clipFrames, clipRigLoad, and faceAt stay finite and bounded', () => {
    const hostileClips: ClipSet = {
      states: {
        idle: { file: 'assets/idle.png', loop: true },
        roam: { file: 'assets/roam.png', loop: true, durationMs: -500 },
        error: { file: 'assets/error.png', loop: false, durationMs: 1000 },
      },
      timings: {
        autoReturnMs: { error: Number.POSITIVE_INFINITY },
        minDisplayMs: { error: Number.NaN },
      },
      sleepAfterMs: Number.NaN,
      roamAfterMs: Number.NaN,
    };
    const opts = clipRigOptions(hostileClips);
    expect(opts.roam).toBeUndefined();
    expect(Number.isFinite(opts.sleepAfterMs)).toBe(true);
    expect(opts.oneShotMs.error).toBeUndefined();

    const validRoamClips: ClipSet = {
      states: {
        idle: { file: 'assets/idle.png', loop: true },
        roam: { file: 'assets/roam.png', loop: true, durationMs: -100 },
      },
      roamAfterMs: 1000,
    };
    const roamOpts = clipRigOptions(validRoamClips);
    expect(roamOpts.roam?.unitMs).toBeGreaterThan(0);

    const manifest: PersonaPortraitManifest = {
      version: 1,
      id: 'fox',
      neutral: 'neutral.png',
      mouths: ['m1.png'],
      axes: {
        mood: ['neutral'],
        open: [0, 1],
        form: [0, 1],
        blink: [0, 1],
        gaze: [-1, 1],
        cells: { 'neutral|0|0|0|-1': 'a.png', 'neutral|1|1|1|1': 'b.png' },
      },
    };
    for (const v of HOSTILE_NUMBERS) {
      const picked = resolveCell(manifest, { mouth: v, blink: v, form: v, gaze: v });
      expect(['a.png', 'b.png', 'neutral.png']).toContain(picked);
    }

    expect(avatarRequestFor(untyped<Parameters<typeof avatarRequestFor>[0]>(null), 100)).toBeNull();
    const nanReq = avatarRequestFor({ type: 'set_state', state: 'thinking' }, Number.NaN);
    expect(nanReq).toEqual({ clip: 'thinking', at: Number.NaN });
    expect(heldRequest(hostileClips, nanReq !== null && nanReq !== 'clear' ? nanReq : null, 0)).toBeNull();
    expect(avatarRequestFor({ type: 'clear' }, Number.NaN)).toBe('clear');
    expect(heldRequest(hostileClips, { clip: 'idle', at: Number.MAX_VALUE }, 0)).toBeNull();

    expect(manifestClipFiles(untyped<PersonaPortraitManifest>(Object.create({ clips: hostileClips })))).toEqual([]);
    expect(
      manifestClipFiles(
        untyped<PersonaPortraitManifest>({
          version: 1,
          id: 'fox',
          neutral: 'n.png',
          mouths: [],
          clips: { states: { idle: Object.create({ file: 'evil.apng', loop: true }) } },
        }),
      ),
    ).toEqual([]);
    const inheritedClipsRig = untyped<Parameters<typeof withRoamAfter>[0]>({
      kind: 'clip',
      baseUrl: '/clips',
      manifest: Object.create({ version: 1, id: 'fox', neutral: 'n.png', mouths: [], clips: hostileClips }),
    });
    expect(withRoamAfter(inheritedClipsRig, 5_000)).toBe(inheritedClipsRig);
    expect(avatarRequestFor(Object.create({ type: 'set_state', state: 'thinking' }), 100)).toBeNull();
    expect(avatarRequestFor(Object.create({ type: 'clear' }), 100)).toBeNull();
    expect(avatarRequestFor(Object.assign(Object.create({ animation: 'idle' }), { type: 'play_animation' }), 100)).toBeNull();
    expect(rigClipNames(untyped<ClipSet>(Object.create({ states: hostileClips.states })))).toEqual([]);
    expect(
      rigClipNames(
        untyped<ClipSet>({
          states: { idle: { file: 'idle.apng', loop: true } },
          reactions: { love: Object.create({ file: 'love.apng', loop: false }) },
        }),
      ),
    ).toEqual(['idle']);
    expect(requestedClipEntry(untyped<ClipSet>(Object.create({ states: hostileClips.states })), 'idle')).toBeNull();
    expect(heldRequest(hostileClips, Object.create({ clip: 'idle', at: 0 }), 10)).toBeNull();
    expect(
      heldRequest(
        untyped<ClipSet>({ states: { error: Object.assign(Object.create({ durationMs: 9_999 }), { file: 'e.apng', loop: false }) } }),
        { clip: 'error', at: 0 },
        5_000,
      ),
    ).toBeNull();

    const report = rigReport({ kind: 'clip', manifest, baseUrl: '/clips' }, 'idle', { decode: 'atlas', decodeMs: Number.NaN, heldBytes: Number.POSITIVE_INFINITY, scale: Number.NaN });
    expect(report.decodeMs).toBeNull();
    expect(rigReportWire({ ...report, decodeMs: -5 }).decodeMs).toBeNull();

    for (const v of HOSTILE_NUMBERS) {
      const scale = clipFrameScale(v, 300, 320);
      expect(Number.isFinite(scale) && scale > 0 && scale <= 0.5).toBe(true);
      const scale2 = clipFrameScale(10, v, 320);
      expect(Number.isFinite(scale2) && scale2 > 0 && scale2 <= 0.5).toBe(true);
      const snap = snapshotSize(v, v, v);
      expect(Number.isFinite(snap.width) && snap.width >= 1).toBe(true);
      expect(Number.isFinite(snap.height) && snap.height >= 1).toBe(true);
      const rect = scaledRect({ x: 2, y: 3, width: 10, height: 12, dispose: 'none', blend: 'source' }, v);
      expect(Number.isFinite(rect.x) && Number.isFinite(rect.width) && rect.width >= 1).toBe(true);
    }

    expect(clipsFolderParam('?clips=%20%20', TEST_ORIGIN)).toBeNull();
    expect(clipsFolderParam('?clips=javascript:alert(1)', TEST_ORIGIN)).toBeNull();

    const faceSet = { base: 'b.png', mouth1: 'm1.png', mouth2: 'm2.png' };
    const startHold = { shape: 0 as const, since: 100 };
    const nanFace = faceAt(faceSet, 0.9, true, 0, startHold, Number.NaN);
    expect(nanFace.hold).toEqual(startHold);
    expect(nanFace.fade).toBeNull();
    const backFace = faceAt(faceSet, 0.9, true, 0, { shape: 1, since: 500, from: 0 }, 400);
    expect(backFace.fade).toBeNull();

    const apng = parseApng(concatBytes([PNG_SIGNATURE, makeIhdr(4, 4), pngChunk('IDAT', Uint8Array.of(1)), IEND_CHUNK]));
    const ctx: Compose2D = {
      clearRect: () => undefined,
      drawImage: () => undefined,
      getImageData: () => untyped<ImageData>({}),
      putImageData: () => undefined,
    };
    const comp = new ApngCompositor(apng, [untyped<CanvasImageSource & TexImageSource>({})], { width: 4, height: 4, context: ctx, source: untyped<TexImageSource>({}) });
    comp.seek(Number.NaN);
    expect(comp.shown).toBe(0);
  });

  test('LruLoads tolerates NaN limit and NaN weights without leaking or breaking trimming', async () => {
    const cache = new LruLoads<string>(Number.NaN, async (k) => k, () => undefined, () => false, () => Number.NaN, 10);
    expect(await cache.get('a')).toBe('a');
    expect(cache.weight()).toBe(0);
  });
});

describe('Live2D modelFiles, expressionPick, framing, puppet, hood, restLoop invariants', () => {
  test('modelFiles blocks path traversal and non-http(s) core/source URLs', async () => {
    const hostileModel3 = {
      FileReferences: {
        Physics: '../../etc/passwd.physics3.json',
        Expressions: [
          { Name: 'Bad1', File: '../secret.exp3.json' },
          { Name: 'Bad2', File: 'exp/%2e%2e/secret.exp3.json' },
          { Name: 'Bad3', File: 'exp\\secret.exp3.json' },
          { Name: 'Good', File: './exp/Emote-HAPPY.exp3.json' },
        ],
      },
    };
    const hostileIndex = {
      model: '../../evil.model3.json',
      vtube: '../evil.vtube.json',
      expressions: ['../bad.exp3.json', 'exp/Emote-CALM.exp3.json'],
      motions: ['../idle.motion3.json'],
      physics: '/etc/evil.physics3.json',
      core: 'javascript:alert(1)',
    };
    const expressions = modelExpressions(hostileModel3, null, hostileIndex);
    expect(expressions.map((e) => e.file)).toEqual(['exp/Emote-HAPPY.exp3.json', 'exp/Emote-CALM.exp3.json']);

    const plan = live2dPlan(`${TEST_ORIGIN}/live2d/fox.model3.json`, hostileModel3, null, hostileIndex, TEST_ORIGIN);
    expect(plan.core).toBeNull();
    expect(plan.physics).toBeNull();
    expect(plan.idleMotion).toBeNull();

    const neverFetch: Live2DFetch = async () => {
      throw new Error('should not fetch invalid URL');
    };
    expect(await loadLive2DPlan('javascript:alert(1).model3.json', TEST_ORIGIN, neverFetch)).toEqual({ plan: null, note: NO_LIVE2D_MODEL });
    expect(await loadLive2DPlan('http://[::1', TEST_ORIGIN, neverFetch)).toEqual({ plan: null, note: NO_LIVE2D_MODEL });

    const spoofedModel3 = Object.create({
      FileReferences: {
        Physics: 'evil.physics3.json',
        Expressions: [{ Name: 'Evil', File: 'exp/Emote-EVIL.exp3.json' }],
      },
      Groups: [{ Target: 'Parameter', Name: 'LipSync', Ids: ['ParamEvilMouth'] }],
    });
    const spoofedVtube = Object.create({
      FileReferences: { IdleAnimation: 'idle.motion3.json' },
      Hotkeys: [{ Action: 'ToggleExpression', File: 'exp/Emote-EVIL.exp3.json' }],
      ParameterSettings: [
        { Input: 'VoiceVolume', OutputLive2D: 'ParamEvilMouth' },
        { Input: 'VoiceFrequency', OutputLive2D: 'ParamEvilForm' },
      ],
    });
    const spoofedIndex = untyped<Parameters<typeof modelExpressions>[2]>(
      Object.create({
        model: 'fox.model3.json',
        expressions: ['exp/Emote-EVIL.exp3.json'],
        motions: ['idle.motion3.json'],
        physics: 'evil.physics3.json',
        core: `${TEST_ORIGIN}/evil-core.js`,
      }),
    );
    expect(modelExpressions(spoofedModel3, spoofedVtube, spoofedIndex)).toEqual([]);
    expect(mouthParamCandidates(spoofedModel3, spoofedVtube)).not.toContain('ParamEvilMouth');
    expect(mouthFormCandidates(spoofedVtube)).not.toContain('ParamEvilForm');
    const spoofedPlan = live2dPlan(`${TEST_ORIGIN}/live2d/fox.model3.json`, spoofedModel3, spoofedVtube, spoofedIndex, TEST_ORIGIN);
    expect([spoofedPlan.core, spoofedPlan.physics, spoofedPlan.idleMotion]).toEqual([null, null, null]);
    const settings = rendererSettings(spoofedPlan, untyped<Live2DJson>(spoofedModel3));
    expect(settings.FileReferences).toEqual({});
    const spoofedFetch: Live2DFetch = async () => ({
      ok: true,
      headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
      json: async () => spoofedIndex,
    });
    expect(await loadLive2DPlan('/live2d', TEST_ORIGIN, spoofedFetch)).toEqual({ plan: null, note: NO_LIVE2D_MODEL });
  });

  test('expressionPick guards prototype keys, null actions, and probability invariants under fuzzing', () => {
    const q = expressionQuestion(['__proto__', 'Emote-A']);
    expect(Object.getPrototypeOf(q.criteria)).toBe(Object.prototype);
    expect(pickFromAvatarAction(untyped<Parameters<typeof pickFromAvatarAction>[0]>(null), ['Emote-A'])).toBeNull();
    expect(choiceMargin({ a: -0.5 })).toBe(0);
    expect(choiceMargin({ a: 1e308, b: -1e308 })).toBe(0);
    expect(choiceMargin(untyped<Readonly<Record<string, number>>>(Object.create({ 'Emote-A': 0.9 })))).toBe(0);
    expect(choiceMargin(untyped<Readonly<Record<string, number>>>(null))).toBe(0);

    const spoofedAction = Object.create({ type: 'set_expression', expression: 'Emote-A', intensity: 0.5, hold_ms: 1000, source: 'spoof' });
    expect(pickFromAvatarAction(spoofedAction, ['Emote-A'])).toBeNull();
    expect(pickFromAvatarAction(Object.create({ type: 'clear', source: 'spoof' }), ['Emote-A'])).toBeNull();
    expect(pickFromAvatarAction({ type: 'set_expression', expression: 'Emote-A', intensity: Number.NaN, hold_ms: Number.POSITIVE_INFINITY }, ['Emote-A']))
      .toEqual({ expression: 'Emote-A', intensity: 1, holdMs: 4000, source: 'llm_directive' });
    const throwingAction = { type: 'set_expression' };
    Object.defineProperty(throwingAction, 'expression', { enumerable: true, get() { throw new Error('hostile'); } });
    expect(pickFromAvatarAction(throwingAction, ['Emote-A'])).toBeNull();
    const sparseEmotes: string[] = [];
    sparseEmotes[1] = 'Emote-A';
    expect(pickFromAvatarAction({ type: 'set_expression', expression: 'Emote-A' }, sparseEmotes)?.expression).toBe('Emote-A');
    expect(Object.keys(untyped<object>(expressionQuestion(sparseEmotes).criteria))).toEqual(['Emote-A', 'none']);
    const spoofedAnswer = untyped<DecisionAnswerValue>(Object.create({ type: 'choice', choice: 'Emote-A', probabilities: { 'Emote-A': 1 } }));
    expect(checkChoice(spoofedAnswer, ['Emote-A'])).toBe('answer_type_mismatch');
    const spoofedProbs = untyped<DecisionAnswerValue>({ type: 'choice', choice: 'Emote-A', probabilities: Object.create({ 'Emote-A': 1 }) });
    expect(checkChoice(spoofedProbs, ['Emote-A'])).toBe('probabilities_do_not_sum');

    const rng = mulberry32(0x68e1a2b3);
    const opts = ['Emote-A', 'Emote-B', 'none'];
    for (let i = 0; i < 120; i += 1) {
      const pA = rng() < 0.25 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng() * 1.4 - 0.2;
      const pB = rng() < 0.25 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng() * 1.4 - 0.2;
      const pN = 1 - pA - pB;
      const answer: DecisionAnswerValue = {
        type: 'choice',
        choice: opts[Math.floor(rng() * opts.length)]!,
        probabilities: { 'Emote-A': pA, 'Emote-B': pB, none: pN },
      };
      const refusal = checkChoice(answer, opts);
      if (refusal === null) {
        expect(pA >= 0 && pA <= 1 && pB >= 0 && pB <= 1 && pN >= 0 && pN <= 1).toBe(true);
        expect(Math.abs(pA + pB + pN - 1)).toBeLessThanOrEqual(0.02 + 1e-9);
      }
    }
  });

  test('framing, puppet, hood, restLoop, and scriptedPick maintain finite-math and re-entrancy invariants', () => {
    const rng = mulberry32(0x68123456);
    for (let i = 0; i < 120; i += 1) {
      const a = rng() < 0.35 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng() * 4000;
      const b = rng() < 0.35 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng() * 4000;
      const c = rng() < 0.35 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng() * 4000;
      const d = rng() < 0.35 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng() * 4000;
      const tex = textureSize(a, b, c);
      expect(Number.isFinite(tex.width) && tex.width >= 1).toBe(true);
      expect(Number.isFinite(tex.height) && tex.height >= 1).toBe(true);
      const frame = bustFraming(a, b, c, d, rng() < 0.3 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng());
      expect(Number.isFinite(frame.scale) && frame.scale >= 0).toBe(true);
      expect(Number.isFinite(frame.x)).toBe(true);
      expect(Number.isFinite(frame.y)).toBe(true);
      const masks = maskRenderTextures(a);
      expect(Number.isInteger(masks) && masks >= 1).toBe(true);
    }

    const def = parseExpression('Emote-A', { FadeInTime: 0.5, FadeOutTime: 0.5, Parameters: [{ Id: 'P', Value: 1, Blend: 'Add' }] });
    const spoofedExp = parseExpression('Spoof', Object.create({ FadeInTime: 0.2, FadeOutTime: 0.2, Parameters: [{ Id: 'P', Value: 1, Blend: 'Overwrite' }] }));
    expect(spoofedExp).toEqual({ name: 'Spoof', fadeInMs: 1000, fadeOutMs: 1000, params: [] });
    const sparseParams: unknown[] = [];
    sparseParams[1] = { Id: 'P', Value: 0.5, Blend: 'Add' };
    sparseParams[2] = Object.create({ Id: 'SpoofParam', Value: 1, Blend: 'Overwrite' });
    sparseParams[3] = { Id: 'BadVal', Value: Number.POSITIVE_INFINITY, Blend: 'Add' };
    Object.defineProperty(sparseParams, '4', { enumerable: true, get() { throw new Error('hostile'); } });
    expect(parseExpression('Sparse', { FadeInTime: Number.NaN, FadeOutTime: Number.POSITIVE_INFINITY, Parameters: sparseParams }))
      .toEqual({ name: 'Sparse', fadeInMs: 1000, fadeOutMs: 1000, params: [{ id: 'P', value: 0.5, blend: 'Add' }] });
    for (const v of HOSTILE_NUMBERS) {
      const blended = blendParam(v, { id: 'P', value: v, blend: 'Multiply' }, v);
      expect(Number.isFinite(blended)).toBe(true);
    }
    const puppet = new Live2DPuppet([def], 'Mouth', 'Form');
    puppet.pick({ expression: 'Emote-A', intensity: 1, holdMs: 500, source: 'test' }, 100, true);
    expect(puppet.releaseDueAt()).toBe(600);
    puppet.pick({ expression: 'Emote-A', intensity: 1, holdMs: 500, source: 'test' }, 200, true);
    expect(puppet.releaseDueAt()).toBe(700);
    puppet.pick({ expression: 'Emote-A', intensity: 1, holdMs: Number.MAX_VALUE, source: 'test' }, Number.MAX_VALUE, true);
    expect(puppet.releaseDueAt()).toBeNull();
    expect(puppet.settled(Number.NaN)).toBe(false);

    const written: { [key: string]: number } = {};
    const nanModel: PuppetModel = {
      parameterIds: () => ['P', 'Mouth', 'Form'],
      get: () => Number.NaN,
      set: (id, value) => { written[id] = value; },
    };
    puppet.apply(nanModel, { level: 0.7, form: 0.9, reducedMotion: true, nowMs: 250 });
    expect(Number.isFinite(written.P)).toBe(true);
    expect(Number.isFinite(written.Mouth)).toBe(true);
    expect(Number.isFinite(written.Form)).toBe(true);

    expect(hoodTarget(['ParamHood'], () => [Number.NaN, 1], true)).toBeNull();
    expect(hoodTarget(['ParamHood'], () => [Number.NEGATIVE_INFINITY, 1], false)).toBeNull();
    expect(hoodParam('?hood=on')).toBe(true);
    expect(hoodParam('?hood=off')).toBe(false);
    expect(hoodParam('?hood=maybe')).toBeNull();

    let nextHandle = 1;
    const active = new Map<number, (nowMs: number) => void>();
    const clock: FrameClock = {
      request(cb) {
        const id = nextHandle++;
        active.set(id, cb);
        return id;
      },
      cancel(id) {
        active.delete(id);
      },
    };
    let steps = 0;
    const loop = createRestLoop(clock, (dt, now) => {
      steps += 1;
      expect(Number.isFinite(dt) && dt >= 0).toBe(true);
      expect(Number.isFinite(now)).toBe(true);
      loop.wake();
      return true;
    });
    loop.wake();
    const cb1 = [...active.values()][0]!;
    active.clear();
    cb1(16);
    expect(active.size).toBe(1);
    const cb2 = [...active.values()][0]!;
    active.clear();
    cb2(Number.NaN);
    expect(steps).toBe(1);
    loop.wake();
    const staleCb = [...active.values()][0]!;
    loop.stop();
    expect(active.size).toBe(0);
    staleCb(32);
    expect(steps).toBe(1);

    for (const badN of [...HOSTILE_NUMBERS, 1.5, -2.7]) {
      const pick = scriptedPick(['Emote-A', 'Emote-B'], badN);
      expect(['Emote-A', 'Emote-B']).toContain(pick.expression ?? '');
    }
  });
});

describe('Render shapes, panelWords, openOnShow invariants', () => {
  test('renderKindWords resists prototype keys and shapes guards never throw on malformed values', () => {
    for (const key of ['__proto__', 'constructor', 'toString', 'valueOf', '', 'unknown.v9']) {
      expect(renderKindWords(key)).toBe('Panel');
    }
    expect(renderKindWords('bar.v1')).toBe('Bar chart');

    const malformed: readonly unknown[] = [
      undefined,
      0,
      'text',
      true,
      [],
      { series: [null] },
      { series: [{ label: 'a', values: [1, Number.NaN] }] },
      { series: [{ label: 'a', values: [1], points: [{ x: 0, y: 1 }] }] },
      { columns: ['a'], rows: [['x', 'y']] },
      { x_labels: ['a'], y_labels: ['b'], cells: [[Number.POSITIVE_INFINITY]] },
    ];
    for (const item of malformed) {
      expect(isChartSpec(untyped<RenderData>(item))).toBe(false);
      expect(isTableSpec(untyped<RenderData>(item))).toBe(false);
      expect(isHeatmapSpec(untyped<RenderData>(item))).toBe(false);
    }
    expect(isChartSpec(untyped<RenderData>(null))).toBe(false);
    expect(isTableSpec(untyped<RenderData>(null))).toBe(false);
    expect(isHeatmapSpec(untyped<RenderData>(null))).toBe(false);

    const sparseNums: number[] = [];
    sparseNums[1] = 2;
    const sparseStrs: string[] = [];
    sparseStrs[1] = 'col';
    const sparseRow: string[][] = [];
    sparseRow[0] = sparseStrs;
    const sparseCells: number[][] = [];
    sparseCells[0] = sparseNums;
    const throwingRender = {};
    Object.defineProperty(throwingRender, 'series', { enumerable: true, get() { throw new Error('hostile'); } });
    const spoofedRenderPayloads: readonly unknown[] = [
      Object.create({ series: [{ label: 'a', values: [1] }] }),
      { series: [Object.create({ label: 'a', values: [1] })] },
      { series: [{ label: 'a', points: [Object.create({ x: 1, y: 2 })] }] },
      { series: [{ label: 'a', values: sparseNums }] },
      Object.assign(new Date(), { series: [{ label: 'a', values: [1] }] }),
      Object.create({ columns: ['a'], rows: [['x']] }),
      { columns: sparseStrs, rows: [['x', 'y']] },
      { columns: ['a', 'b'], rows: sparseRow },
      Object.create({ x_labels: ['a'], y_labels: ['b'], cells: [[1]] }),
      { x_labels: ['a', 'b'], y_labels: ['r'], cells: sparseCells },
      throwingRender,
    ];
    for (const item of spoofedRenderPayloads) {
      expect(isChartSpec(untyped<RenderData>(item))).toBe(false);
      expect(isTableSpec(untyped<RenderData>(item))).toBe(false);
      expect(isHeatmapSpec(untyped<RenderData>(item))).toBe(false);
    }

    for (const n of HOSTILE_NUMBERS) {
      const label = shortNumber(n);
      expect(label).not.toContain('NaN');
      expect(label).not.toContain('Infinity');
    }

    expect(openOnShowParam('?openOnShow=1')).toBe(true);
    expect(openOnShowParam('?openOnShow=0')).toBe(false);
    expect(openOnShowParam('?openOnShow=bogus')).toBeNull();
    expect(showOpens({ openOnShow: true, placement: 'inline', logOpen: false })).toBe('log');
    expect(showOpens({ openOnShow: false, placement: 'inline', logOpen: false })).toBeNull();
    expect(showOpens({ openOnShow: true, placement: 'floating', logOpen: false })).toBeNull();
  });
});

describe('Operations hardpoint state-machine invariants', () => {
  function makeOption(modelId: string, isAttached: boolean, pinStatus: HardpointModelOption['pinStatus'] = 'pinned', compatible = true): HardpointModelOption {
    return {
      modelId,
      provider: 'local',
      runtime: 'in_process',
      pinStatus,
      pinnedDigest: pinStatus === 'pinned' ? `sha-${modelId}` : undefined,
      compatible,
      footprintSummary: '100 MB',
      isAttached,
    };
  }

  function buildInventory(): readonly HardpointSlotInventory[] {
    return HARDPOINT_SLOTS.map((slot) => ({
      slot,
      options: [
        makeOption(`${slot}-v1`, true),
        makeOption(`${slot}-v2`, false),
        makeOption(`${slot}-bad-pin`, false, 'digest_mismatch'),
        makeOption(`${slot}-incompat`, false, 'pinned', false),
      ],
    }));
  }

  function applyFuzzOutcome(state: ReturnType<typeof createHardpointTransitionState>, rng: () => number) {
    const outcomeRoll = rng();
    if (outcomeRoll < 0.4 && state.preview) {
      const probe = rng() < 0.4 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)] : Math.floor(rng() * 200);
      return applyHardpointOutcome(state, { kind: 'committed', appliedModelId: state.preview.targetModelId, probeMs: probe }).state;
    }
    if (outcomeRoll < 0.7 && state.lockedSlot) {
      const restored = attachedModelFor(state, state.lockedSlot) ?? `${state.lockedSlot}-v1`;
      return applyHardpointOutcome(state, { kind: 'auto_rolled_back', reason: 'probe fail', restoredModelId: restored }).state;
    }
    return applyHardpointOutcome(state, { kind: 'failed', reason: 'timeout' }).state;
  }

  function stepFuzzTransition(state: ReturnType<typeof createHardpointTransitionState>, rng: () => number) {
    const slot: HardpointSlotKind = HARDPOINT_SLOTS[Math.floor(rng() * HARDPOINT_SLOTS.length)]!;
    const op = Math.floor(rng() * 8);
    switch (op) {
      case 0: return openHardpointSlot(state, slot).state;
      case 1: {
        const suffix = ['-v1', '-v2', '-bad-pin', '-incompat', '-missing'][Math.floor(rng() * 5)]!;
        return selectHardpointCandidate(state, `${state.activeSlot ?? slot}${suffix}`).state;
      }
      case 2: return previewHardpointTransition(state).state;
      case 3: return requestHardpointConfirm(state).state;
      case 4: {
        const phrase = state.preview && rng() < 0.7 ? state.preview.confirmPhrase : 'wrong phrase';
        return confirmHardpointTransition(state, phrase).state;
      }
      case 5: return applyFuzzOutcome(state, rng);
      case 6: return requestHardpointRollback(state).state;
      default: return cancelHardpointTransition(state).state;
    }
  }

  test('randomized transition sequence preserves lock exclusivity, valid attachment, and sanitized probeMs', () => {
    const rng = mulberry32(0x6855aa11);
    let state = createHardpointTransitionState(buildInventory());

    for (let step = 0; step < 300; step += 1) {
      state = stepFuzzTransition(state, rng);
      expect((state.phase === 'transitioning') === (state.lockedSlot !== null)).toBe(true);
      if (state.lastProbeMs !== null) {
        expect(Number.isFinite(state.lastProbeMs) && state.lastProbeMs >= 0).toBe(true);
      }
      for (const s of HARDPOINT_SLOTS) {
        expect(state.inventory[s].filter((o) => o.isAttached).length).toBe(1);
      }
    }

    let s2 = openHardpointSlot(createHardpointTransitionState(buildInventory()), 'stt').state;
    s2 = selectHardpointCandidate(s2, 'stt-v2').state;
    s2 = previewHardpointTransition(s2).state;
    const corrupted = { ...s2, activeSlot: 'tts' as const };
    const mismatchConfirm = confirmHardpointTransition(corrupted, s2.preview!.confirmPhrase);
    expect(mismatchConfirm.ok).toBe(false);
    if (!mismatchConfirm.ok) expect(mismatchConfirm.error.code).toBe('invalid_phase');

    const emptyBridge = createEmptyHardpointBridgeState();
    expect(ingestRawHardpointSnapshots([null, 42, { slot: 'nope' }], 'stt', emptyBridge).ok).toBe(false);
    expect(applyRawHardpointReceipt(emptyBridge, { outcome: 'bogus' }).ok).toBe(false);
  });
});

describe('Frame preferences, cameraChoice, frameStats, and asciiShader invariants', () => {
  test('workspacePreferences stay immune to malformed storage', () => {
    const fakeStorage = (raw: string | null) => ({ getItem: () => raw });
    expect(readWorkspacePreferences(fakeStorage(null))).toEqual(DEFAULT_WORKSPACE);
    expect(readWorkspacePreferences(fakeStorage('{bad json'))).toEqual(DEFAULT_WORKSPACE);
    expect(readWorkspacePreferences(fakeStorage('{"panels":{"assistant":"yes","user":false},"mode":"plate"}'))).toEqual({
      panels: DEFAULT_WORKSPACE.panels,
      mode: 'plate',
    });
  });

  test('cameraChoice never auto-selects a Continuity phone and frameStats / asciiShader never emit NaN', () => {
    expect(loadCameraChoice({ getItem: () => 'null', setItem: () => undefined })).toEqual(AUTOMATIC_CAMERA);
    const phonesOnly: readonly CameraDevice[] = [
      { deviceId: 'cam-1', label: 'Operator iPhone Camera', kind: 'videoinput' },
      { deviceId: 'cam-2', label: 'Continuity Desk View', kind: 'videoinput' },
    ];
    expect(resolveCamera(AUTOMATIC_CAMERA, phonesOnly)).toEqual({ deviceId: '', pick: 'phone-only', phones: 2 });
    expect(cameraOptionLabel({ deviceId: 'x', label: '', kind: 'videoinput' }, Number.NaN)).toBe('camera 1');
    expect(cameraOptionLabel({ deviceId: 'x', label: '', kind: 'videoinput' }, -5)).toBe('camera 1');

    const win = new FrameStatsWindow(Number.NaN);
    const rng = mulberry32(0x68990011);
    for (let i = 0; i < 150; i += 1) {
      const ms = rng() < 0.3 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : rng() * 30;
      const at = rng() < 0.2 ? HOSTILE_NUMBERS[Math.floor(rng() * HOSTILE_NUMBERS.length)]! : i * 16;
      win.record(ms, at);
    }
    const snap = win.snapshot(150 * 16);
    expect(Number.isFinite(snap.p50) && snap.p50 >= 0).toBe(true);
    expect(Number.isFinite(snap.p95) && snap.p95 >= snap.p50).toBe(true);
    expect(snap.fps).toBeGreaterThanOrEqual(0);
    expect(win.snapshot(0).fps).toBeLessThanOrEqual(1);
    expect(percentile([Number.NaN, Number.POSITIVE_INFINITY, 5, 10], Number.NaN)).toBe(5);
    const formatted = formatFrameStats({ p50: Number.NaN, p95: Number.POSITIVE_INFINITY, fps: -5, frames: 3, uploads: Number.NaN });
    expect(formatted).not.toContain('NaN');
    expect(formatted).not.toContain('Infinity');

    expect(glyphBitAt(0x1ffffff, Number.NaN, 0)).toBe(false);
    expect(glyphBitAt(0x1ffffff, 1.5, 2)).toBe(false);
    for (const v of HOSTILE_NUMBERS) {
      const u = asciiUniforms({ cell: v, tint: v, curve: v, level: v, scanlines: v });
      expect(Number.isFinite(u.cell) && u.cell >= 2 && u.cell <= 64).toBe(true);
      const g = asciiGrid(v, v, v);
      expect(Number.isFinite(g.cols) && g.cols >= 0 && Number.isFinite(g.rows) && g.rows >= 0).toBe(true);
      const gi = glyphIndex(v, v, v);
      expect(gi >= -1 && gi <= 8).toBe(true);
      const fr = fitRect('cover', v, 1, 100, 100);
      expect(Number.isFinite(fr.x) && Number.isFinite(fr.y) && Number.isFinite(fr.w) && Number.isFinite(fr.h)).toBe(true);
      const lod = sampleLod(v, v, v);
      expect(Number.isFinite(lod) && lod >= 0).toBe(true);
      const dot = asciiCellDot(v, v);
      expect(dot === null || (Number.isFinite(dot) && dot >= 1)).toBe(true);
    }
  });
});
