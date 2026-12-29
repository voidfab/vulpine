import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { rigReportControl, STILL_LIFE } from '@voidfab/vulpine-voice-client/presentation';

import type { PortraitReading } from '../src/frame/types';
import { atlasCellStyle } from '../src/portrait/AtlasPortrait';
import { vocabularyFor } from '../src/portrait/avatarRequest';
import {
  buildFoxDrawState,
  CANVAS_FOX_STATES,
  drawFox,
  eyeModeForAnimState,
  resolveCanvasFoxState,
} from '../src/portrait/canvasFox';
import {
  atlasStateFor,
  resolveAtlasFrame,
  validatePortraitManifest,
  type PersonaPortraitManifest,
} from '../src/portrait/manifest';
import {
  drawMatrixFace,
  FACS_MUSCLES,
  MATRIX_EXPRESSIONS,
  resolveMatrixExpression,
  resolveMatrixMuscles,
  sampleMatrixDots,
} from '../src/portrait/matrixFace';
import { PortraitScreen } from '../src/portrait/PortraitScreen';
import { portraitSetting } from '../src/portrait/portraitSetting';
import {
  clearHeldReaction,
  EMPTY_REACTION_SLOT,
  gaze9Cell,
  reactionForStatus,
  readReaction,
  showReaction,
} from '../src/portrait/reactions';
import { CANVAS_FOX_RIG, MATRIX_FACE_RIG, rigReport, rigReportWire, type VigilRig } from '../src/portrait/rig';

const ORIGIN = 'http://127.0.0.1:28794';

const foxAtlasManifest: PersonaPortraitManifest = {
  version: 1,
  id: 'codex-fox',
  neutral: 'sheet.png',
  mouths: [],
  atlas: {
    sheet: 'fox-atlas.png',
    frameWidth: 192,
    frameHeight: 208,
    columns: 8,
    rows: 11,
    neutral: { row: 0, col: 0 },
    states: {
      idle: { row: 0, frames: 6, durationMs: 5500, loop: true },
      waving: { row: 3, frames: 4, durationMs: 700, iterations: 2 },
      jumping: { row: 4, frames: 5, durationMs: 840, iterations: 2 },
      failed: { row: 5, frames: 8, durationMs: 1220, iterations: 2 },
      waiting: { row: 6, frames: 4, durationMs: 1200, loop: true },
      running: { row: 7, frames: 6, durationMs: 720, loop: true },
      review: { row: 8, frames: 4, durationMs: 1400, loop: true },
    },
    gaze: { rows: [9, 10] },
  },
};

function mockCanvas2D() {
  let draws = 0;
  const noop = () => { draws += 1; };
  const ctx: Partial<CanvasRenderingContext2D> = {
    clearRect: noop,
    fillRect: noop,
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    fill: noop,
    stroke: noop,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
  };
  return {
    ctx: ctx as CanvasRenderingContext2D,
    count: () => draws,
  };
}

