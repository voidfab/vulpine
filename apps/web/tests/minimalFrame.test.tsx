import { describe, expect, test } from 'bun:test';
import { VIGIL_FRAMES, frameFor, initialFramePreference, isVigilFrameChoice, panelHomeFor, resolveFrame } from '../src/frame/registry';
import type { VigilDevice } from '../src/frame/types';

const devices: readonly VigilDevice[] = ['desk', 'phone', 'second-screen'];
const existingFrames = ['restored'] as const;

describe('the current Vigil default and explicit Minimal compatibility', () => {
  for (const device of devices) {
    test(`auto opens Eros on ${device}`, () => {
      expect(resolveFrame('auto', device)).toBe('eros');
      expect(frameFor(resolveFrame('auto', device)).fits).toContain(device);
    });

    test(`the default has an inline visual-response home on ${device}`, () => {
      expect(panelHomeFor(resolveFrame('auto', device), device)).toBe('rail');
    });
  }

  test('Minimal is a selectable skin, not a hidden auto-only branch', () => {
    expect(isVigilFrameChoice('minimal')).toBe(true);
    const minimal = VIGIL_FRAMES.find((frame) => String(frame.id) === 'minimal');
    expect(minimal).toBeDefined();
    expect(minimal?.label).toBe('Minimal');
    expect(new Set(VIGIL_FRAMES.map(({ id }) => id)).size).toBe(VIGIL_FRAMES.length);
  });

  test('Minimal declares a portraitless scene without disabling any legacy portrait frame', () => {
    expect(frameFor('minimal').portraits).toBe(false);
    for (const frame of existingFrames) expect(frameFor(frame).portraits !== false).toBe(true);
  });

  for (const frame of existingFrames) {
    test(`an explicit ${frame} selection is preserved on every device`, () => {
      expect(isVigilFrameChoice(frame)).toBe(true);
      for (const device of devices) expect(resolveFrame(frame, device)).toBe(frame);
      expect(frameFor(frame).id).toBe(frame);
    });
  }

  test('unknown or malformed choices do not become new settings', () => {
    for (const value of [null, undefined, '', 'MINIMAL', 'minimal ', 'unknown']) {
      expect(isVigilFrameChoice(value)).toBe(false);
    }
  });

  test('a valid URL choice wins over a saved frame without rewriting it', () => {
    for (const frame of existingFrames) {
      expect(initialFramePreference(`?frame=${frame}&portrait=clip`, 'auto')).toBe(frame);
      expect(initialFramePreference(`?frame=${frame}`, 'minimal')).toBe(frame);
    }
    expect(initialFramePreference('?frame=auto', 'restored')).toBe('auto');
  });

  test('existing browser choices survive absent or invalid URL overrides', () => {
    for (const frame of existingFrames) {
      expect(initialFramePreference('', frame)).toBe(frame);
      expect(initialFramePreference('?frame=unknown', frame)).toBe(frame);
    }
  });

  test('fresh or malformed browser preferences use auto, not a forced legacy skin', () => {
    for (const stored of [null, undefined, '', 'unknown', 'RESTORED', 'restored ']) {
      expect(initialFramePreference('?frame=invalid', stored)).toBe('auto');
    }
  });
});
