import React from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Live2DDraw, Live2DPortrait as PortraitComponent, Live2DRig } from '../src/live2d/Live2DPortrait';
import type { Live2DPlan } from '../src/live2d/modelFiles';
import type { Live2DStage } from '../src/live2d/pixiStage';
import { createExpressionHub, type ExpressionDriver } from '../src/live2d/expressionPick';
import { AtlasPortrait } from '../src/portrait/AtlasPortrait';
import { STILL_LIFE } from '@voidfab/vulpine-voice-client/presentation';
import { installDom, testDouble, waitFor, type Dom, type Mounted } from './dom/harness';
import { flushUiFixture } from './dom/uiFixtureEvidence';

const ORIGIN = 'https://live2d-hardening.invalid';
const PROBE = Symbol.for('vulpine.test.live2d-hardening');
const EXPRESSION = { Type: 'Live2D Expression', Parameters: [{ Id: 'ParamMouthForm', Value: 1, Blend: 'Add' }] };

const built = await Bun.build({
  entrypoints: [new URL('../src/live2d/Live2DPortrait.tsx', import.meta.url).pathname],
  target: 'bun',
  packages: 'external',
  banner: `const __live2dHardeningProbe = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(PROBE))})];`,
  plugins: [{
    name: 'live2d-hardening-deps',
    setup(build) {
      build.onResolve({ filter: /^\.\/pixiStage$/ }, () => ({ path: 'renderer', namespace: 'live2d-hardening' }));
      build.onLoad({ filter: /.*/, namespace: 'live2d-hardening' }, () => ({
        loader: 'js',
        contents: `
          const probe = __live2dHardeningProbe;
          export const createLive2DStage = (...args) => probe.createStage(...args);
        `,
      }));
      build.onResolve({ filter: /^[^./]/ }, (args) => ({ path: Bun.resolveSync(args.path, args.resolveDir), external: true }));
    },
  }],
});
if (!built.success) throw new AggregateError(built.logs, 'Could not compile Live2DPortrait');
const compiled = await built.outputs[0]!.text();

let moduleId = 0;
let dom: Dom;
let Portrait: typeof PortraitComponent;
let originalFetch: typeof fetch;
let originalProbe: PropertyDescriptor | undefined;
let roots: Mounted[];
let scripts: HTMLScriptElement[];
let frames: Map<number, FrameRequestCallback>;
let nextStageFactory: () => Live2DStage;
let failNextAppend: boolean;

function makeStage(overrides: Partial<Live2DStage> = {}) {
  const resizes: Array<{ w: number; h: number; dpr: number }> = [];
  const mouthValues: number[] = [];
  const beforeUpdate: Array<() => void> = [];
  let destroyed = 0;
  const values = new Map<string, number>();
  const stage: Live2DStage = {
    model: {
      parameterIds: () => ['ParamMouthOpenY', 'ParamMouthForm'],
      get: (id) => values.get(id) ?? 0,
      set: (id, value) => {
        values.set(id, value);
        if (id === 'ParamMouthOpenY') mouthValues.push(value);
      },
    },
    onBeforeModelUpdate: (cb) => { beforeUpdate.push(cb); },
    animates: () => false,
    frame: () => { for (const cb of beforeUpdate) cb(); },
    resize: (w, h, dpr) => { resizes.push({ w, h, dpr }); },
    setStill: () => {},
    textures: { count: 1, bytes: Number.NaN, side: 1024 },
    destroy: () => { destroyed += 1; },
    ...overrides,
  };
  return { stage, resizes, mouthValues, getDestroyed: () => destroyed };
}

function makeRig(name: string, picks: ExpressionDriver = createExpressionHub()): Extract<Live2DRig, { plan: Live2DPlan }> {
  return {
    kind: 'live2d',
    picks,
    model3: { Version: 3 },
    plan: {
      name,
      modelUrl: `${ORIGIN}/${name}/fixture.model3.json`,
      folderUrl: `${ORIGIN}/${name}`,
      expressions: [{ name: 'Emote-SMILE', file: 'exp/Emote-SMILE.exp3.json' }],
      emotes: ['Emote-SMILE'],
      mouthParams: ['ParamMouthOpenY'],
      mouthFormParams: ['ParamMouthForm'],
      idleMotion: null,
      physics: null,
      core: `${window.location.origin}/cubism.js`,
    },
  };
}

function flushRaf(nowMs: number) {
  const pending = [...frames.entries()];
  frames.clear();
  for (const [, cb] of pending) cb(nowMs);
}

