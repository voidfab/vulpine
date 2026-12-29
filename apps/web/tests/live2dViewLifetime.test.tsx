import React from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Live2DDraw, Live2DPortrait as PortraitComponent, Live2DRig } from '../src/live2d/Live2DPortrait';
import type { Live2DPlan } from '../src/live2d/modelFiles';
import type { Live2DStage } from '../src/live2d/pixiStage';
import { createExpressionHub, type ExpressionDriver } from '../src/live2d/expressionPick';
import { installDom, waitFor, type Dom, type Mounted } from './dom/harness';
import { flushUiFixture } from './dom/uiFixtureEvidence';

const ORIGIN = 'https://live2d-view.invalid';
const PROBE = Symbol.for('vulpine.test.live2d-view-lifetime');
const EXPRESSION = { Type: 'Live2D Expression', Parameters: [{ Id: 'ParamMouthForm', Value: 1, Blend: 'Add' }] };

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(reason: unknown): void };
function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve'];
  let reject!: Deferred<T>['reject'];
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function stageProbe() {
  const calls = { destroyed: 0, parameters: 0, configured: 0, frames: 0, resized: 0 };
  const values = new Map<string, number>();
  const stage: Live2DStage = {
    model: {
      parameterIds: () => { calls.parameters += 1; return ['ParamMouthOpenY', 'ParamMouthForm']; },
      get: (id) => values.get(id) ?? 0,
      set: (id, value) => { values.set(id, value); },
    },
    onBeforeModelUpdate: () => { calls.configured += 1; },
    animates: () => false,
    frame: () => { calls.frames += 1; },
    resize: () => { calls.resized += 1; },
    setStill() {},
    textures: { count: 0, bytes: 0, side: 0 },
    destroy: () => { calls.destroyed += 1; },
  };
  return { stage, calls };
}

type StageCall = { canvas: HTMLCanvasElement; plan: Live2DPlan; result: Deferred<Live2DStage> };
function rendererProbe() {
  const gate = deferred<void>();
  const calls: StageCall[] = [];
  const cleanup: { held: boolean; pending: (() => void)[] } = { held: false, pending: [] };
  return {
    gate, calls, cleanup, imports: 0,
    retireEffect(retire: () => void) {
      if (cleanup.held) cleanup.pending.push(retire);
      else retire();
    },
    releaseCleanup() {
      cleanup.held = false;
      for (const retire of cleanup.pending.splice(0)) retire();
    },
    createStage(canvas: HTMLCanvasElement, plan: Live2DPlan) {
      const result = deferred<Live2DStage>();
      calls.push({ canvas, plan, result });
      return result.promise;
    },
  };
}

const built = await Bun.build({
  entrypoints: [new URL('../src/live2d/Live2DPortrait.tsx', import.meta.url).pathname],
  target: 'bun', packages: 'external',
  banner: `const __live2dViewProbe = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(PROBE))})];`,
  plugins: [{ name: 'live2d-view-dependencies', setup(build) {
    build.onResolve({ filter: /^live2d-test-original-react$/ }, () => ({ path: Bun.resolveSync('react', new URL('.', import.meta.url).pathname), external: true }));
    build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'live2d-react' }));
    build.onLoad({ filter: /.*/, namespace: 'live2d-react' }, () => ({ loader: 'js', contents: `
      import React, { useEffect as effect, useRef, useState } from 'live2d-test-original-react';
      export { React as default, useRef, useState };
      export function useEffect(setup, deps) {
        effect(() => {
          const retire = setup();
          return typeof retire === 'function' ? () => __live2dViewProbe.retireEffect(retire) : retire;
        }, deps);
      }
    ` }));
    build.onResolve({ filter: /^\.\/pixiStage$/ }, () => ({ path: 'renderer', namespace: 'live2d-view' }));
    build.onLoad({ filter: /.*/, namespace: 'live2d-view' }, () => ({ loader: 'js', contents: `
      const probe = __live2dViewProbe;
      probe.imports += 1;
      await probe.gate.promise;
      export const createLive2DStage = (...args) => probe.createStage(...args);
    ` }));
    build.onResolve({ filter: /^[^./]/ }, (args) => ({ path: Bun.resolveSync(args.path, args.resolveDir), external: true }));
  } }],
});
if (!built.success) throw new AggregateError(built.logs, 'Could not compile the actual Live2D portrait');
const compiled = await built.outputs[0]!.text();
let moduleId = 0;
let dom: Dom;
let Portrait: typeof PortraitComponent;
let renderer: ReturnType<typeof rendererProbe>;
let originalFetch: typeof fetch;
let originalProbe: PropertyDescriptor | undefined;
let roots: Mounted[];
let scripts: HTMLScriptElement[];
let requests: { url: string; signal: AbortSignal | null | undefined; result: Deferred<Response> }[];
let frames: Map<number, FrameRequestCallback>;
let forbidden: string[];
let ignoreAbort: boolean;
const settle = flushUiFixture;

