import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VISUALIZER_MAX_ELAPSED_MS,
  VISUALIZER_MAX_FRAMES,
  VISUALIZER_TARGET_FPS,
  dampedSpring,
  frameBudget,
  visualizerSession,
} from '../src/index';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src/motion.ts');

describe('dampedSpring', () => {
  test('reduced-motion snaps to the target with zero velocity', () => {
    const next = dampedSpring({ value: 0.2, velocity: 1.5 }, 0.8, 1 / 60, {
      reducedMotion: true,
    });
    expect(next).toEqual({ value: 0.8, velocity: 0 });
  });

  test('moves toward the target without the 0.2 lerp step', () => {
    let state = { value: 0, velocity: 0 };
    for (let i = 0; i < 12; i += 1) {
      state = dampedSpring(state, 1, 1 / 60);
    }
    expect(state.value).toBeGreaterThan(0.2);
    expect(state.value).toBeLessThan(1);
  });
});

describe('frameBudget', () => {
  test('modern/compatible/safe clamp fps; reduced-motion is CSS fallback', () => {
    expect(VISUALIZER_TARGET_FPS).toEqual({ modern: 60, compatible: 48, safe: 38 });
    expect(frameBudget({ quality: 'safe', lastFrameMs: 0, nowMs: 10 })).toMatchObject({
      run: true,
      skip: false,
      stride: 2,
      targetFps: 38,
    });
    expect(frameBudget({ lastFrameMs: 0, nowMs: 40 })).toMatchObject({
      skip: true,
      run: false,
      targetFps: 60,
    });
    expect(frameBudget({ lastFrameMs: 0, nowMs: 8, reducedMotion: true })).toEqual({
      run: false,
      skip: true,
      cssFallback: true,
      stride: 0,
      targetFps: 0,
    });
  });

  test('eight consecutive late frames fall back to CSS', () => {
    const late = frameBudget({ lastFrameMs: 0, nowMs: 50, consecutiveSkips: 7 });
    expect(late.skip).toBe(true);
    expect(late.cssFallback).toBe(true);
    expect(late.run).toBe(false);
  });
});

describe('visualizerSession', () => {
  test('retires on frame cap, elapsed cap, or lost context', () => {
    expect(visualizerSession({ frames: 0, elapsedMs: 0 })).toEqual({
      retire: false,
      reason: null,
    });
    expect(visualizerSession({ frames: VISUALIZER_MAX_FRAMES, elapsedMs: 0 }).reason).toBe(
      'frames',
    );
    expect(visualizerSession({ frames: 0, elapsedMs: VISUALIZER_MAX_ELAPSED_MS }).reason).toBe(
      'elapsed',
    );
    expect(visualizerSession({ frames: 1, elapsedMs: 1, contextLost: true }).reason).toBe(
      'context-lost',
    );
  });
});

describe('visualizer motion source', () => {
  test('does not import Three, rAF, or particle renderers', () => {
    const src = readFileSync(SRC, 'utf8');
    expect(src).not.toContain('three');
    expect(src).not.toContain('requestAnimationFrame');
    expect(src).not.toContain('WebGL');
    expect(src).not.toContain('document');
    expect(src).not.toContain('Jarvis');
  });
});
