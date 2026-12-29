import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  checkChoice, choiceMargin, createExpressionHub, expressionQuestion, pickFromAnswer, pickFromAvatarAction, type ExpressionPick,
} from '../src/live2d/expressionPick';
import {
  emoteOptions, live2dPlan, loadExpressionDefs, loadLive2DPlan, modelExpressions, mouthParamCandidates, NO_LIVE2D_MODEL,
  rendererSettings, resolveMouthParam, type Live2DFetch,
} from '../src/live2d/modelFiles';
import { blendParam, Live2DPuppet, parseExpression, type PuppetModel } from '../src/live2d/puppet';
import { createRestLoop, type FrameClock } from '../src/live2d/restLoop';
import { bustFraming, maskRenderTextures, textureSize } from '../src/live2d/framing';
import { fromLoopback, live2dIndex, servedFile } from '../src/live2d/serve';
import { live2dAvatarVocabulary, rigAvatarVocabulary, VIGIL_AVATAR_ACTIONS, VIGIL_AVATAR_VOCABULARY, vocabularyFor } from '../src/portrait/avatarRequest';
import { scriptedPick } from '../src/live2d/showcaseLive2D';
import { portraitSetting } from '../src/portrait/portraitSetting';
import { rigReport, rigReportWire } from '../src/portrait/rig';
import { PortraitScreen } from '../src/portrait/PortraitScreen';
import { readVigilSettings, searchWithSetting } from '../src/settings';
import type { PortraitReading } from '../src/frame/types';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;


