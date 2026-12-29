import { describe, expect, test } from 'bun:test';

import { mouthFormCandidates, resolveMouthParam } from '../src/live2d/modelFiles';
import { Live2DPuppet, type PuppetModel } from '../src/live2d/puppet';


const REST = { ParamMouthOpenY: 0, ParamMouthForm: 0, ParamAngleX: 0 };

function fakeModel(rest: Record<string, number>): PuppetModel & { values: Record<string, number>; reset(): void } {
  const model = {
    values: { ...rest },
    parameterIds: () => Object.keys(rest),
    get: (id: string) => model.values[id] ?? 0,
    set: (id: string, value: number) => { model.values[id] = value; },
    reset: () => { model.values = { ...rest }; },
  };
  return model;
}

function run(puppet: Live2DPuppet, model: ReturnType<typeof fakeModel>, from: number, to: number, level: number, form: number) {
  let values = { ...model.values };
  for (let t = from; t <= to; t += 16) {
    model.reset();
    puppet.apply(model, { nowMs: t, level, form, reducedMotion: false });
    values = { ...model.values };
  }
  return values;
}

describe('the mouth form from the played audio', () => {
  test('RED: a wide vowel widens the mouth, a round one rounds it, and a shut mouth goes back to the expression\'s', () => {
    const model = fakeModel(REST);
    const puppet = new Live2DPuppet([], 'ParamMouthOpenY', 'ParamMouthForm');
    run(puppet, model, 0, 0, 0, 0.5);
    const wide = run(puppet, model, 16, 400, 0.7, 1);
    expect(wide.ParamMouthOpenY).toBeCloseTo(0.7, 2);
    expect(wide.ParamMouthForm).toBeGreaterThan(0.5);
    const round = run(puppet, model, 416, 800, 0.7, 0);
    expect(round.ParamMouthForm).toBeLessThan(-0.5);
    const shut = run(puppet, model, 816, 1600, 0, 0.5);
    expect(Math.abs(shut.ParamMouthForm)).toBeLessThan(0.01);
    expect(puppet.settled(1600)).toBe(true);
  });

  test('a neutral form leaves the expression\'s mouth form, and no form parameter is left alone', () => {
    const model = fakeModel(REST);
    const puppet = new Live2DPuppet([], 'ParamMouthOpenY', 'ParamMouthForm');
    expect(run(puppet, model, 0, 400, 0.7, 0.5).ParamMouthForm).toBeCloseTo(0, 6);
    const formless = new Live2DPuppet([], 'ParamMouthOpenY', null);
    const values = run(formless, fakeModel(REST), 0, 400, 0.7, 1);
    expect(values.ParamMouthForm).toBe(0);
    expect(values.ParamMouthOpenY).toBeCloseTo(0.7, 2);
    const older = new Live2DPuppet([], 'ParamMouthOpenY', 'ParamMouthForm');
    const m = fakeModel(REST);
    for (let t = 0; t <= 400; t += 16) { m.reset(); older.apply(m, { nowMs: t, level: 0.7, reducedMotion: false }); }
    expect(m.values.ParamMouthForm).toBe(0);
  });

  test('reduced motion takes the form at once, clamped to the parameter\'s -1..1', () => {
    const model = fakeModel({ ...REST, ParamMouthForm: 0.8 });
    const puppet = new Live2DPuppet([], 'ParamMouthOpenY', 'ParamMouthForm');
    model.reset();
    puppet.apply(model, { nowMs: 0, level: 0.7, form: 1, reducedMotion: true });
    expect(model.values.ParamMouthForm).toBe(1);
  });

  test('the form parameter: the vtube.json\'s voice-frequency output, then Cubism\'s ParamMouthForm by name', () => {
    const vtube = { ParameterSettings: [
      { Input: 'MouthSmile', OutputLive2D: 'ParamMouthForm' },
      { Input: 'VoiceFrequencyPlusMouthSmile', OutputLive2D: 'MouthShape' },
    ] };
    expect(mouthFormCandidates(vtube)).toEqual(['MouthShape', 'ParamMouthForm', 'PARAM_MOUTH_FORM']);
    expect(resolveMouthParam(mouthFormCandidates({}), ['ParamMouthForm'])).toBe('ParamMouthForm');
    expect(resolveMouthParam(mouthFormCandidates(null), ['ParamAngleX'])).toBeNull();
  });
});
