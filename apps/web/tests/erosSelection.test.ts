import { describe, expect, test } from 'bun:test';
import { frameFor, initialFramePreference, isVigilFrameChoice, resolveFrame, VIGIL_FRAMES } from '../src/frame/registry';

describe('Eros as the conversation-first workspace', () => {
  test('automatic selection uses Eros on every supported device', () => {
    for (const device of ['desk', 'phone', 'second-screen'] as const) {
      expect(resolveFrame('auto', device)).toBe('eros');
    }
  });

  test('Eros is a valid explicit choice', () => {
    expect(isVigilFrameChoice('eros')).toBe(true);
  });

  test('existing explicit frame choices remain exact', () => {
    for (const id of ['minimal', 'restored'] as const) {
      for (const device of ['desk', 'phone', 'second-screen'] as const) {
        expect(resolveFrame(id, device)).toBe(id);
      }
      expect(frameFor(id).id).toBe(id);
    }
  });

  test('Vigil keeps exactly Eros, Minimal and one codec frame, Restored', () => {
    expect(VIGIL_FRAMES.map((frame) => frame.id)).toEqual(['eros', 'minimal', 'restored']);
  });

  test('a stored dropped codec frame falls back to Auto (Eros)', () => {
    for (const dropped of ['classic', 'sol', 'nightglass', 'transceiver', 'briefing', 'porcelain', 'lacquer']) {
      expect(isVigilFrameChoice(dropped)).toBe(false);
      expect(initialFramePreference('', dropped)).toBe('auto');
      expect(initialFramePreference(`?frame=${dropped}`, null)).toBe('auto');
    }
    expect(initialFramePreference('', 'restored')).toBe('restored');
  });
});
