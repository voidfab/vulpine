import { Window } from 'happy-dom';
import type { ReactNode } from 'react';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import type { VigilOptions } from '../../src/operations/vigilOptions';
import type { VigilSession } from '../../src/session/useVigilSession';
import { readVigilSettings } from '../../src/settings';
import { scriptedCall } from '../../src/showcase/scripted';

const OVERRIDE = ['window', 'self', 'document', 'navigator', 'location', 'Event', 'EventTarget', 'CustomEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;

const KEEP = new Set(['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'fetch', 'Blob', 'URL', 'URLSearchParams', 'performance', 'console', 'crypto', 'TextEncoder', 'TextDecoder', 'ArrayBuffer', 'Uint8Array']);

export type Mounted = {
  host: HTMLElement;
  rerender(node: ReactNode): void;
  unmount(): void;
};

export type Dom = {
  window: Window;
  document: Document;
  render(node: ReactNode): Promise<Mounted>;
  uninstall(): Promise<void>;
};

export async function installDom(url = 'http://127.0.0.1:5173/'): Promise<Dom> {
  const window = new Window({ url, width: 1280, height: 800 });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const put = (name: string, value: unknown) => {
    if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true, enumerable: false });
  };
  for (const name of Object.getOwnPropertyNames(window)) {
    if (KEEP.has(name) || name in globalThis) continue;
    put(name, Reflect.get(window, name));
  }
  for (const name of OVERRIDE) put(name, name === 'window' || name === 'self' ? window : Reflect.get(window, name));
  put('IS_REACT_ACT_ENVIRONMENT', false);
  const { createRoot } = await import('react-dom/client');
  const roots: { unmount(): void }[] = [];
  const { document } = globalThis;
  return {
    window,
    document,
    async render(node) {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      roots.push(root);
      root.render(node);
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { host, rerender: (next) => root.render(next), unmount: () => root.unmount() };
    },
    async uninstall() {
      for (const root of roots.splice(0)) root.unmount();
      await window.happyDOM.abort();
      await window.happyDOM.close();
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

export async function waitFor(check: () => boolean, timeoutMs = 4000, what = 'the condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (check()) return;
    if (Date.now() > deadline) throw new Error(`waitFor: ${what} did not hold within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function clipFetch(): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const stub = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    return new Response(new Blob([Uint8Array.of(137, 80, 78, 71)], { type: 'image/apng' }), { status: 200, headers: { 'Content-Type': 'image/apng' } });
  }) as typeof fetch;
  return { fetch: stub, urls };
}

const NOOP = () => {};
const BASE_FACE = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png' };
const BASE_ACTIONS = {
  chooseMic: NOOP, toggleStatus: NOOP, toggleAutoMic: NOOP, switchCharacter: NOOP, switchModel: NOOP,
  openMemory: NOOP, openOperations: NOOP, openTranscript: NOOP, openVoice: NOOP,
};

export function testVigilSession(overrides: Partial<VigilSession> = {}): VigilSession {
  const base = scriptedCall({
    phase: 'idle', progress: 0, level: 0, history: [], stations: [], station: 0, tuning: false, mood: 'wry', tick: 0,
    plugins: pluginReadingsFromCounts(), supportFace: () => BASE_FACE, operatorFace: BASE_FACE,
    controls: { micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, showStatus: true, autoMicEnabled: true, llmModel: 'codex' },
    nowMs: 0,
  }, BASE_ACTIONS).session;
  return { ...base, ...overrides };
}

export function testDouble<T>(value: unknown): T {
  return value as T;
}

export function testVigilOptions(overrides: Partial<VigilOptions> = {}): VigilOptions {
  return {
    settings: readVigilSettings({ env: {}, search: '', origin: 'http://127.0.0.1:5173', storage: null }),
    update: NOOP,
    portraitStatus: '',
    supportRig: undefined,
    rigNames: [],
    live2d: { emotes: [], wear: NOOP, worn: null },
    roamNow: false,
    setRoamNow: NOOP,
    supportEffect: null,
    effectStats: null,
    camera: { state: 'off', word: 'off', start: () => undefined, stop: NOOP, choice: { deviceId: '', deviceLabel: '' }, cameras: [], choose: NOOP, refresh: () => undefined },
    operatorFeed: {},
    lastRig: null,
    reportRig: NOOP,
    caption: '',
    applyObserve: NOOP,
    clipRoute: false,
    setClipRoute: NOOP,
    setMotionPlan: NOOP,
    applyRoom: NOOP,
    ...overrides,
  };
}
