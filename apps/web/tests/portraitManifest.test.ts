import { describe, expect, test } from 'bun:test';
import { testDouble } from './dom/harness';
import { faceFor } from '../src/portrait/faceFrames';
import {
  cellKey,
  LATTICE_AXES,
  manifestFromFaceSet,
  resolveCell,
  resolveAvatarRenderPlan,
  validatePortraitManifest,
  type PersonaPortraitManifest,
} from '../src/portrait/manifest';


const full: PersonaPortraitManifest = {
  version: 1,
  id: 'colonel',
  canvas: { w: 96, h: 112 },
  neutral: 'neutral.png',
  moods: { tender: { idle: 'tender.png', talk: 'tender-talk.png' }, wry: { idle: 'wry.png' } },
  mouths: ['m1.png', 'm2.png', 'm3.png'],
  blink: { half: 'half.png', shut: 'shut.png' },
  regions: { eyes: { x: 20, y: 30, w: 56, h: 14 }, mouth: { x: 30, y: 70, w: 36, h: 18 } },
};

describe('resolveAvatarRenderPlan', () => {
  test('an unknown mood falls back to neutral', () => {
    expect(resolveAvatarRenderPlan(full, { mood: 'furious', mouth: 0, blink: 0 })).toMatchObject({ src: 'neutral.png', mood: 'neutral' });
    expect(resolveAvatarRenderPlan(full, { mouth: 0, blink: 0 })).toMatchObject({ src: 'neutral.png', mood: 'neutral' });
  });

  test("a mood shows its idle base at rest and its talk base while talking", () => {
    expect(resolveAvatarRenderPlan(full, { mood: 'tender', mouth: 0, blink: 0 }).src).toBe('tender.png');
    expect(resolveAvatarRenderPlan(full, { mood: 'tender', mouth: 2, blink: 0 }).src).toBe('tender-talk.png');
    expect(resolveAvatarRenderPlan(full, { mood: 'wry', mouth: 2, blink: 0 }).src).toBe('m2.png');
  });

  test('a mouth index is clamped to the mouths that exist', () => {
    expect(resolveAvatarRenderPlan(full, { mouth: 9, blink: 0 })).toMatchObject({ src: 'm3.png', mouth: 3 });
    expect(resolveAvatarRenderPlan(full, { mouth: -2, blink: 0 })).toMatchObject({ src: 'neutral.png', mouth: 0 });
    expect(resolveAvatarRenderPlan({ ...full, mouths: [] }, { mouth: 2, blink: 0 })).toMatchObject({ src: 'neutral.png', mouth: 0 });
  });

  test('blinks use the half and shut frames; a missing blink falls back to the base', () => {
    expect(resolveAvatarRenderPlan(full, { mouth: 1, blink: 0.3 })).toMatchObject({ src: 'half.png', layer: 'blink' });
    expect(resolveAvatarRenderPlan(full, { mouth: 1, blink: 0.9 })).toMatchObject({ src: 'shut.png', layer: 'blink' });
    const noBlink = { ...full, blink: undefined };
    expect(resolveAvatarRenderPlan(noBlink, { mouth: 0, blink: 0.9 })).toMatchObject({ src: 'neutral.png', layer: 'base' });
  });
});

describe('validatePortraitManifest', () => {
  test('a good manifest has no problems', () => {
    expect(validatePortraitManifest(full)).toEqual([]);
  });

  test('the schema refuses what a renderer could not draw', () => {
    const bad = testDouble<PersonaPortraitManifest>({ ...full, version: 2, neutral: '', mouths: Array.from({ length: 8 }, (_, i) => `m${i}.png`), regions: { eyes: { x: 90, y: 0, w: 20, h: 10 } } });
    const problems = validatePortraitManifest(bad);
    expect(problems).toContain('version must be 1');
    expect(problems).toContain('neutral frame is missing');
    expect(problems).toContain('at most 7 mouths (got 8)');
    expect(problems).toContain('region eyes lies outside the 96×112 canvas');
  });
});