beforeEach(async () => {
  originalFetch = globalThis.fetch;
  originalProbe = Object.getOwnPropertyDescriptor(globalThis, PROBE);
  dom = await installDom();
  renderer = rendererProbe();
  Object.defineProperty(globalThis, PROBE, { configurable: true, value: renderer });
  roots = []; scripts = []; requests = []; forbidden = []; frames = new Map(); ignoreAbort = false;
  let nextFrame = 1;
  window.requestAnimationFrame = (callback) => { const id = nextFrame++; frames.set(id, callback); return id; };
  window.cancelAnimationFrame = (id) => { frames.delete(id); };
  const append = dom.document.head.appendChild.bind(dom.document.head);
  dom.document.head.appendChild = <T extends Node>(node: T): T => {
    if (node instanceof HTMLScriptElement) { scripts.push(node); return node; }
    return append(node);
  };
  globalThis.fetch = /* SAFETY: test fixture narrows runtime value to asserted type */ ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith(`${ORIGIN}/`) || !url.endsWith('.exp3.json')) {
      forbidden.push(url);
      return Promise.reject(new Error('Unowned network forbidden in Live2D view test'));
    }
    const result = deferred<Response>();
    const signal = init?.signal;
    requests.push({ url, signal, result });
    const abort = () => { if (!ignoreAbort) result.reject(new DOMException('Controlled view cancellation', 'AbortError')); };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    return result.promise;
  }) as typeof fetch;
  const source = `${compiled}\n// isolated view module ${++moduleId}`;
  ({ Live2DPortrait: Portrait } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`));
});

afterEach(async () => {
  try {
    renderer.releaseCleanup();
    for (const root of roots) root.unmount();
    releaseCore();
    renderer.gate.resolve();
    await settle();
    answerExpressions();
    await settle();
    for (const call of renderer.calls) call.result.resolve(stageProbe().stage);
    await settle();
    await dom.uninstall();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProbe) Object.defineProperty(globalThis, PROBE, originalProbe);
    else Reflect.deleteProperty(globalThis, PROBE);
  }
  expect(forbidden).toEqual([]);
  expect(frames.size).toBe(0);
});

type LoadedRig = Extract<Live2DRig, { plan: Live2DPlan }>;
function rig(name: string, picks: ExpressionDriver = createExpressionHub()): LoadedRig {
  const expressions = ['Emote-SMILE', 'Emote-REST'].map((emote) => ({ name: emote, file: `exp/${emote}.exp3.json` }));
  return {
    kind: 'live2d', picks, model3: { Version: 3 },
    plan: {
      name, modelUrl: `${ORIGIN}/${name}/fixture.model3.json`, folderUrl: `${ORIGIN}/${name}`,
      expressions, emotes: expressions.map((expression) => expression.name),
      mouthParams: ['ParamMouthOpenY'], mouthFormParams: ['ParamMouthForm'],
      idleMotion: null, physics: null, core: `${window.location.origin}/cubism.js`,
    },
  };
}
function view(loaded: Live2DRig, draws: Live2DDraw[] = []) {
  return <Portrait rig={loaded} level={0} reducedMotion onDraw={(draw) => draws.push(draw)} />;
}
async function mount(loaded: LoadedRig, draws: Live2DDraw[] = []) {
  const root = await dom.render(view(loaded, draws));
  roots.push(root);
  await waitFor(() => !!root.host.querySelector('canvas') && draws.some((draw) => draw.state === 'loading'), 4000, 'claimed canvas loading effect');
  return root;
}
function releaseCore() {
  for (const script of scripts) script.dispatchEvent(new Event('load'));
}
function answerExpressions(name?: string) {
  for (const request of requests) {
    if (!name || request.url.startsWith(`${ORIGIN}/${name}/`)) request.result.resolve(Response.json(EXPRESSION));
  }
}
async function beginExpressions() {
  releaseCore();
  await waitFor(() => requests.length > 0 && renderer.imports === 1, 500, 'expressions and lazy renderer');
}
async function beginStage() {
  await beginExpressions();
  answerExpressions();
  renderer.gate.resolve();
  await waitFor(() => renderer.calls.length === 1, 500, 'stage creation');
  return renderer.calls[0]!;
}

const retirements = ['hidden', 'unloaded', 'unmounted', 'secondary'] as const;
type Retirement = typeof retirements[number];
async function retire(root: Mounted, loaded: LoadedRig, mode: Retirement) {
  if (mode === 'unmounted') root.unmount();
  else if (mode === 'hidden') root.rerender(<div>Participant hidden</div>);
  else if (mode === 'unloaded') root.rerender(view({ kind: 'live2d', plan: null, picks: loaded.picks, note: 'Model unloaded' }));
  else root.rerender(<Portrait rig={loaded} level={0} reducedMotion secondary />);
  await waitFor(() => !root.host.querySelector('canvas'), 500, 'view retirement');
  await settle();
}

describe('Live2D renderer work belongs to the mounted view, not shared Core', () => {
  for (const mode of retirements) {
    test(`${mode} while Core is pending never starts expressions or the renderer import`, async () => {
      const loaded = rig('retired');
      const draws: Live2DDraw[] = [];
      const root = await mount(loaded, draws);
      expect(scripts).toHaveLength(1);
      expect(requests).toHaveLength(0);
      expect(renderer.imports).toBe(0);
      await retire(root, loaded, mode);
      const before = [...draws];
      releaseCore();
      await settle();
      expect(requests).toHaveLength(0);
      expect(renderer.imports).toBe(0);
      expect(renderer.calls).toHaveLength(0);
      expect(draws).toEqual(before);
    });
  }

  test('retiring a Core waiter preserves the shared load and the other visible view', async () => {
    const retired = rig('retired');
    const active = rig('active');
    const first = await mount(retired);
    const second = await mount(active);
    expect(scripts).toHaveLength(1);
    await retire(first, retired, 'hidden');
    await beginExpressions();
    expect(scripts).toHaveLength(1);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(active.plan.expressions.map((entry) => `/active/${entry.file}`));
    expect(requests.every((request) => request.signal && !request.signal.aborted)).toBe(true);
    answerExpressions();
    renderer.gate.resolve();
    await waitFor(() => renderer.calls.length === 1);
    const current = stageProbe();
    renderer.calls[0]!.result.resolve(current.stage);
    await waitFor(() => second.host.querySelector('[data-live2d="ready"]') !== null);
    expect(renderer.calls[0]!.plan).toEqual(active.plan);
    expect(current.calls.destroyed).toBe(0);
  });

  test('the waiting copy takes the claim without reviving the retired owner after shared Core', async () => {
    const loaded = rig('claimed');
    const first = await mount(loaded);
    const second = await dom.render(view(loaded));
    roots.push(second);
    await waitFor(() => second.host.querySelector('[data-live2d="elsewhere"]') !== null);
    expect(scripts).toHaveLength(1);
    await retire(first, loaded, 'hidden');
    await waitFor(() => second.host.querySelector('canvas') !== null);
    await beginExpressions();
    expect(requests).toHaveLength(loaded.plan.emotes.length);
    answerExpressions();
    renderer.gate.resolve();
    await waitFor(() => renderer.calls.length === 1);
    expect(renderer.calls[0]!.canvas).toBe(second.host.querySelector('canvas')!);
    renderer.calls[0]!.result.resolve(stageProbe().stage);
    await waitFor(() => second.host.querySelector('[data-live2d="ready"]') !== null);
  });

  test('hiding aborts every in-flight expression fetch while an already-started import is only fenced', async () => {
    const loaded = rig('aborted');
    const draws: Live2DDraw[] = [];
    const root = await mount(loaded, draws);
    await beginExpressions();
    expect(requests).toHaveLength(loaded.plan.emotes.length);
    expect(requests.every((request) => request.signal && !request.signal.aborted)).toBe(true);
    await retire(root, loaded, 'hidden');
    expect(requests.every((request) => request.signal?.aborted)).toBe(true);
    const before = [...draws];
    renderer.gate.resolve();
    await settle();
    expect(renderer.imports).toBe(1);
    expect(renderer.calls).toHaveLength(0);
    expect(draws).toEqual(before);
  });

  test('aborting one view neither aborts nor retires the other view, including its picks and frame loop', async () => {
    const retired = rig('retired');
    const activeHub = createExpressionHub();
    const active = rig('active', activeHub);
    const first = await mount(retired);
    const second = await mount(active);
    await beginExpressions();
    expect(requests).toHaveLength(4);
    expect(new Set(requests.map((request) => request.signal)).size).toBe(2);
    await retire(first, retired, 'unloaded');
    const old = requests.filter((request) => request.url.includes('/retired/'));
    const current = requests.filter((request) => request.url.includes('/active/'));
    expect(old.every((request) => request.signal?.aborted)).toBe(true);
    expect(current.every((request) => request.signal && !request.signal.aborted)).toBe(true);
    answerExpressions('active');
    renderer.gate.resolve();
    await waitFor(() => renderer.calls.length === 1);
    const shown = stageProbe();
    renderer.calls[0]!.result.resolve(shown.stage);
    await waitFor(() => second.host.querySelector('[data-live2d="ready"]') !== null);
    activeHub.push({ expression: 'Emote-SMILE', intensity: 1, holdMs: 0, source: 'requested_emotion' });
    expect(second.host.querySelector('[data-expression="Emote-SMILE"]')).not.toBeNull();
    expect(frames.size).toBe(1);
    expect(shown.calls.destroyed).toBe(0);
    second.unmount();
    expect(shown.calls.destroyed).toBe(1);
    expect(frames.size).toBe(0);
    activeHub.push({ expression: null, intensity: 1, holdMs: 0, source: 'requested_emotion' });
    expect(frames.size).toBe(0);
  });

  for (const outcome of ['resolve', 'reject'] as const) {
    test(`a renderer import that ${outcome}s after canvas removal is fenced before passive cleanup`, async () => {
      const loaded = rig('importing');
      const draws: Live2DDraw[] = [];
      const root = await mount(loaded, draws);
      await beginExpressions();
      answerExpressions();
      renderer.cleanup.held = true;
      await retire(root, loaded, 'unloaded');
      await settle();
      expect(renderer.cleanup.pending.length).toBeGreaterThan(0);
      expect(requests.every((request) => request.signal && !request.signal.aborted)).toBe(true);
      const before = [...draws];
      if (outcome === 'resolve') renderer.gate.resolve();
      else renderer.gate.reject(new Error('Controlled renderer import failure'));
      await settle();
      expect(renderer.calls).toHaveLength(0);
      expect(draws).toEqual(before);
    });

    test(`a stage that ${outcome}s after canvas removal is retired before passive cleanup`, async () => {
      const loaded = rig('creating');
      const draws: Live2DDraw[] = [];
      const root = await mount(loaded, draws);
      const pending = await beginStage();
      renderer.cleanup.held = true;
      await retire(root, loaded, 'unloaded');
      await settle();
      expect(renderer.cleanup.pending.length).toBeGreaterThan(0);
      const before = [...draws];
      const late = stageProbe();
      if (outcome === 'resolve') pending.result.resolve(late.stage);
      else pending.result.reject(new Error('Controlled late stage failure'));
      await settle();
      expect(late.calls).toEqual({ destroyed: outcome === 'resolve' ? 1 : 0, parameters: 0, configured: 0, frames: 0, resized: 0 });
      expect(draws).toEqual(before);
      expect(frames.size).toBe(0);
    });

    test(`a renderer import that ${outcome}s after unload cannot create a stage or publish status`, async () => {
      const loaded = rig('importing');
      const draws: Live2DDraw[] = [];
      const root = await mount(loaded, draws);
      await beginExpressions();
      answerExpressions();
      await retire(root, loaded, 'unloaded');
      const before = [...draws];
      if (outcome === 'resolve') renderer.gate.resolve();
      else renderer.gate.reject(new Error('Controlled renderer import failure'));
      await settle();
      expect(renderer.calls).toHaveLength(0);
      expect(draws).toEqual(before);
    });

    test(`a stage that ${outcome}s after unmount cannot configure a model or publish status`, async () => {
      const loaded = rig('creating');
      const draws: Live2DDraw[] = [];
      const root = await mount(loaded, draws);
      const pending = await beginStage();
      await retire(root, loaded, 'unmounted');
      const before = [...draws];
      const late = stageProbe();
      if (outcome === 'resolve') pending.result.resolve(late.stage);
      else pending.result.reject(new Error('Controlled late stage failure'));
      await settle();
      expect(late.calls).toEqual({ destroyed: outcome === 'resolve' ? 1 : 0, parameters: 0, configured: 0, frames: 0, resized: 0 });
      expect(draws).toEqual(before);
      expect(frames.size).toBe(0);
    });
  }

  test('a superseded fetch that ignores abort cannot replace its successor stage or status', async () => {
    ignoreAbort = true;
    const loaded = rig('old');
    const draws: Live2DDraw[] = [];
    const root = await mount(loaded, draws);
    await beginExpressions();
    const oldRequests = [...requests];
    const replacement = rig('replacement', loaded.picks);
    root.rerender(view(replacement, draws));
    await waitFor(() => requests.some((request) => request.url.includes('/replacement/')));
    expect(oldRequests.every((request) => request.signal?.aborted)).toBe(true);
    renderer.gate.resolve();
    answerExpressions('replacement');
    await waitFor(() => renderer.calls.length === 1);
    const current = stageProbe();
    renderer.calls[0]!.result.resolve(current.stage);
    await waitFor(() => root.host.querySelector('[data-live2d="ready"]') !== null);
    const before = [...draws];
    answerExpressions('old');
    await settle();
    expect(renderer.calls).toHaveLength(1);
    expect(renderer.calls[0]!.plan.name).toBe('replacement');
    expect(draws).toEqual(before);
    expect(current.calls.destroyed).toBe(0);
  });

  test('a superseded late stage is disposed without touching the successor stage or status', async () => {
    const loaded = rig('old');
    const draws: Live2DDraw[] = [];
    const root = await mount(loaded, draws);
    const oldCall = await beginStage();
    const replacement = rig('replacement', loaded.picks);
    root.rerender(view(replacement, draws));
    await waitFor(() => requests.some((request) => request.url.includes('/replacement/')));
    answerExpressions('replacement');
    await waitFor(() => renderer.calls.length === 2);
    const current = stageProbe();
    renderer.calls[1]!.result.resolve(current.stage);
    await waitFor(() => root.host.querySelector('[data-live2d="ready"]') !== null);
    const before = [...draws];
    const late = stageProbe();
    oldCall.result.resolve(late.stage);
    await settle();
    expect(late.calls.destroyed).toBe(1);
    expect(late.calls.parameters).toBe(0);
    expect(late.calls.configured).toBe(0);
    expect(draws).toEqual(before);
    expect(current.calls.destroyed).toBe(0);
    root.unmount();
    expect(current.calls.destroyed).toBe(1);
    expect(late.calls.destroyed).toBe(1);
  });

  test('an active view still reports a renderer import error', async () => {
    const draws: Live2DDraw[] = [];
    const root = await mount(rig('broken'), draws);
    await beginExpressions();
    renderer.gate.reject(new Error('Controlled renderer import failure'));
    await waitFor(() => root.host.querySelector('[data-live2d="error"]') !== null);
    expect(draws.at(-1)).toMatchObject({ state: 'error', note: 'Live2D broken failed: Controlled renderer import failure' });
    expect(renderer.calls).toHaveLength(0);
  });

  test('switching a claimed portrait onto an already-claimed rig key yields the canvas instead of mounting a duplicate', async () => {
    const firstRig = rig('first');
    const secondRig = rig('second');
    const firstRoot = await mount(firstRig);
    const secondRoot = await mount(secondRig);
    await waitFor(() => firstRoot.host.querySelector('[data-live2d="loading"]') !== null);
    await waitFor(() => secondRoot.host.querySelector('[data-live2d="loading"]') !== null);

    secondRoot.rerender(view(firstRig));
    await waitFor(() => secondRoot.host.querySelector('[data-live2d="elsewhere"]') !== null);
    expect(secondRoot.host.querySelector('canvas')).toBeNull();
    firstRoot.unmount();
    await waitFor(() => secondRoot.host.querySelector('[data-live2d="loading"]') !== null);
  });
});
