import { describe, expect, test } from 'bun:test';
import { isCardSpec } from '@voidfab/vulpine-voice-ui-state';
import samples from '../src/render/samples.json';
import { SAMPLE_RENDERS } from '../src/render/samples';
import { VIGIL_RENDER_KINDS } from '../src/render/registry';

describe('render samples', () => {
  test('the module is the JSON vulpine-glyphctl reads', () => {
    expect<unknown>(SAMPLE_RENDERS).toBe(samples);
  });

  test('one frame per kind, with the frame fields and a body object', () => {
    const kinds = SAMPLE_RENDERS.map((frame) => frame.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const kind of [...VIGIL_RENDER_KINDS, 'heatmap.v1']) expect(kinds).toContain(kind);
    for (const frame of SAMPLE_RENDERS) {
      expect(frame.renderId).toMatch(/^[a-z0-9-]{1,64}$/);
      expect(frame.kind).toMatch(/^[a-z][a-z0-9_]*\.v[0-9]+$/);
      expect(['complete', 'partial']).toContain(frame.status);
      expect(frame.data && typeof frame.data === 'object' && !Array.isArray(frame.data)).toBe(true);
    }
  });
});

describe('the card sample', () => {
  test('a card.v1 sample exists after the unknown kind, and pie is still the unknown kind', () => {
    const kinds = SAMPLE_RENDERS.map((frame) => frame.kind);
    expect(kinds).toContain('card.v1');
    expect(kinds).toContain('pie.v1');
    expect(kinds.indexOf('card.v1')).toBeGreaterThan(kinds.indexOf('pie.v1'));
    const card = SAMPLE_RENDERS.find((frame) => frame.kind === 'card.v1')!;
    expect(isCardSpec(card.data)).toBe(true);
    if (isCardSpec(card.data)) {
      expect(card.data.summary).toBe('Mild and dry until Thursday, then rain on Friday.');
      expect(card.data.blocks.map((block) => block.type)).toEqual(['forecast.v1']);
    }
  });
});