const baseReading: PortraitReading = {
  set: { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png' },
  name: 'Vulpi',
  level: 0.4,
  active: true,
  state: 'idle',
};

describe('sprite atlas manifest, resolver, and AtlasPortrait', () => {
  test('validates sound atlas and rejects traversal, out-of-bounds rows, and invalid timings', () => {
    expect(validatePortraitManifest(foxAtlasManifest)).toEqual([]);
    const broken: PersonaPortraitManifest = {
      ...foxAtlasManifest,
      atlas: {
        ...foxAtlasManifest.atlas!,
        sheet: '../escape.png',
        neutral: { row: 12, col: 0 },
        states: { bad: { row: 11, frames: 9, durationMs: 0, iterations: -1 } },
        gaze: { rows: [9, 20] },
      },
    };
    const problems = validatePortraitManifest(broken);
    expect(problems.some((p) => p.includes('relative to the rig folder'))).toBe(true);
    expect(problems).toContain('atlas neutral cell is out of bounds');
    expect(problems).toContain('atlas state bad row is out of bounds');
    expect(problems).toContain('atlas state bad frames must be 1..8');
    expect(problems).toContain('atlas state bad has a bad duration');
    expect(problems).toContain('atlas state bad has bad iterations');
    expect(problems).toContain('atlas gaze rows are out of bounds');
  });

  test('maps ToolActivityKind/outcome to atlas state and resolves frames, iterations, and gaze', () => {
    expect(atlasStateFor({ phase: 'idle', activity: 'editing', outcome: 'running' })).toBe('running');
    expect(atlasStateFor({ phase: 'idle', activity: 'searching', outcome: 'running' })).toBe('review');
    expect(atlasStateFor({ phase: 'idle', activity: 'approval_wait', outcome: 'running' })).toBe('waiting');
    expect(atlasStateFor({ phase: 'idle', activity: 'working', outcome: 'success' })).toBe('jumping');
    expect(atlasStateFor({ phase: 'idle', activity: 'working', outcome: 'error' })).toBe('failed');
    expect(atlasStateFor({ phase: 'idle', activity: null, outcome: null }, true)).toBe('waving');
    expect(atlasStateFor({ phase: 'idle', activity: null, outcome: null })).toBe('idle');

    expect(resolveAtlasFrame(foxAtlasManifest, { state: 'running', tMs: 0 })).toEqual({ row: 7, col: 0 });
    expect(resolveAtlasFrame(foxAtlasManifest, { state: 'running', tMs: 360 })).toEqual({ row: 7, col: 3 });
    expect(resolveAtlasFrame(foxAtlasManifest, { state: 'waving', tMs: 1400 })).toEqual({ row: 0, col: 0 });
    expect(resolveAtlasFrame(foxAtlasManifest, { state: 'unknown', tMs: 100 })).toEqual({ row: 0, col: 0 });

    const gazeRight = resolveAtlasFrame(foxAtlasManifest, { state: 'idle', tMs: 0, gaze: { x: 1, y: 0 } });
    expect([9, 10]).toContain(gazeRight.row);
    expect(gazeRight.col).toBeGreaterThanOrEqual(0);
    expect(gazeRight.col).toBeLessThan(8);
  });

  test('renders AtlasPortrait with sprite background-position, vocabulary, and wire-safe rig report', () => {
    const rig: VigilRig = { kind: 'atlas', manifest: foxAtlasManifest, baseUrl: '/atlas' };
    const html = renderToStaticMarkup(
      <PortraitScreen
        reading={{ ...baseReading, rig, state: 'thinking', activity: 'approval_wait', tool: 'running' }}
        role="support"
        tick={0}
        reducedMotion={false}
      />,
    );
    expect(html).toContain('data-rig="atlas"');
    expect(html).toContain('data-rig-state="waiting"');
    expect(html).toContain('data-atlas-row="6"');
    expect(html).toContain('data-reaction="surprised"');
    expect(atlasCellStyle(foxAtlasManifest.atlas!, '/atlas/fox-atlas.png', 6, 0).backgroundSize).toBe('800% 1100%');
    expect(vocabularyFor(rig).play_animation).toContain('running');
    expect(rigReportControl(rigReportWire(rigReport(rig, 'waiting')))).toEqual({
      type: 'rig_report',
      kind: 'portrait',
      manifest_id: 'codex-fox',
      state: 'waiting',
      decode: 'atlas',
    });
  });
});

describe('9-gaze directions and priority reaction slot', () => {
  test('gaze9Cell maps 2D gaze vectors onto the 3x3 grid and respects deadzone', () => {
    expect(gaze9Cell({ x: 0, y: 0 })).toEqual({ row: 1, col: 1, name: 'center' });
    expect(gaze9Cell({ x: -0.8, y: 0.8 })).toEqual({ row: 0, col: 0, name: 'up-left' });
    expect(gaze9Cell({ x: 0.8, y: -0.8 })).toEqual({ row: 2, col: 2, name: 'down-right' });
    expect(gaze9Cell({ x: Number.NaN, y: Number.POSITIVE_INFINITY })).toEqual({ row: 1, col: 1, name: 'center' });
  });

  test('showReaction enforces priority arbitration and user-cleared held reactions', () => {
    const high = showReaction(EMPTY_REACTION_SLOT, 'surprised', 2000, 4, 100, true);
    expect(readReaction(high, 50_000)).toBe('surprised');
    const refused = showReaction(high, 'sparkle', 1000, 1, 200);
    expect(readReaction(refused, 200)).toBe('surprised');
    const released = clearHeldReaction(high, 1000);
    expect(readReaction(released, 1200)).toBe('surprised');
    expect(readReaction(released, 1700)).toBeNull();
    expect(reactionForStatus({ phase: 'idle', activity: 'approval_wait', outcome: 'running' })?.hold).toBe(true);
    expect(reactionForStatus({ phase: 'idle', activity: 'working', outcome: 'error' })?.reaction).toBe('dizzy');
  });
});

describe('procedural canvas fox rig', () => {
  test('resolves closed animState vocabulary, eye mode, DrawState, and draws cleanly', () => {
    expect(CANVAS_FOX_STATES).toEqual(['idle', 'listening', 'thinking', 'speaking', 'happy', 'surprised', 'sleeping']);
    expect(resolveCanvasFoxState({ phase: 'speaking', activity: null, outcome: null })).toBe('speaking');
    expect(resolveCanvasFoxState({ phase: 'idle', activity: 'working', outcome: 'success' })).toBe('happy');
    expect(resolveCanvasFoxState({ phase: 'asleep', activity: null, outcome: null })).toBe('sleeping');
    expect(resolveCanvasFoxState({ phase: 'idle', activity: null, outcome: null }, { clip: 'surprised', at: 1 })).toBe('surprised');
    expect(eyeModeForAnimState('happy')).toBe('happy');
    expect(eyeModeForAnimState('sleeping')).toBe('sleeping');

    const speakingState = buildFoxDrawState('speaking', STILL_LIFE, 0.8, 1.2, false);
    expect(speakingState.bodyStretch).toBeGreaterThan(1);
    const reducedState = buildFoxDrawState('speaking', { ...STILL_LIFE, gaze: { x: 0.9, y: 0.5 } }, 0.9, 5, true);
    expect(reducedState.eyeOffsetX).toBe(0);
    expect(reducedState.bodyStretch).toBe(1);

    const stub = mockCanvas2D();
    drawFox(stub.ctx, speakingState, 160, 192);
    expect(stub.count()).toBeGreaterThan(20);
  });

  test('wires into PortraitScreen, portraitSetting, vocabularyFor, and rigReport', () => {
    expect(portraitSetting({ env: {}, search: '?portrait=canvas', origin: ORIGIN })).toEqual({ kind: 'canvas' });
    const html = renderToStaticMarkup(
      <PortraitScreen reading={{ ...baseReading, rig: CANVAS_FOX_RIG, state: 'speaking' }} role="support" tick={0} reducedMotion={false} />,
    );
    expect(html).toContain('data-rig="canvas"');
    expect(html).toContain('data-rig-state="speaking"');
    expect(vocabularyFor(CANVAS_FOX_RIG).play_animation).toEqual([...CANVAS_FOX_STATES]);
    expect(rigReportControl(rigReportWire(rigReport(CANVAS_FOX_RIG, 'speaking')))).toEqual({
      type: 'rig_report',
      kind: 'portrait',
      manifest_id: 'fox-canvas',
      state: 'speaking',
    });
  });
});

describe('12-FACS dot-matrix face rig', () => {
  test('resolves 12 bounded FACS muscles, samples dot geometry, and draws cleanly', () => {
    expect(FACS_MUSCLES).toHaveLength(12);
    expect(MATRIX_EXPRESSIONS).toHaveLength(10);
    expect(resolveMatrixExpression({ phase: 'thinking', activity: null, outcome: null })).toBe('thinking');
    expect(resolveMatrixExpression({ phase: 'idle', activity: null, outcome: null }, { clip: 'tender', at: 1 })).toBe('tender');

    const muscles = resolveMatrixMuscles({ expression: 'happy', mouthOpen: 0.75, mouthForm: 0.1, blink: 0.4 });
    expect(muscles.jaw_open).toBe(0.75);
    expect(muscles.lip_pucker).toBeGreaterThan(0.5);
    expect(muscles.lip_smile).toBe(0.85);
    expect(muscles.eye_blink).toBe(0.4);
    for (const k of FACS_MUSCLES) {
      expect(muscles[k]).toBeGreaterThanOrEqual(0);
      expect(muscles[k]).toBeLessThanOrEqual(1);
    }

    const dots = sampleMatrixDots(muscles, { x: 0.2, y: -0.1 });
    expect(dots.length).toBeGreaterThan(40);
    const stub = mockCanvas2D();
    drawMatrixFace(stub.ctx, muscles, { x: 0, y: 0 }, 160, 192);
    expect(stub.count()).toBeGreaterThan(40);
  });

  test('wires into PortraitScreen, portraitSetting, vocabularyFor, and rigReport', () => {
    expect(portraitSetting({ env: {}, search: '?portrait=matrix', origin: ORIGIN })).toEqual({ kind: 'matrix' });
    const html = renderToStaticMarkup(
      <PortraitScreen reading={{ ...baseReading, rig: MATRIX_FACE_RIG, state: 'thinking' }} role="support" tick={0} reducedMotion={false} />,
    );
    expect(html).toContain('data-rig="matrix"');
    expect(html).toContain('data-rig-state="thinking"');
    expect(vocabularyFor(MATRIX_FACE_RIG).set_expression).toEqual([...MATRIX_EXPRESSIONS]);
    expect(rigReportControl(rigReportWire(rigReport(MATRIX_FACE_RIG, 'thinking')))).toEqual({
      type: 'rig_report',
      kind: 'portrait',
      manifest_id: 'matrix-face',
      state: 'thinking',
    });
  });

  test('hardens matrixFace against prototype keys, non-finite inputs, and null/hostile arguments', () => {
    const untyped = <T,>(raw: unknown): T => {
      return raw as T;
    };
    const protoAvatar = Object.create({ clip: 'happy', at: 1 });
    const protoInput = Object.create({ phase: 'asleep', activity: 'approval_wait', outcome: 'error' });
    expect(resolveMatrixExpression(protoInput, protoAvatar)).toBe('neutral');
    expect(resolveMatrixExpression(untyped<Parameters<typeof resolveMatrixExpression>[0]>(null), null)).toBe('neutral');
    expect(resolveMatrixExpression({ phase: 'idle', activity: untyped<null>('   '), outcome: 'running' })).toBe('neutral');
    expect(resolveMatrixExpression({ phase: 'listening', activity: null, outcome: null })).toBe('alert');
    expect(resolveMatrixExpression({ phase: 'idle', activity: 'approval_wait', outcome: 'error' })).toBe('alert');

    for (const badExpr of ['toString', '__proto__', 'constructor', 'missing']) {
      const muscles = resolveMatrixMuscles({
        expression: untyped<(typeof MATRIX_EXPRESSIONS)[number]>(badExpr),
        mouthOpen: Number.NaN,
        mouthForm: Number.POSITIVE_INFINITY,
        blink: -5,
      });
      for (const k of FACS_MUSCLES) {
        expect(muscles[k]).toBe(0);
      }
    }
    const negForm = resolveMatrixMuscles({ expression: 'neutral', mouthOpen: 2, mouthForm: -0.6, blink: 0.2 });
    expect(negForm.jaw_open).toBe(1);
    expect(negForm.lip_pucker).toBe(0.6);
    const highForm = resolveMatrixMuscles({ expression: 'neutral', mouthOpen: 0, mouthForm: 1, blink: 0 });
    expect(highForm.lip_smile).toBeCloseTo(0.35, 5);
    expect(resolveMatrixMuscles(untyped<Parameters<typeof resolveMatrixMuscles>[0]>(null)).jaw_open).toBe(0);

    const poisonedMuscles = Object.assign(Object.create({ jaw_open: 1 }), {
      jaw_open: Number.NaN,
      eye_wide: 99,
      lip_pucker: Number.NEGATIVE_INFINITY,
    });
    const dots = sampleMatrixDots(
      poisonedMuscles,
      untyped<{ x: number; y: number }>(null),
      Number.NaN,
      999,
    );
    expect(dots.length).toBeGreaterThan(0);
    for (const d of dots) {
      expect(Number.isFinite(d.intensity)).toBe(true);
      expect(d.intensity).toBeGreaterThan(0);
      expect(d.intensity).toBeLessThanOrEqual(1);
      expect(d.row).toBeLessThan(48);
    }

    const stub = mockCanvas2D();
    drawMatrixFace(untyped<CanvasRenderingContext2D>(null), poisonedMuscles, untyped<{ x: number; y: number }>(null), 160, 192);
    drawMatrixFace(stub.ctx, poisonedMuscles, { x: Number.NaN, y: Number.POSITIVE_INFINITY }, 1e308, -10);
    expect(stub.count()).toBeGreaterThan(40);
  });
});
