import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { hasUnsafeControl } from '@voidfab/vulpine-voice-ui-state';
import { dampedSpring } from '../src/motion';
import { drawStatsBlock } from '../src/panels/blocks/simple';
import { drawTimelineBlock } from '../src/panels/blocks/flow';
import { sanitizeUiText } from '../src/textSanitize';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('formal vulpine-voice-ui invariants', () => {
  test('sanitizeUiText strips C1 CSI/OSC, DCS/SOS/PM/APC, ST, and U+2028/U+2029 across 300 mulberry32 trials', () => {
    const rng = mulberry32(0x4656_9931);
    const fragments = [
      'ok',
      '\u009b31mred\u009b0m',
      '\u009d0;title\u0007',
      '\u001b]0;osc\u009c',
      '\u001bPdcs_payload\u001b\\',
      '\u0090c1_dcs\u009c',
      '\u001bXsos\u009c',
      '\u001b^pm\u001b\\',
      '\u001b_apc\u009c',
      '\u2028line\u2029para\u202ebidi',
    ];
    for (let i = 0; i < 300; i += 1) {
      const sample =
        fragments[Math.floor(rng() * fragments.length)]! +
        fragments[Math.floor(rng() * fragments.length)]! +
        'tail';
      const clean = sanitizeUiText(sample, rng() < 0.5);
      expect(hasUnsafeControl(clean)).toBe(false);
      expect(clean).not.toContain('dcs_payload');
      expect(clean).not.toContain('c1_dcs');
      expect(clean).not.toContain('title');
      expect(clean).toContain('tail');
    }
  });

  test('dampedSpring never snaps or overflows on extreme response=1e308 across 300 mulberry32 trials', () => {
    const rng = mulberry32(0x4656_9932);
    const slow = dampedSpring({ value: 0, velocity: 1e20 }, 10, 0.001, { response: 1e308, dampingRatio: 0.5 });
    expect(Number.isFinite(slow.value)).toBe(true);
    expect(Number.isFinite(slow.velocity)).toBe(true);
    expect(slow.value).not.toBe(10);

    for (let i = 0; i < 300; i += 1) {
      const response = rng() < 0.3 ? 1e308 : rng() * 1e6;
      const dampingRatio = rng() < 0.3 ? 1e6 : rng() * 20;
      const dt = rng() < 0.2 ? 1e9 : rng() * 5;
      const next = dampedSpring(
        { value: rng() * 100 - 50, velocity: rng() * 1e6 - 5e5 },
        rng() * 100 - 50,
        dt,
        { response, dampingRatio },
      );
      expect(Number.isFinite(next.value)).toBe(true);
      expect(Number.isFinite(next.velocity)).toBe(true);
    }
  });

  test('drawStatsBlock never emits NaN% and drawTimelineBlock caps at 12 items', () => {
    const statsHtml = renderToStaticMarkup(
      drawStatsBlock({
        tiles: [{ label: 'Load', value: 1e308, of: 1e-308 }],
      }),
    );
    expect(statsHtml).not.toContain('NaN');
    expect(statsHtml).not.toContain('Infinity');

    const manyItems = Array.from({ length: 40 }, (_, i) => ({
      at: `09:${String(i).padStart(2, '0')}`,
      label: `Event ${i}`,
    }));
    const timelineHtml = renderToStaticMarkup(drawTimelineBlock({ items: manyItems }));
    const renderedEvents = timelineHtml.match(/class="pnlEvent"/g) ?? [];
    expect(renderedEvents.length).toBe(12);
  });
});