beforeEach(async () => {
  originalFetch = globalThis.fetch;
  originalProbe = Object.getOwnPropertyDescriptor(globalThis, PROBE);
  dom = await installDom();
  roots = [];
  scripts = [];
  frames = new Map();
  failNextAppend = false;
  nextStageFactory = () => makeStage().stage;
  let nextFrame = 1;
  window.requestAnimationFrame = (cb) => { const id = nextFrame++; frames.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => { frames.delete(id); };
  const append = dom.document.head.appendChild.bind(dom.document.head);
  dom.document.head.appendChild = <T extends Node>(node: T): T => {
    if (node instanceof HTMLScriptElement) {
      if (failNextAppend) {
        failNextAppend = false;
        throw new Error('CSP blocked script append');
      }
      scripts.push(node);
      return node;
    }
    return append(node);
  };
  Object.defineProperty(globalThis, PROBE, {
    configurable: true,
    value: { createStage: async () => nextStageFactory() },
  });
  globalThis.fetch = testDouble<typeof fetch>(async () => Response.json(EXPRESSION));
  const source = `${compiled}\n// hardening module ${++moduleId}`;
  ({ Live2DPortrait: Portrait } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`));
});

afterEach(async () => {
  try {
    for (const root of roots) root.unmount();
    await flushUiFixture();
    await dom.uninstall();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProbe) Object.defineProperty(globalThis, PROBE, originalProbe);
    else Reflect.deleteProperty(globalThis, PROBE);
  }
});

describe('Live2DPortrait hardening', () => {
  test('a plan whose core is on another origin adds no script to the page', async () => {
    const rig = makeRig('fox');
    rig.plan.core = 'https://attacker.example/x.js';
    const draws: Live2DDraw[] = [];
    const root = await dom.render(<Portrait rig={rig} level={0} reducedMotion onDraw={(d) => draws.push(d)} />);
    roots.push(root);
    await waitFor(() => root.host.querySelector('[data-live2d="error"]') !== null);
    expect(scripts).toHaveLength(0);
  });

  test('non-finite level/form do not poison mouth updates, invalid rect/DPR clamp safely, and display strings sanitize', async () => {
    const mock = makeStage();
    nextStageFactory = () => mock.stage;
    const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: -3 });

    const loaded = makeRig('\x1b[31mFox\u202eModel');
    const draws: Live2DDraw[] = [];
    const root = await dom.render(<Portrait rig={loaded} level={Number.NaN} form={Number.NaN} reducedMotion onDraw={(d) => draws.push(d)} />);
    roots.push(root);
    await waitFor(() => scripts.length === 1);
    const box = root.host.querySelector<HTMLElement>('.live2dStage')!;
    box.getBoundingClientRect = () => ({ width: Number.NaN, height: -20, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) });

    scripts[0]!.dispatchEvent(new Event('load'));
    await waitFor(() => root.host.querySelector('[data-live2d="ready"]') !== null);

    expect(mock.resizes[0]).toEqual({ w: 1, h: 1, dpr: 1 });
    expect(draws.at(-1)?.note).toContain('Live2D FoxModel:');
    expect(draws.at(-1)?.note).toContain('(0 MiB)');
    flushRaf(16);

    root.rerender(<Portrait rig={loaded} level={0.6} form={0.8} reducedMotion onDraw={(d) => draws.push(d)} />);
    await flushUiFixture();
    expect(frames.size).toBe(1);
    flushRaf(32);
    expect(mock.mouthValues.at(-1)).toBeCloseTo(0.6, 2);

    if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
    else Reflect.deleteProperty(window, 'devicePixelRatio');
  });

  test('webglcontextlost and throwing stage.frame/destroy transition cleanly to error without crashing cleanup', async () => {
    let shouldThrowFrame = false;
    const mock = makeStage({
      frame: () => { if (shouldThrowFrame) throw new Error('\x1b[31mGL\u202e fault'); },
      destroy: () => { throw new Error('destroy after context loss'); },
    });
    nextStageFactory = () => mock.stage;

    const loaded = makeRig('fox');
    const draws: Live2DDraw[] = [];
    const root = await dom.render(<Portrait rig={loaded} level={0} reducedMotion onDraw={(d) => draws.push(d)} />);
    roots.push(root);
    await waitFor(() => scripts.length === 1);
    scripts[0]!.dispatchEvent(new Event('load'));
    await waitFor(() => root.host.querySelector('[data-live2d="ready"]') !== null);

    shouldThrowFrame = true;
    flushRaf(16);
    await waitFor(() => root.host.querySelector('[data-live2d="error"]') !== null);
    expect(draws.at(-1)?.note).toContain('Live2D fox failed: GL fault');
    expect(frames.size).toBe(0);

    expect(() => root.unmount()).not.toThrow();

    shouldThrowFrame = false;
    const draws2: Live2DDraw[] = [];
    const root2 = await dom.render(<Portrait rig={makeRig('fox2')} level={0} reducedMotion onDraw={(d) => draws2.push(d)} />);
    roots.push(root2);
    await waitFor(() => root2.host.querySelector('[data-live2d="ready"]') !== null);
    const canvas = root2.host.querySelector('canvas')!;
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    await waitFor(() => root2.host.querySelector('[data-live2d="error"]') !== null);
    expect(draws2.at(-1)?.note).toContain('WebGL context lost');
    expect(frames.size).toBe(0);
  });

  test('synchronous appendChild throw clears corePending so a later mount can retry, and oversized holdMs clamps timeout delay', async () => {
    failNextAppend = true;
    const draws1: Live2DDraw[] = [];
    const root1 = await dom.render(<Portrait rig={makeRig('first')} level={0} reducedMotion onDraw={(d) => draws1.push(d)} />);
    roots.push(root1);
    await waitFor(() => root1.host.querySelector('[data-live2d="error"]') !== null);
    expect(draws1.at(-1)?.note).toContain('CSP blocked script append');
    root1.unmount();

    const hub = createExpressionHub();
    const root2 = await dom.render(<Portrait rig={makeRig('second', hub)} level={0} reducedMotion />);
    roots.push(root2);
    await waitFor(() => scripts.length === 1);
    scripts[0]!.dispatchEvent(new Event('load'));
    await waitFor(() => root2.host.querySelector('[data-live2d="ready"]') !== null);

    const delays: number[] = [];
    const origSetTimeout = window.setTimeout;
    window.setTimeout = testDouble<typeof window.setTimeout>((fn: TimerHandler, delay?: number) => {
      delays.push(delay ?? 0);
      return origSetTimeout(fn, 10_000);
    });
    try {
      hub.push({ expression: 'Emote-SMILE', intensity: 1, holdMs: 1e15, source: 'requested_emotion' });
      expect(delays.length).toBe(1);
      expect(delays[0]!).toBeLessThanOrEqual(2_147_483_647);
      expect(delays[0]!).toBeGreaterThan(0);
    } finally {
      window.setTimeout = origSetTimeout;
    }
  });

  test('unset note sanitizes control/bidi characters', async () => {
    const loaded: Live2DRig = { kind: 'live2d', plan: null, note: '\x1b[31mNo\u202e model\n', picks: createExpressionHub() };
    const root = await dom.render(<Portrait rig={loaded} level={0} reducedMotion />);
    roots.push(root);
    expect(root.host.textContent).toBe('No model');
  });

  test('Live2DPortrait and AtlasPortrait stay NaN-free under degraded performance.now()', async () => {
    const origPerfNow = performance.now.bind(performance);
    const origSetTimeout = window.setTimeout;
    const origSetInterval = window.setInterval;
    const timeouts: number[] = [];
    const intervals: number[] = [];
    window.setTimeout = testDouble<typeof window.setTimeout>((fn: TimerHandler, delay?: number) => {
      timeouts.push(delay ?? 0);
      return origSetTimeout(fn, 10_000);
    });
    window.setInterval = testDouble<typeof window.setInterval>((fn: TimerHandler, delay?: number) => {
      intervals.push(delay ?? 0);
      return origSetInterval(fn, 10_000);
    });
    performance.now = () => Number.NaN;
    try {
      const hub = createExpressionHub();
      const l2d = await dom.render(<Portrait rig={makeRig('nan-fox', hub)} level={0} reducedMotion={false} />);
      roots.push(l2d);
      await waitFor(() => scripts.length === 1);
      scripts[0]!.dispatchEvent(new Event('load'));
      await waitFor(() => l2d.host.querySelector('[data-live2d="ready"]') !== null);
      hub.push({ expression: 'Emote-SMILE', intensity: 1, holdMs: 500, source: 'requested_emotion' });
      expect(l2d.host.innerHTML).not.toContain('NaN');
      expect(timeouts.length).toBeGreaterThanOrEqual(1);
      for (const delay of timeouts) expect(Number.isFinite(delay) && delay >= 0).toBe(true);
      l2d.unmount();

      const atlasRoot = await dom.render(
        <AtlasPortrait
          rig={{
            kind: 'atlas',
            baseUrl: `${ORIGIN}/atlas`,
            manifest: {
              version: 1,
              id: 'nan-atlas',
              neutral: 'sheet.png',
              mouths: [],
              atlas: {
                sheet: 'sheet.png',
                frameWidth: 64,
                frameHeight: 64,
                columns: 2,
                rows: 1,
                neutral: { row: 0, col: 0 },
                states: { idle: { row: 0, frames: 2, durationMs: 400, loop: true } },
              },
            },
          }}
          reading={{ set: { base: 'sheet.png', mouth1: 'sheet.png', mouth2: 'sheet.png' }, name: 'Fox', level: 0, active: false, state: 'idle' }}
          life={STILL_LIFE}
          reducedMotion={false}
        />,
      );
      roots.push(atlasRoot);
      await waitFor(() => atlasRoot.host.querySelector('[data-rig="atlas"]') !== null);
      expect(atlasRoot.host.innerHTML).not.toContain('NaN');
      expect(intervals.length).toBeGreaterThanOrEqual(1);
      for (const delay of intervals) expect(Number.isFinite(delay) && delay > 0).toBe(true);
      atlasRoot.unmount();
    } finally {
      performance.now = origPerfNow;
      window.setTimeout = origSetTimeout;
      window.setInterval = origSetInterval;
    }
  });
});
