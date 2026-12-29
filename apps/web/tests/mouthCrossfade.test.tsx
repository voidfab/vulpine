import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import type { PortraitReading } from '../src/frame/types';
import { faceAt, MOUTH_CROSSFADE_MS, MOUTH_MIN_HOLD_MS, type MouthHold } from '../src/portrait/faceFrames';
import { PortraitScreen } from '../src/portrait/PortraitScreen';


const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };

describe('mouth crossfade', () => {
  test('is 80 ms, shorter than the frame hold', () => {
    expect(MOUTH_CROSSFADE_MS).toBe(80);
    expect(MOUTH_CROSSFADE_MS).toBeLessThan(MOUTH_MIN_HOLD_MS);
  });

  test('after a mouth change the outgoing frame fades out for 80 ms, then nothing', () => {
    const opened = faceAt(face, 0.9, true, 0, { shape: 0, since: 0 }, 1_000);
    expect(opened.src).toBe('m2.png');
    expect(opened.fade).toEqual({ src: 'base.png', key: 1_000 });
    expect(faceAt(face, 0.9, true, 0, opened.hold, 1_000 + MOUTH_CROSSFADE_MS - 1).fade?.src).toBe('base.png');
    expect(faceAt(face, 0.9, true, 0, opened.hold, 1_000 + MOUTH_CROSSFADE_MS).fade).toBeNull();
  });

  test('the hold timing is unchanged: the shown shape and its start time are what they were', () => {
    const out = faceAt(face, 0.9, true, 0, { shape: 0, since: 0 }, 1_000);
    expect(out.hold.shape).toBe(2);
    expect(out.hold.since).toBe(1_000);
    expect(faceAt(face, 0.02, true, 0, out.hold, 1_000 + MOUTH_MIN_HOLD_MS - 1).hold.shape).toBe(2);
  });

  test('a blink alone never crossfades (only mouth changes do)', () => {
    const hold: MouthHold = { shape: 0, since: 0 };
    const out = faceAt(face, 0, true, 1, hold, 1_000);
    expect(out.src).toBe('blink.png');
    expect(out.fade).toBeNull();
  });

  test('a mouth change under a shut lid draws no fade (both frames are the lid)', () => {
    const out = faceAt(face, 0.9, true, 1, { shape: 0, since: 0 }, 1_000);
    expect(out.src).toBe('blink.png');
    expect(out.hold.shape).toBe(2);
    expect(out.fade).toBeNull();
  });

  const reading: PortraitReading = { set: face, name: 'Colonel', level: 0, mouth: { open: 0.9, form: 0.5, viseme: 'aa' }, active: true, state: 'speaking' };

  test('the portrait draws the fade layer, and reduced motion drops it', () => {
    const moving = renderToStaticMarkup(<PortraitScreen reading={reading} role="support" tick={0} reducedMotion={false} />);
    expect(moving).toContain('portraitArtFade');
    expect(moving).toContain('m2.png');
    const still = renderToStaticMarkup(<PortraitScreen reading={reading} role="support" tick={0} reducedMotion />);
    expect(still).not.toContain('portraitArtFade');
    expect(still).toContain('m2.png');
  });
});