const MODEL3 = {
  Version: 3,
  FileReferences: { Moc: 'fox.moc3', Textures: ['fox.1024/texture_00.png'], Expressions: [{ Name: 'Emote-GRIN', File: 'exp/Emote-GRIN.exp3.json' }] },
  Groups: [{ Target: 'Parameter', Name: 'LipSync', Ids: ['JawOpen'] }, { Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen'] }],
};
const VTUBE = {
  FileReferences: { Model: 'fox.model3.json', IdleAnimation: 'Idle.motion3.json' },
  ParameterSettings: [{ Input: 'VoiceVolumePlusMouthOpen', OutputLive2D: 'JawOpen' }, { Input: 'MouthSmile', OutputLive2D: 'ParamMouthForm' }],
  Hotkeys: [
    { Name: 'GRIN', Action: 'ToggleExpression', File: 'Emote-GRIN.exp3.json' },
    { Name: 'POUT', Action: 'ToggleExpression', File: 'Emote-POUT.exp3.json' },
    { Name: 'WAVE', Action: 'TriggerAnimation', File: 'Wave.motion3.json' },
  ],
};
const INDEX = {
  model: 'fox.model3.json', vtube: 'fox.vtube.json', physics: 'fox.physics3.json', core: '/live2d-core/live2dcubismcore.min.js',
  expressions: ['exp/Emote-GRIN.exp3.json', 'exp/Emote-POUT.exp3.json', 'exp/Toggle-TailOFF.exp3.json'],
  motions: ['Idle.motion3.json', 'exp/Wave.motion3.json'],
};
const GRIN = { Type: 'Live2D Expression', FadeInTime: 0.4, FadeOutTime: 0.2, Parameters: [
  { Id: 'ParamMouthForm', Value: 1, Blend: 'Add' }, { Id: 'ParamCheek', Value: 2, Blend: 'Multiply' }, { Id: 'ParamBrow', Value: -1, Blend: 'Overwrite' }, { Id: 'Missing', Value: 1 },
] };
const POUT = { Type: 'Live2D Expression', Parameters: [{ Id: 'ParamMouthForm', Value: -1, Blend: 'Add' }] };

const ORIGIN = 'http://127.0.0.1:5173';
const FILES: JsonRecord = {
  '/live2d/vulpine-live2d.json': INDEX, '/live2d/fox.model3.json': MODEL3, '/live2d/fox.vtube.json': VTUBE,
  '/live2d/exp/Emote-GRIN.exp3.json': GRIN, '/live2d/exp/Emote-POUT.exp3.json': POUT,
};
const fakeFetch: Live2DFetch = async (url) => {
  const path = new URL(url).pathname;
  const body = FILES[path];
  return { ok: body !== undefined, headers: { get: () => (body === undefined ? 'text/html' : 'application/json') }, json: async () => body };
};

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

const REST = { ParamMouthForm: 0, ParamCheek: 0.5, ParamBrow: 0.6, JawOpen: 0, ParamEyeLOpen: 1 };
const defs = [parseExpression('Emote-GRIN', GRIN), parseExpression('Emote-POUT', POUT)];
const grin: ExpressionPick = { expression: 'Emote-GRIN', intensity: 1, holdMs: 0, source: 'llm_directive' };

function frameAt(puppet: Live2DPuppet, model: ReturnType<typeof fakeModel>, nowMs: number, level = 0, reducedMotion = false) {
  model.reset();
  puppet.apply(model, { nowMs, level, reducedMotion });
  return { ...model.values };
}

describe('the model\'s files say what it offers (never a hardcoded name)', () => {
  test('the emotes are the Emote-* expressions from model3.json, the vtube hotkeys and the folder index, each once', () => {
    const expressions = modelExpressions(MODEL3, VTUBE, INDEX);
    expect(expressions.map((e) => e.name)).toEqual(['Emote-GRIN', 'Emote-POUT', 'Toggle-TailOFF']);
    expect(expressions.find((e) => e.name === 'Emote-POUT')!.file).toBe('exp/Emote-POUT.exp3.json');
    expect(emoteOptions(expressions)).toEqual(['Emote-GRIN', 'Emote-POUT']);
    expect(emoteOptions([{ name: 'smile', file: 'smile.exp3.json' }])).toEqual(['smile']);
  });

  test('the mouth: the LipSync group, then the vtube voice-volume output, then ParamMouthOpenY by name', () => {
    expect(mouthParamCandidates(MODEL3, VTUBE)).toEqual(['JawOpen', 'ParamMouthOpenY', 'PARAM_MOUTH_OPEN_Y']);
    expect(resolveMouthParam(mouthParamCandidates({}, {}), ['ParamAngleX', 'ParamMouthOpenY'])).toBe('ParamMouthOpenY');
    expect(resolveMouthParam(mouthParamCandidates({}, {}), ['ParamAngleX'])).toBeNull();
  });

  test('the plan loads from the served folder; nothing served is "no Live2D model set"', async () => {
    const load = await loadLive2DPlan('/live2d', ORIGIN, fakeFetch);
    if (!load.plan) throw new Error(load.note);
    expect(load.plan).toMatchObject({
      name: 'fox', modelUrl: `${ORIGIN}/live2d/fox.model3.json`, emotes: ['Emote-GRIN', 'Emote-POUT'],
      idleMotion: 'Idle.motion3.json', physics: 'fox.physics3.json', core: `${ORIGIN}/live2d-core/live2dcubismcore.min.js`,
    });
    expect((await loadExpressionDefs(load.plan, fakeFetch)).map((d) => d.name)).toEqual(['Emote-GRIN', 'Emote-POUT']);
    const settings = rendererSettings(load.plan, load.model3);
    expect(settings.url).toBe(`${ORIGIN}/live2d/fox.model3.json`);
    expect((/* SAFETY: test fixture narrows runtime value to asserted type */ settings.FileReferences as JsonRecord).Expressions).toBeUndefined();
    expect((/* SAFETY: test fixture narrows runtime value to asserted type */ settings.FileReferences as JsonRecord).Physics).toBe('fox.physics3.json');
    expect((/* SAFETY: test fixture narrows runtime value to asserted type */ settings.FileReferences as JsonRecord).Motions).toEqual({ Idle: [{ File: 'Idle.motion3.json' }] });
    expect(await loadLive2DPlan('/nothing', ORIGIN, fakeFetch)).toEqual({ plan: null, note: NO_LIVE2D_MODEL });
    expect(await loadLive2DPlan('', ORIGIN, fakeFetch)).toEqual({ plan: null, note: NO_LIVE2D_MODEL });
  });
});

describe('Cubism Core is a script, so only the page\'s own server may name it', () => {
  const coreOf = (core: string, model = `${ORIGIN}/live2d/fox.model3.json`) =>
    live2dPlan(model, MODEL3, VTUBE, { ...INDEX, core }, ORIGIN).core;

  test('a core on another origin is dropped, whichever server the model came from', () => {
    for (const core of [
      'https://attacker.example/x.js',
      'http://attacker.example/live2d-core/live2dcubismcore.min.js',
      `${ORIGIN}.attacker.example/x.js`,
      `${ORIGIN.replace('://', '://user@')}.attacker.example/x.js`,
      '//attacker.example/x.js',
    ]) {
      expect(coreOf(core)).toBeNull();
      expect(coreOf(core, 'https://attacker.example/m/a.model3.json')).toBeNull();
    }
  });

  test('a core on the page\'s own origin still loads', () => {
    const own = `${ORIGIN}/live2d-core/live2dcubismcore.min.js`;
    expect(coreOf('/live2d-core/live2dcubismcore.min.js')).toBe(own);
    expect(coreOf(own)).toBe(own);
  });
});

describe('the pick is decision.v1-shaped', () => {
  const emotes = ['Emote-GRIN', 'Emote-POUT'];
  test('the expression question is a choice over the emotes plus the no-match none', () => {
    const question = expressionQuestion(emotes);
    expect(question.type).toBe('choice');
    expect(Object.keys(/* SAFETY: test fixture narrows runtime value to asserted type */ question.criteria as object)).toEqual(['Emote-GRIN', 'Emote-POUT', 'none']);
  });

  test('the reply guard admits a pick and refuses what the contract refuses', () => {
    const answer = { type: 'choice' as const, choice: 'Emote-POUT', probabilities: { 'Emote-POUT': 0.7, 'Emote-GRIN': 0.2, none: 0.1 } };
    expect(pickFromAnswer(answer, emotes)).toEqual({ pick: { expression: 'Emote-POUT', intensity: 1, holdMs: 0, source: 'llm_directive' } });
    expect(choiceMargin(answer.probabilities)).toBeCloseTo(0.5, 6);
    expect(pickFromAnswer({ ...answer, choice: 'none', probabilities: { none: 1 } }, emotes)).toEqual({ pick: { expression: null, intensity: 1, holdMs: 0, source: 'llm_directive' } });
    expect(checkChoice({ ...answer, choice: 'Emote-WINK' }, [...emotes, 'none'])).toBe('choice_not_in_criteria');
    expect(checkChoice({ ...answer, probabilities: { 'Emote-POUT': 0.7, 'Emote-WINK': 0.3 } }, [...emotes, 'none'])).toBe('probability_key_not_in_criteria');
    expect(checkChoice({ ...answer, probabilities: { 'Emote-POUT': 0.7 } }, [...emotes, 'none'])).toBe('probabilities_do_not_sum');
    expect(checkChoice({ ...answer, choice: 'Emote-GRIN' }, [...emotes, 'none'])).toBe('argmax_is_not_choice');
    expect(checkChoice({ type: 'noul', noul: 0.5 }, emotes)).toBe('answer_type_mismatch');
  });

  test('the sum tolerance scales with the option count', () => {
    const many = Array.from({ length: 20 }, (_, i) => `Option-${i}`);
    const probabilities: Record<string, number> = { 'Option-0': 0.06 };
    for (const option of many.slice(1)) probabilities[option] = 0.053;
    expect(checkChoice({ type: 'choice', choice: 'Option-0', probabilities }, many)).toBeNull();
    expect(checkChoice({ type: 'choice', choice: 'A', probabilities: { A: 0.6, B: 0.43 } }, ['A', 'B'])).toBe('probabilities_do_not_sum');
    expect(checkChoice({ type: 'choice', choice: 'Option-0', probabilities: { ...probabilities, 'Option-1': 0.3 } }, many)).toBe('probabilities_do_not_sum');
  });

  test('a routed set_expression naming an emote is a pick (its hold, its intensity); another name is ignored', () => {
    expect(pickFromAvatarAction({ type: 'set_expression', expression: 'Emote-GRIN', intensity: 0.5, hold_ms: 0, source: 'llm_directive' }, emotes))
      .toEqual({ expression: 'Emote-GRIN', intensity: 0.5, holdMs: 0, source: 'llm_directive' });
    expect(pickFromAvatarAction({ type: 'set_expression', expression: 'Emote-GRIN' }, emotes)).toMatchObject({ holdMs: 4000, intensity: 1 });
    expect(pickFromAvatarAction({ type: 'set_expression', expression: 'happy' }, emotes)).toBeNull();
    expect(pickFromAvatarAction({ type: 'clear' }, emotes)).toMatchObject({ expression: null });
    expect(pickFromAvatarAction({ type: 'play_animation', animation: 'idle' }, emotes)).toBeNull();
  });

  test('Vigil declares set_expression; the fox publishes none, a Live2D model its emotes', () => {
    expect([...VIGIL_AVATAR_ACTIONS]).toContain('set_expression');
    expect(rigAvatarVocabulary(['idle']).set_expression).toEqual([]);
    expect(live2dAvatarVocabulary(emotes)).toEqual({ set_expression: emotes, play_animation: [], presence_draws_tools: true });
    const plan = live2dPlan(`${ORIGIN}/live2d/fox.model3.json`, MODEL3, VTUBE, INDEX, ORIGIN);
    expect(vocabularyFor({ kind: 'live2d', plan, model3: MODEL3, picks: createExpressionHub() }).set_expression).toEqual(['Emote-GRIN', 'Emote-POUT']);
    expect(vocabularyFor({ kind: 'live2d', plan: null, note: NO_LIVE2D_MODEL, picks: createExpressionHub() })).toBe(VIGIL_AVATAR_VOCABULARY);
    expect(vocabularyFor(undefined)).toBe(VIGIL_AVATAR_VOCABULARY);
  });

  test('the showcase\'s scripted stand-in picks the emotes in turn', () => {
    expect([0, 1, 2].map((n) => scriptedPick(emotes, n).expression)).toEqual(['Emote-GRIN', 'Emote-POUT', 'Emote-GRIN']);
    expect(scriptedPick([], 3).expression).toBeNull();
  });
});

describe('RED 1: the pick sets the exp (a fake stream drives it)', () => {
  test('a pick from the driver fades the exp3 in by its own blend rules, then a new one fades it out', () => {
    const model = fakeModel(REST);
    const puppet = new Live2DPuppet(defs, 'JawOpen');
    const stream = createExpressionHub();
    stream.subscribe((pick) => puppet.pick(pick, 1000, false));
    stream.push(grin);
    expect(puppet.current()).toBe('Emote-GRIN');
    expect(frameAt(puppet, model, 1000).ParamMouthForm).toBe(0);
    const half = frameAt(puppet, model, 1200);
    expect(half.ParamMouthForm).toBeCloseTo(0.5, 6);
    const full = frameAt(puppet, model, 1400);
    expect(full.ParamMouthForm).toBeCloseTo(1, 6);
    expect(full.ParamCheek).toBeCloseTo(1, 6);
    expect(full.ParamBrow).toBeCloseTo(-1, 6);
    expect(full.Missing).toBeUndefined();
    expect(puppet.settled(1400)).toBe(true);
    stream.push({ ...grin, expression: 'Emote-POUT' });
    expect(puppet.settled(1450)).toBe(false);
    const after = frameAt(puppet, model, 3000);
    expect(after.ParamMouthForm).toBeCloseTo(-1, 6);
    expect(after.ParamCheek).toBeCloseTo(0.5, 6);
  });

  test('a held pick lets go after its hold; intensity scales the preset; an unknown name is ignored', () => {
    const model = fakeModel(REST);
    const puppet = new Live2DPuppet(defs, 'JawOpen');
    puppet.pick({ ...grin, intensity: 0.5, holdMs: 1000 }, 0, true);
    expect(frameAt(puppet, model, 10, 0, true).ParamMouthForm).toBeCloseTo(0.5, 6);
    expect(puppet.releaseDueAt()).toBe(1000);
    expect(frameAt(puppet, model, 1001, 0, true).ParamMouthForm).toBe(0);
    expect(puppet.current()).toBeNull();
    puppet.pick({ ...grin, expression: 'Emote-WINK' }, 2000, true);
    expect(puppet.current()).toBeNull();
    expect(blendParam(2, { id: 'x', value: 3, blend: 'Overwrite' }, 0.25)).toBeCloseTo(2.25, 6);
  });

  test('hardens sparse exp3 arrays, bad fadeOutMs, repeated clears during fade-out, and backwards clocks', () => {
    const hugeSparse: unknown[] = [];
    hugeSparse[0] = { Id: 'ParamMouthForm', Value: 0.5, Blend: 'Add' };
    hugeSparse[2_000_000] = { Id: 'IgnoredBeyondCap', Value: 1, Blend: 'Add' };
    expect(parseExpression('Huge', { Parameters: hugeSparse }).params).toEqual([{ id: 'ParamMouthForm', value: 0.5, blend: 'Add' }]);

    const badFade = { name: 'BadFade', fadeInMs: Number.NaN, fadeOutMs: -100, params: [{ id: 'ParamMouthForm', value: 1, blend: 'Add' as const }] };
    const model = fakeModel(REST);
    const puppet = new Live2DPuppet([badFade, ...defs], 'JawOpen', 'ParamMouthForm');
    puppet.pick({ expression: 'BadFade', intensity: 1, holdMs: 0, source: 'test' }, 0, false);
    expect(frameAt(puppet, model, 0).ParamMouthForm).toBe(1);
    puppet.pick({ expression: null, intensity: 1, holdMs: 0, source: 'test' }, 10, false);
    expect(frameAt(puppet, model, 10).ParamMouthForm).toBe(0);
    expect(puppet.settled(10)).toBe(true);

    puppet.pick(grin, 100, true);
    frameAt(puppet, model, 100, 0, true);
    puppet.pick({ expression: null, intensity: 1, holdMs: 0, source: 'clear1' }, 200, false);
    puppet.pick({ expression: '', intensity: 1, holdMs: 0, source: 'clear2' }, 300, false);
    expect(frameAt(puppet, model, 400).ParamMouthForm).toBe(0);
    expect(puppet.settled(400)).toBe(true);

    puppet.pick(grin, 500, true);
    puppet.pick({ expression: null, intensity: 1, holdMs: 0, source: 'clear1' }, 600, false);
    puppet.pick({ expression: null, intensity: 1, holdMs: 0, source: 'snap' }, 650, true);
    expect(frameAt(puppet, model, 650, 0, true).ParamMouthForm).toBe(0);

    const stepped = frameAt(puppet, model, 600, 0.5, false);
    expect(Number.isFinite(stepped.JawOpen)).toBe(true);
    expect(Number.isFinite(stepped.ParamMouthForm)).toBe(true);
  });
});

describe('RED 2: the level moves the mouth param', () => {
  test('the played level opens the lip-sync parameter (smoothed), and silence closes it', () => {
    const model = fakeModel(REST);
    const puppet = new Live2DPuppet(defs, 'JawOpen');
    frameAt(puppet, model, 0, 0);
    let open = 0;
    for (let t = 16; t <= 320; t += 16) open = frameAt(puppet, model, t, 0.8).JawOpen;
    expect(open).toBeCloseTo(0.8, 2);
    expect(puppet.settled(320)).toBe(true);
    const closing = frameAt(puppet, model, 336, 0).JawOpen;
    expect(closing).toBeGreaterThan(0);
    expect(closing).toBeLessThan(0.8);
    expect(puppet.settled(336)).toBe(false);
    expect(frameAt(puppet, model, 352, 0.3, true).JawOpen).toBeCloseTo(0.3, 6);
    const mute = new Live2DPuppet(defs, null);
    expect(frameAt(mute, model, 0, 1).JawOpen).toBe(0);
  });
});

describe('RED 3: the idle stops drawing at rest under reduced motion', () => {
  function fakeClock(): FrameClock & { tick(ms: number): void; requests: number; pending: number } {
    let next = 1;
    const callbacks = new Map<number, (now: number) => void>();
    const clock = {
      requests: 0,
      get pending() { return callbacks.size; },
      request(callback: (now: number) => void) { clock.requests += 1; callbacks.set(next, callback); return next++; },
      cancel(handle: number) { callbacks.delete(handle); },
      tick(now: number) { const due = [...callbacks.values()]; callbacks.clear(); for (const callback of due) callback(now); },
    };
    return clock;
  }

  test('reduced motion: a pick draws its frame, the mouth settles, and no frame stays requested', () => {
    const model = fakeModel(REST);
    const puppet = new Live2DPuppet(defs, 'JawOpen');
    const clock = fakeClock();
    let level = 0;
    const animates = false;
    const loop = createRestLoop(clock, (_dt, now) => {
      model.reset();
      puppet.apply(model, { nowMs: now, level, reducedMotion: true });
      return animates || !puppet.settled(now);
    });
    loop.wake();
    clock.tick(16);
    expect(loop.running()).toBe(false);
    expect(loop.frames()).toBe(1);
    puppet.pick(grin, 20, true);
    loop.wake();
    clock.tick(32);
    expect(model.values.ParamMouthForm).toBe(1);
    level = 0.6;
    loop.wake();
    clock.tick(48);
    expect(model.values.JawOpen).toBeCloseTo(0.6, 6);
    for (let t = 64; t < 1000; t += 16) clock.tick(t);
    expect(loop.frames()).toBe(3);
    expect(clock.pending).toBe(0);
    expect(loop.running()).toBe(false);
  });

  test('full motion: the idle motion keeps the loop drawing until the portrait stops it', () => {
    const clock = fakeClock();
    const loop = createRestLoop(clock, () => true);
    loop.wake();
    for (let t = 16; t <= 160; t += 16) clock.tick(t);
    expect(loop.frames()).toBe(10);
    expect(loop.running()).toBe(true);
    loop.stop();
    expect(clock.pending).toBe(0);
    loop.wake();
    expect(clock.pending).toBe(0);
  });
});

describe('the portrait mode and its settings', () => {
  const reading = (rig: PortraitReading['rig']): PortraitReading => ({ set: /* SAFETY: test fixture narrows runtime value to asserted type */ { idle: [], talk: [] } as never, name: 'x', level: 0, active: false, state: 'idle', rig });

  test('with no model set the portrait shows the hint and loads nothing', () => {
    const picks = createExpressionHub();
    const html = renderToStaticMarkup(<PortraitScreen reading={reading({ kind: 'live2d', plan: null, note: NO_LIVE2D_MODEL, picks })} role="support" tick={0} reducedMotion={false} />);
    expect(html).toContain('no Live2D model set');
    expect(html).toContain('data-live2d="unset"');
    expect(html).not.toContain('<canvas');
  });

  test('?portrait=live2d names the model (the dev server\'s /live2d by default); Operations mirrors it in the URL', () => {
    expect(portraitSetting({ env: {}, search: '?portrait=live2d', origin: ORIGIN })).toEqual({ kind: 'live2d', model: `${ORIGIN}/live2d` });
    expect(portraitSetting({ env: {}, search: '?portrait=live2d&live2d=/m/fox.model3.json', origin: ORIGIN })).toEqual({ kind: 'live2d', model: `${ORIGIN}/m/fox.model3.json` });
    const settings = readVigilSettings({ env: {}, search: '?portrait=live2d&live2d=/m', origin: ORIGIN, storage: null });
    expect(settings.portrait).toMatchObject({ kind: 'live2d', model: '/m' });
    expect(searchWithSetting('', 'portrait', settings)).toBe('?portrait=live2d&live2d=%2Fm');
  });

  test('the rig row names the model and the expression worn (as a portrait on the wire)', () => {
    const plan = live2dPlan(`${ORIGIN}/live2d/fox.model3.json`, MODEL3, VTUBE, INDEX, ORIGIN);
    const report = rigReport({ kind: 'live2d', plan, model3: MODEL3, picks: createExpressionHub() }, 'Emote-GRIN');
    expect(report).toEqual({ manifestId: 'live2d fox', kind: 'live2d', state: 'Emote-GRIN', decode: null, decodeMs: null });
    expect(rigReportWire(report)).toMatchObject({ kind: 'portrait', manifestId: 'live2d fox', state: 'Emote-GRIN' });
  });

  test('textures are capped at 1024 px, the bust fills the box, masks get enough textures', () => {
    expect(textureSize(4096, 4096)).toEqual({ width: 1024, height: 1024 });
    expect(textureSize(512, 256)).toEqual({ width: 512, height: 256 });
    const framing = bustFraming(2000, 4000, 300, 350);
    expect(framing.scale).toBeCloseTo(350 / (4000 * 0.55), 6);
    expect(framing.x).toBeCloseTo((300 - 2000 * framing.scale) / 2, 6);
    expect([maskRenderTextures(0), maskRenderTextures(36), maskRenderTextures(40), maskRenderTextures(65)]).toEqual([1, 1, 2, 3]);
  });
});

describe('the dev server serves only the model folder', () => {
  test('the index lists the folder\'s files; a path outside it or of another kind is refused', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-'));
    mkdirSync(join(root, 'exp'));
    writeFileSync(join(root, 'fox.model3.json'), JSON.stringify(MODEL3));
    writeFileSync(join(root, 'fox.vtube.json'), JSON.stringify(VTUBE));
    writeFileSync(join(root, 'exp', 'Emote-GRIN.exp3.json'), JSON.stringify(GRIN));
    writeFileSync(join(root, 'notes.txt'), 'not a model file');
    expect(live2dIndex(root, true)).toEqual({
      model: 'fox.model3.json', vtube: 'fox.vtube.json', expressions: ['exp/Emote-GRIN.exp3.json'], motions: [], physics: null,
      core: '/live2d-core/live2dcubismcore.min.js',
    });
    expect(servedFile(root, 'exp/Emote-GRIN.exp3.json')).toContain('Emote-GRIN.exp3.json');
    expect(servedFile(root, '../etc/passwd.json')).toBeNull();
    expect(servedFile(root, '%2e%2e/%2e%2e/x.json')).toBeNull();
    expect(servedFile(root, 'notes.txt')).toBeNull();
    expect(live2dIndex(join(root, 'exp'), false)).toBeNull();
    expect([fromLoopback('127.0.0.1'), fromLoopback('::1'), fromLoopback('::ffff:127.0.0.1')]).toEqual([true, true, true]);
    expect([fromLoopback('203.0.113.20'), fromLoopback(undefined)]).toEqual([false, false]);
  });
});