describe("the committed sprites as manifest v1", () => {
  const set = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png', eyes2: 'half.png' };

  test('two mouths and the blink frames, nothing else', () => {
    expect(manifestFromFaceSet('operator', set)).toEqual({
      version: 1,
      id: 'operator',
      neutral: 'base.png',
      mouths: ['m1.png', 'm2.png'],
      blink: { shut: 'blink.png', half: 'half.png' },
    });
    expect(manifestFromFaceSet('scout', { base: 'b.png', mouth1: 'a.png', mouth2: 'c.png' }).blink).toBeUndefined();
  });

  test('faceFor draws exactly what it painted before the manifest', () => {
    const cases: Array<[number, boolean, number, string]> = [
      [0, true, 0, 'base.png'],
      [0.3, true, 0, 'm1.png'],
      [0.9, true, 0, 'm2.png'],
      [0.9, false, 0, 'base.png'],
      [0.9, true, 0.3, 'half.png'],
      [0.9, true, 0.9, 'blink.png'],
    ];
    for (const [open, active, blink, src] of cases) expect(faceFor(set, open, active, blink, 0).src).toBe(src);
    expect(faceFor({ ...set, eyes2: undefined }, 0.9, true, 0.3, 0).src).toBe('m2.png');
  });
});

describe('the frame lattice (axes)', () => {
  const axes = {
    mood: ['neutral', 'tender'],
    open: [0, 0.5, 1],
    form: [0, 0.5, 1],
    blink: [0, 1],
    gaze: [-1, 0, 1],
  };
  const key = (mood: string, open: number, form: number, blink: number, gaze: number) =>
    cellKey({ mood, open, form, blink, gaze });
  const cells: Record<string, string> = {};
  for (const open of axes.open) for (const form of axes.form) for (const blink of axes.blink) {
    cells[key('neutral', open, form, blink, 0)] = `n-o${open}-f${form}-b${blink}.png`;
  }
  cells[key('neutral', 0, 0.5, 0, 1)] = 'n-glance-right.png';
  cells[key('tender', 0, 0.5, 0, 0)] = 't-rest.png';
  cells[key('tender', 1, 0.5, 0, 0)] = 't-open.png';
  const lattice: PersonaPortraitManifest = { ...full, axes: { ...axes, cells } };

  test('the cell key is the tuple in axis order', () => {
    expect(LATTICE_AXES).toEqual(['mood', 'open', 'form', 'blink', 'gaze']);
    expect(key('neutral', 0.5, 1, 0, -1)).toBe('neutral|0.5|1|0|-1');
  });

  test('an exact cell resolves to its frame; mouth n is the nth open cell', () => {
    expect(resolveCell(lattice, { mouth: 0, blink: 0 })).toBe('n-o0-f0.5-b0.png');
    expect(resolveCell(lattice, { mouth: 1, form: 0, blink: 0 })).toBe('n-o0.5-f0-b0.png');
    expect(resolveCell(lattice, { mouth: 2, form: 1, blink: 1 })).toBe('n-o1-f1-b1.png');
    expect(resolveCell(lattice, { mouth: 9, form: 1, blink: 0 })).toBe('n-o1-f1-b0.png');
  });

  test('between cells the nearest one wins', () => {
    expect(resolveCell(lattice, { mouth: 1, form: 0.8, blink: 0.1 })).toBe('n-o0.5-f1-b0.png');
    expect(resolveCell(lattice, { mouth: 1, form: 0.2, blink: 0.9 })).toBe('n-o0.5-f0-b1.png');
    expect(resolveCell(lattice, { mouth: 2, blink: 0 })).toBe('n-o1-f0.5-b0.png');
    expect(resolveCell(lattice, { mouth: 0, blink: 0, gaze: 0.9 })).toBe('n-glance-right.png');
  });

  test('mood is categorical: its own cells when it has any, else neutral', () => {
    expect(resolveCell(lattice, { mood: 'tender', mouth: 2, form: 0.5, blink: 0 })).toBe('t-open.png');
    expect(resolveCell(lattice, { mood: 'tender', mouth: 0, blink: 1 })).toBe('t-rest.png');
    expect(resolveCell(lattice, { mood: 'furious', mouth: 0, blink: 0 })).toBe('n-o0-f0.5-b0.png');
  });

  test('ties break to the lowest cell index, axis by axis in axis order, whatever the map order', () => {
    const only = (...keys: string[]): PersonaPortraitManifest => ({
      ...full,
      axes: { ...axes, cells: Object.fromEntries(keys.map((k) => [k, k])) },
    });
    const a = key('neutral', 0, 0, 0, 0);
    const b = key('neutral', 0, 1, 0, 0);
    expect(resolveCell(only(a, b), { mouth: 0, form: 0.5, blink: 0 })).toBe(a);
    expect(resolveCell(only(b, a), { mouth: 0, form: 0.5, blink: 0 })).toBe(a);
    const c = key('neutral', 0, 1, 0, 0);
    const d = key('neutral', 0.5, 0.5, 0, 0);
    expect(resolveCell(only(d, c), { mouth: 0, form: 0.5, blink: 0 })).toBe(c);
    expect(resolveCell(only(c, d), { mouth: 0, form: 0.5, blink: 0 })).toBe(c);
  });

  test('the resolver is pure: same state, same frame', () => {
    const s = { mood: 'neutral', mouth: 1, form: 0.4, blink: 0.3, gaze: 0.2 };
    expect(resolveCell(lattice, s)).toBe(resolveCell(lattice, { ...s }));
  });

  test('the validator accepts a sound lattice and refuses a broken one', () => {
    expect(validatePortraitManifest(lattice)).toEqual([]);
    const broken = testDouble<PersonaPortraitManifest>({
      ...full,
      axes: {
        mood: [],
        open: [0, 1.5],
        form: [0, 0.5, 0.5],
        blink: [0, 1],
        gaze: [0],
        cells: { 'neutral|0|0|0': 'short.png', 'neutral|0.25|0|0|0': 'off-axis.png', 'neutral|0|0|0|0': '' },
      },
    });
    const problems = validatePortraitManifest(broken);
    expect(problems).toContain('axis mood lists no cells');
    expect(problems).toContain('axis open has a cell outside 0..1 (1.5)');
    expect(problems).toContain('axis form repeats a cell (0.5)');
    expect(problems).toContain('cell neutral|0|0|0 is not a 5-axis tuple');
    expect(problems).toContain('cell neutral|0.25|0|0|0 has open 0.25, not on the axis');
    expect(problems).toContain('cell neutral|0|0|0|0 has no frame');
    const extra = testDouble<PersonaPortraitManifest>({ ...lattice, axes: { ...lattice.axes!, viseme: ['aa'] } });
    expect(validatePortraitManifest(extra)).toContain('axes has an unknown key viseme');
    expect(validatePortraitManifest({ ...lattice, axes: { ...axes, cells: {} } })).toContain('axes has no cells');
  });
});

describe("the committed sprites through the lattice resolver", () => {
  const set = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png', eyes2: 'half.png' };

  test('the sprite manifest has no axes block, parses, and resolves exactly as the v1 plan', () => {
    let checked = 0;
    for (const s of [set, { base: 'b.png', mouth1: 'a.png', mouth2: 'c.png' }]) {
      const manifest = manifestFromFaceSet('operator', s);
      expect('axes' in manifest).toBe(false);
      expect(validatePortraitManifest(manifest)).toEqual([]);
      for (const mood of [undefined, 'neutral', 'tender'])
        for (const mouth of [-1, 0, 1, 2, 3])
          for (const blink of [0, 0.25, 0.3, 0.6, 1])
            for (const form of [undefined, 0, 1])
              for (const gaze of [undefined, -1, 1]) {
                const state = { mood, mouth, blink, form, gaze };
                expect(resolveCell(manifest, state)).toBe(resolveAvatarRenderPlan(manifest, state).src);
                checked += 1;
              }
    }
    expect(checked).toBe(2 * 3 * 5 * 5 * 3 * 3);
  });
});
