import React, { act } from 'react';
import { afterEach, describe, expect, test } from 'bun:test';
import type { ClipPortrait as ClipView, ClipFrameReader } from '../src/portrait/ClipPortrait';
import type { ClipDecodeEnv, ClipFrameSource, Compose2D, ComposeCanvas, ImageDecoderClass, LruLoads as Cache } from '../src/portrait/clipFrames';
import { pngChunk, PNG_SIGNATURE } from '../src/portrait/apng';
import type { VigilRig } from '../src/portrait/rig';
import { installDom, testDouble, type Dom, type Mounted } from './dom/harness';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

const built = await Bun.build({
  entrypoints: [new URL('../src/portrait/ClipPortrait.tsx', import.meta.url).pathname],
  target: 'bun', packages: 'external',
  define: { fetch: '__clipEnv.fetch', URL: '__clipEnv.URL', globalThis: '__clipEnv', createImageBitmap: '__clipEnv.createImageBitmap', OffscreenCanvas: 'undefined', setTimeout: '__clipEnv.setTimeout', clearTimeout: '__clipEnv.clearTimeout', performance: '__clipEnv.performance' },
  banner: 'let __clipEnv; export function setClipEnv(env) { __clipEnv = env; }',
  plugins: [{ name: 'clip-lifetime-capabilities', setup(build) {
    build.onResolve({ filter: /^[^./]/ }, (args) => ({ path: Bun.resolveSync(args.path, args.resolveDir), external: true }));
    build.onLoad({ filter: /\/ClipPortrait\.tsx$/ }, async (args) => ({
      contents: `${await Bun.file(args.path).text()}\nexport const clipCaches = { blobs, decoded };\nexport { decodeClipFrames, LruLoads } from './clipFrames';`, loader: 'tsx',
    }));
  } }],
});
if (!built.success) throw new AggregateError(built.logs, 'Could not compile the actual clip renderer');
const { ClipPortrait, clipCaches, decodeClipFrames, LruLoads, setClipEnv } = await import(
  `data:text/javascript;base64,${Buffer.from(await built.outputs[0]!.text()).toString('base64')}`
) as {
  ClipPortrait: typeof ClipView;
  clipCaches: { blobs: Cache<Blob>; decoded: Cache<ClipFrameSource> };
  decodeClipFrames: typeof import('../src/portrait/clipFrames').decodeClipFrames;
  LruLoads: typeof Cache;
  setClipEnv(env: unknown): void;
};
setClipEnv({ performance });

const frameRef = (): { current: ClipFrameReader | null } => ({ current: null });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const tick = async () => { for (let n = 0; n < 30; n += 1) await Promise.resolve(); };
async function batch(task: () => void | Promise<void>) { await act(async () => { await task(); await tick(); }); }

function animation(count = 10) {
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const parts = [PNG_SIGNATURE, pngChunk('IHDR', Uint8Array.from([...u32(4), ...u32(4), 8, 6, 0, 0, 0])), pngChunk('acTL', Uint8Array.from([...u32(count), ...u32(0)]))];
  let seq = 0;
  for (let i = 0; i < count; i += 1) {
    parts.push(pngChunk('fcTL', Uint8Array.from([...u32(seq++), ...u32(4), ...u32(4), ...u32(0), ...u32(0), 0, 1, 0, 25, 0, 0])));
    parts.push(i ? pngChunk('fdAT', Uint8Array.from([...u32(seq++), i])) : pngChunk('IDAT', Uint8Array.of(i)));
  }
  parts.push(pngChunk('IEND', new Uint8Array()));
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.length; }
  return bytes;
}
const bytes = animation();
const blob = () => new Blob([bytes], { type: 'image/apng' });
type Bitmap = ImageBitmap & { closed: number };
function bitmap(width = 4, height = 4): Bitmap {
  const frame: Bitmap = { width, height, closed: 0, close() { frame.closed += 1; } };
  return frame;
}
function videoFrame(): VideoFrame & { closed: number } {
  const rect: DOMRectReadOnly = {
    x: 0, y: 0, width: 4, height: 4, top: 0, left: 0, right: 4, bottom: 4,
    toJSON: () => ({ x: 0, y: 0, width: 4, height: 4, top: 0, left: 0, right: 4, bottom: 4 }),
  };
  const frame: VideoFrame & { closed: number } = {
    codedWidth: 4, codedHeight: 4, codedRect: rect, visibleRect: rect, displayWidth: 4, displayHeight: 4,
    colorSpace: { fullRange: null, matrix: null, primaries: null, transfer: null, toJSON: () => ({}) },
    duration: null, timestamp: 0, format: null, closed: 0,
    close() { frame.closed += 1; },
    allocationSize() { throw new Error('Lifetime fixture has no decoded pixel allocation'); },
    clone() { throw new Error('Lifetime fixture does not clone video resources'); },
    async copyTo() { throw new Error('Lifetime fixture does not copy decoded pixels'); },
  };
  return frame;
}
function imageData(width: number, height: number): ImageData {
  return { width, height, colorSpace: 'srgb', data: new Uint8ClampedArray(width * height * 4) };
}
function composeCanvas(width: number, height: number, drawImage: Compose2D['drawImage'] = () => {}): ComposeCanvas {
  return { width, height, source: imageData(width, height), context: {
    clearRect() {}, drawImage, getImageData: (_x, _y, w, h) => imageData(w, h), putImageData() {},
  } };
}

type Request = { url: string; signal?: AbortSignal | null; answer: ReturnType<typeof deferred<Response>>; reads: number };
type BitmapJob = { input: unknown; result: ReturnType<typeof deferred<Bitmap>> };
let dom: Dom | undefined;
let mounted: Mounted | undefined;
let serial = 0;
const requests: Request[] = [];
const jobs: BitmapJob[] = [];
const urls = new Set<string>();
const revoked: string[] = [];
const idle = new Map<number, () => void>();
const draws: unknown[] = [];
let env: JsonRecord;
let canvasContext: PropertyDescriptor | undefined;

async function setup() {
  dom = await installDom();
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: true });
  canvasContext = Object.getOwnPropertyDescriptor(dom.window.HTMLCanvasElement.prototype, 'getContext');
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { configurable: true,
    value: () => composeCanvas(4, 4, (image) => { draws.push(image); }).context,
  });
  env = {
    performance,
    fetch: (url: string, init?: RequestInit) => {
      const request: Request = { url, signal: init?.signal, answer: deferred<Response>(), reads: 0 };
      requests.push(request);
      return request.answer.promise;
    },
    URL: { createObjectURL: () => { const url = `blob:clip-lifetime-${++serial}`; urls.add(url); return url; }, revokeObjectURL: (url: string) => { urls.delete(url); revoked.push(url); } },
    ImageDecoder: null,
    createImageBitmap: (input: unknown) => { const job = { input, result: deferred<Bitmap>() }; jobs.push(job); return job.result.promise; },
    requestIdleCallback: (callback: () => void) => { const id = ++serial; idle.set(id, callback); return id; },
    cancelIdleCallback: (id: number) => { idle.delete(id); },
    setTimeout: (callback: () => void) => { const id = ++serial; idle.set(id, callback); return id; },
    clearTimeout: (id: number) => { idle.delete(id); },
  };
  setClipEnv(env);
}
function rig(prefetch = false, copies = true): Extract<VigilRig, { kind: 'clip' }> {
  return {
    kind: 'clip', baseUrl: `https://clip-lifetime.invalid/${++serial}`,
    manifest: { version: 1, id: 'synthetic', neutral: 'idle.apng', mouths: [], canvas: { w: 4, h: 4 }, clips: {
      states: { idle: { file: 'idle.apng', loop: true }, ...(prefetch ? { notification: { file: 'notification.apng', loop: false, durationMs: 60_000 }, thinking: { file: 'thinking.apng', loop: true } } : {}) },
      sleepAfterMs: 0,
    } },
    ...(copies ? { pictures: { 'idle.apng': 'idle.webp', 'notification.apng': 'notification.webp', 'thinking.apng': 'thinking.webp' } } : {}),
  };
}
function view(rig: Extract<VigilRig, { kind: 'clip' }>, options: Partial<React.ComponentProps<typeof ClipPortrait>> = {}, key = 'view') {
  return <ClipPortrait key={key} rig={rig} reading={{ state: 'idle' }} reducedMotion={false} {...options} />;
}
async function mount(node: React.ReactNode) { await batch(async () => { mounted = await dom!.render(node); }); }
async function retire() { await batch(() => mounted!.rerender(null)); }
async function answer(request: Request, value: Blob | null = blob()) {
  await batch(() => request.answer.resolve(testDouble<Response>({ ok: !!value, blob: async () => { request.reads += 1; return value!; } })));
}
async function resolveJobs(from = 0) {
  const frames = jobs.slice(from).map(() => bitmap());
  await batch(() => { jobs.slice(from).forEach((job, i) => job.result.resolve(frames[i]!)); });
  return frames;
}
async function finishBitmaps(from = 0) {
  const frames: Bitmap[] = [];
  for (let pass = 0; from < jobs.length && pass < 8; pass += 1) {
    const end = jobs.length;
    frames.push(...await resolveJobs(from));
    from = end;
  }
  return frames;
}
async function runIdle() {
  const callbacks = [...idle.values()]; idle.clear();
  await batch(() => callbacks.forEach((callback) => callback()));
}

afterEach(async () => {
  try {
    if (dom) await batch(() => mounted?.rerender(null));
    clipCaches.blobs.clear(); clipCaches.decoded.clear();
    await tick();
  } finally {
    try {
      if (dom) {
        if (canvasContext) Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', canvasContext);
        else Reflect.deleteProperty(dom.window.HTMLCanvasElement.prototype, 'getContext');
        Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, writable: true, value: false });
        await dom.uninstall();
      }
    } finally {
      dom = undefined; mounted = undefined; canvasContext = undefined;
      requests.length = 0; jobs.length = 0; urls.clear(); revoked.length = 0; idle.clear(); draws.length = 0;
      setClipEnv({ performance });
    }
  }
});

describe('actual ClipPortrait requester lifetimes', () => {
  test('per-play unmount aborts the final fetch and does not start a stale APNG fallback', async () => {
    await setup(); await mount(view(rig()));
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    await retire();
    expect(request.signal?.aborted).toBe(true);
    await answer(request, null);
    expect(requests).toHaveLength(1);
    expect(urls.size).toBe(0);
  });

  test('a late successful fetch cannot read its body, create an object URL or start decode', async () => {
    await setup(); await mount(view(rig()));
    const request = requests[0]!;
    await retire(); await answer(request);
    expect(request.reads).toBe(0);
    expect(urls.size).toBe(0);
    expect(jobs).toHaveLength(0);
  });

  test('reduced-motion retirement aborts pending bytes and never decodes the late still', async () => {
    await setup(); await mount(view(rig(), { reducedMotion: true }));
    const request = requests[0]!;
    await retire();
    expect(request.signal?.aborted).toBe(true);
    await answer(request);
    expect(jobs).toHaveLength(0);
  });

  test('a still bitmap already decoding is fenced and closed when it arrives after retirement', async () => {
    await setup(); await mount(view(rig(), { reducedMotion: true }));
    await answer(requests[0]!);
    expect(jobs).toHaveLength(1);
    await retire();
    const [frame] = await resolveJobs();
    expect(frame!.closed).toBe(1);
    expect(draws).toHaveLength(0);
  });

  test('ASCII retirement aborts both pending picture and shared decode-byte requests', async () => {
    await setup(); const frames = frameRef();
    await mount(view(rig(), { frames, decodeFrames: true }));
    expect(requests).toHaveLength(2);
    const pending = [...requests];
    await retire();
    expect(pending.map((request) => request.signal?.aborted)).toEqual([true, true]);
    for (const request of pending) await answer(request);
    expect(requests).toHaveLength(2);
    expect(jobs).toHaveLength(0);
    expect(frames.current).toBeNull();
  });

  test('idle retirement cancels the scheduled callback before it can fetch anything', async () => {
    await setup(); await mount(view(rig(true)));
    expect(idle.size).toBe(1);
    await retire(); await runIdle();
    expect(requests).toHaveLength(1);
    expect(idle.size).toBe(0);
  });

  test('an in-flight idle prefetch is aborted, without fallback, decode or the next clip', async () => {
    await setup(); await mount(view(rig(true)));
    await answer(requests[0]!); await runIdle();
    expect(requests).toHaveLength(2);
    const prefetch = requests[1]!;
    expect(prefetch.url).toEndWith('/notification.webp');
    await retire();
    expect(prefetch.signal?.aborted).toBe(true);
    await answer(prefetch, null);
    expect(requests).toHaveLength(2);
    expect(jobs).toHaveLength(0);
    expect(urls.size).toBe(0);
  });
  test('the idle timeout fallback is cancelled and even an already queued callback cannot start work', async () => {
    await setup(); delete env.requestIdleCallback; delete env.cancelIdleCallback;
    await mount(view(rig(true))); const queued = [...idle.values()];
    expect(queued).toHaveLength(1); await retire(); expect(idle.size).toBe(0);
    await batch(() => queued.forEach((callback) => callback()));
    expect(requests).toHaveLength(1); expect(jobs).toHaveLength(0);
  });

  test('a body read already pending is aborted and its late Blob never enters arrayBuffer/decode', async () => {
    await setup(); await mount(view(rig(false, false), { decodeFrames: true, frames: { current: null } }));
    const body = deferred<Blob>(); let buffers = 0;
    const value = blob(); Object.defineProperty(value, 'arrayBuffer', { value: () => { buffers += 1; return Promise.resolve(bytes.buffer); } });
    const request = requests[0]!;
    await batch(() => request.answer.resolve(testDouble<Response>({ ok: true, blob: () => { request.reads += 1; return body.promise; } })));
    expect(request.reads).toBe(1);
    await retire();
    expect(request.signal?.aborted).toBe(true);
    await batch(() => body.resolve(value));
    expect(buffers).toBe(0);
    expect(jobs).toHaveLength(0);
    expect(urls.size).toBe(0);
  });

  test('an arrayBuffer already in progress is not abortable, but retirement blocks all subsequent decode', async () => {
    await setup(); const frames = frameRef();
    await mount(view(rig(false, false), { frames, decodeFrames: true }));
    const buffer = deferred<ArrayBuffer>(); let buffers = 0;
    const value = blob(); Object.defineProperty(value, 'arrayBuffer', { value: () => { buffers += 1; return buffer.promise; } });
    await answer(requests[0]!, value);
    expect(buffers).toBe(1);
    await retire();
    expect(clipCaches.decoded.keys()).toEqual([]);
    await batch(() => buffer.resolve(testDouble<ArrayBuffer>(bytes.buffer)));
    expect(buffers).toBe(1);
    expect(jobs).toHaveLength(0);
    expect(frames.current).toBeNull();
  });

  test('ASCII cancellation closes a late frame batch without composing, snapshotting or starting the next batch', async () => {
    await setup(); const frames = frameRef();
    await mount(view(rig(false, false), { frames, decodeFrames: true }));
    await answer(requests[0]!);
    expect(jobs).toHaveLength(8);
    await retire();
    const bitmaps = await resolveJobs();
    expect(bitmaps.map((frame) => frame.closed)).toEqual(Array(8).fill(1));
    expect(jobs).toHaveLength(8);
    expect(draws).toHaveLength(0);
    expect(frames.current).toBeNull();
  });

  test('ASCII cancellation closes known frames immediately and late snapshots when they settle', async () => {
    await setup(); await mount(view(rig(false, false), { frames: { current: null }, decodeFrames: true }));
    await answer(requests[0]!);
    const frames = await resolveJobs();
    expect(jobs).toHaveLength(16);
    await retire();
    expect(frames.map((frame) => frame.closed)).toEqual(Array(8).fill(1));
    const snapshots = await resolveJobs(8);
    expect(snapshots.map((frame) => frame.closed)).toEqual(Array(8).fill(1));
    expect(jobs).toHaveLength(16);
    expect(frames.map((frame) => frame.closed)).toEqual(Array(8).fill(1));
  });

  test('retiring an ASCII view leaves a plain peer fetch alive, but does not decode for the retired view', async () => {
    await setup(); const shared = rig(false, false); const frames = frameRef();
    await mount(<>{view(shared, { frames, decodeFrames: true }, 'ascii')}{view(shared, {}, 'plain')}</>);
    expect(requests).toHaveLength(1);
    await batch(() => mounted!.rerender(<>{view(shared, {}, 'plain')}</>));
    expect(requests[0]!.signal?.aborted).toBe(false);
    await answer(requests[0]!);
    expect(jobs).toHaveLength(0);
    expect(mounted!.host.querySelectorAll('img')).toHaveLength(1);
    expect(frames.current).toBeNull();
    await retire(); expect(urls.size).toBe(0);
  });

  test('disabling the ASCII pass aborts only its APNG, not the visible picture', async () => {
    await setup(); const shared = rig(); const frames = frameRef();
    await mount(view(shared, { frames, decodeFrames: true }));
    const picture = requests.find((request) => request.url.endsWith('.webp'))!;
    const apng = requests.find((request) => request.url.endsWith('.apng'))!;
    await batch(() => mounted!.rerender(view(shared, { frames, decodeFrames: false })));
    expect(apng.signal?.aborted).toBe(true);
    expect(picture.signal?.aborted).toBe(false);
    await answer(apng); await answer(picture);
    expect(jobs).toHaveLength(0);
    expect(mounted!.host.querySelectorAll('img')).toHaveLength(1);
  });

  test('two picture views share pending bytes and keep settled blobs; each play owns and revokes its URL', async () => {
    await setup(); const shared = rig();
    await mount(<>{view(shared, {}, 'a')}{view(shared, {}, 'b')}</>);
    expect(requests).toHaveLength(1);
    await batch(() => mounted!.rerender(<>{view(shared, {}, 'b')}</>));
    expect(requests[0]!.signal?.aborted).toBe(false);
    await answer(requests[0]!);
    const first = mounted!.host.querySelector('img')!.getAttribute('src')!;
    expect(urls.has(first)).toBe(true);
    await batch(() => mounted!.rerender(view(shared, { reading: { state: 'idle', avatar: { clip: 'idle', at: performance.now() } } }, 'b')));
    const second = mounted!.host.querySelector('img')!.getAttribute('src')!;
    expect(second).not.toBe(first);
    expect(revoked).toEqual([first]);
    expect(requests).toHaveLength(1);
    await retire();
    expect(urls.size).toBe(0);
    expect(revoked).toEqual([first, second]);
    expect(clipCaches.blobs.has(requests[0]!.url)).toBe(true);
    await batch(() => mounted!.rerender(view(shared)));
    expect(requests).toHaveLength(1);
    expect(mounted!.host.querySelector('img')).not.toBeNull();
  });

  test('a motion toggle never redraws a retired object URL, even when files and play keys are unchanged', async () => {
    await setup(); const shared = rig(); await mount(view(shared)); await answer(requests[0]!);
    const retired = mounted!.host.querySelector('img')!.getAttribute('src')!;
    await batch(() => mounted!.rerender(view(shared, { reducedMotion: true })));
    expect(revoked).toContain(retired); expect(jobs).toHaveLength(1);
    const api = testDouble<{ createObjectURL(): string }>(env.URL); const make = api.createObjectURL; let redrawn = false;
    api.createObjectURL = () => {
      redrawn ||= mounted!.host.querySelector('img')?.getAttribute('src') === retired;
      return make();
    };
    await batch(() => mounted!.rerender(view(shared)));
    expect(redrawn).toBe(false); expect(requests).toHaveLength(1);
    expect(mounted!.host.querySelector('img')!.getAttribute('src')).not.toBe(retired);
    const [late] = await resolveJobs(); expect(late!.closed).toBe(1); expect(draws).toHaveLength(0);
  });

  test('a rig change cancels old bytes and prevents their stale fallback from touching the new play', async () => {
    await setup(); const first = rig(); const second = rig();
    await mount(view(first)); const old = requests[0]!;
    await batch(() => mounted!.rerender(view(second)));
    expect(old.signal?.aborted).toBe(true);
    expect(requests).toHaveLength(2);
    await answer(old, null);
    expect(requests).toHaveLength(2);
    expect(mounted!.host.querySelector('img')).toBeNull();
    await answer(requests[1]!);
    expect(mounted!.host.querySelector('img')).not.toBeNull();
  });

  test('cancelling an idle APNG prefetch stops decode and the next pair', async () => {
    await setup(); await mount(view(rig(true), { frames: { current: null }, decodeFrames: true }));
    await runIdle();
    const picture = requests.find((request) => request.url.endsWith('/notification.webp'))!;
    await answer(picture);
    const apng = requests.find((request) => request.url.endsWith('/notification.apng'))!;
    expect(apng).toBeDefined();
    await retire();
    expect(apng.signal?.aborted).toBe(true);
    await answer(apng);
    expect(requests.some((request) => request.url.includes('/thinking.'))).toBe(false);
    expect(jobs).toHaveLength(0);
  });

  test('cancelling idle decode disposes its late batch and never warms the following clip', async () => {
    await setup(); await mount(view(rig(true), { frames: { current: null }, decodeFrames: true }));
    await runIdle();
    await answer(requests.find((request) => request.url.endsWith('/notification.webp'))!);
    await answer(requests.find((request) => request.url.endsWith('/notification.apng'))!);
    expect(jobs).toHaveLength(8);
    await retire(); const frames = await resolveJobs();
    expect(frames.map((frame) => frame.closed)).toEqual(Array(8).fill(1));
    expect(jobs).toHaveLength(8);
    expect(requests.some((request) => request.url.includes('/thinking.'))).toBe(false);
  });
  test('two ASCII views share one pending decoder; the active peer and its settled cache survive retirement', async () => {
    await setup(); const shared = rig(false, false);
    const a = frameRef(); const b = frameRef();
    await mount(<>{view(shared, { frames: a, decodeFrames: true }, 'a')}{view(shared, { frames: b, decodeFrames: true }, 'b')}</>);
    await answer(requests[0]!); expect(jobs).toHaveLength(8);
    await batch(() => mounted!.rerender(<>{view(shared, { frames: b, decodeFrames: true }, 'b')}</>));
    const images = await finishBitmaps();
    expect(jobs).toHaveLength(20);
    expect(a.current).toBeNull(); expect(b.current).toBeFunction(); expect(b.current!()).not.toBeNull();
    expect(images.filter((image) => image.closed === 0)).toHaveLength(10);
    await retire(); expect(b.current).toBeNull();
    expect(clipCaches.decoded.keys()).toHaveLength(1);
    expect(images.filter((image) => image.closed === 0)).toHaveLength(10);
    await batch(() => mounted!.rerender(view(shared, { frames: b, decodeFrames: true })));
    expect(requests).toHaveLength(1); expect(jobs).toHaveLength(20);
    expect(b.current).toBeFunction(); expect(b.current!()).not.toBeNull();
    await retire(); clipCaches.decoded.clear(); await tick();
    expect(images.map((image) => image.closed)).toEqual(Array(20).fill(1));
  });

  test('only the last frame reader resets a pending on-demand decode; late frames are closed and the settled source resumes', async () => {
    await setup(); let time = 1; env.performance = { now: () => time };
    const pending: ReturnType<typeof deferred<{ image: VideoFrame }>>[] = []; const first = videoFrame(); let resets = 0; let closes = 0; let constructs = 0;
    class Decoder {
      static async isTypeSupported() { return true; }
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 10 } };
      constructor() { constructs += 1; }
      decode({ frameIndex }: { frameIndex: number }) {
        if (!frameIndex) return Promise.resolve({ image: first });
        const job = deferred<{ image: VideoFrame }>(); pending.push(job); return job.promise;
      }
      reset() { resets += 1; }
      close() { closes += 1; }
    }
    env.ImageDecoder = Decoder; const shared = rig(false, false);
    const a = frameRef(); const b = frameRef();
    await mount(<>{view(shared, { frames: a, decodeFrames: true }, 'a')}{view(shared, { frames: b, decodeFrames: true }, 'b')}</>);
    await answer(requests[0]!); expect(b.current).toBeFunction();
    const retiredRead = b.current!;
    time = 51; b.current!(); expect(pending).toHaveLength(1);
    await batch(() => mounted!.rerender(<>{view(shared, { frames: b, decodeFrames: true }, 'b')}</>));
    expect(resets).toBe(0); expect(first.closed).toBe(0);
    await retire(); expect(resets).toBe(1); expect(first.closed).toBe(0);
    expect(retiredRead()).toBeNull(); expect(pending).toHaveLength(1);
    expect(clipCaches.decoded.keys()).toHaveLength(1);
    await batch(() => mounted!.rerender(view(shared, { frames: b, decodeFrames: true }, 'b')));
    time = 101; b.current!(); expect(pending).toHaveLength(2);
    const late = videoFrame(); await batch(() => pending[0]!.resolve({ image: late }));
    expect(late.closed).toBe(1); expect(first.closed).toBe(0);
    b.current!(); expect(pending).toHaveLength(2);
    const current = videoFrame(); await batch(() => pending[1]!.resolve({ image: current }));
    expect(b.current!()?.image).toBe(current);
    expect(first.closed).toBe(1); expect(requests).toHaveLength(1); expect(constructs).toBe(1);
    await retire(); clipCaches.decoded.clear(); await tick();
    expect(closes).toBe(1); expect(current.closed).toBe(1);
  });

  test('cancelled decode retries from settled bytes while its old late batch cannot poison the replacement', async () => {
    await setup(); const shared = rig(false, false); const old = frameRef();
    await mount(view(shared, { frames: old, decodeFrames: true })); await answer(requests[0]!);
    await retire(); const next = frameRef();
    await batch(() => mounted!.rerender(view(shared, { frames: next, decodeFrames: true })));
    expect(requests).toHaveLength(1); expect(jobs).toHaveLength(16);
    const retiredFrames = jobs.slice(0, 8).map(() => bitmap());
    await batch(() => jobs.slice(0, 8).forEach((job, i) => job.result.resolve(retiredFrames[i]!)));
    expect(retiredFrames.map((frame) => frame.closed)).toEqual(Array(8).fill(1));
    expect(jobs).toHaveLength(16); expect(old.current).toBeNull();
    const currentFrames = await finishBitmaps(8);
    expect(jobs).toHaveLength(28);
    expect(next.current).toBeFunction(); expect(next.current!()).not.toBeNull();
    expect(currentFrames.filter((image) => image.closed === 0)).toHaveLength(10);
    expect(clipCaches.decoded.keys()).toHaveLength(1);
  });

  test('retiring idle prefetch preserves a visible peer requesting the same APNG decode', async () => {
    await setup(); const shared = rig(true); const warm = frameRef();
    await mount(view(shared, { frames: warm, decodeFrames: true }, 'warm'));
    await runIdle(); await answer(requests.find((request) => request.url.endsWith('/notification.webp'))!);
    const pending = requests.find((request) => request.url.endsWith('/notification.apng'))!;
    const peer = frameRef(); const at = performance.now();
    const peerNode = () => view(shared, { frames: peer, decodeFrames: true, reading: { state: 'idle', avatar: { clip: 'notification', at } } }, 'peer');
    await batch(() => mounted!.rerender(<>{view(shared, { frames: warm, decodeFrames: true }, 'warm')}{peerNode()}</>));
    await batch(() => mounted!.rerender(<>{peerNode()}</>));
    expect(pending.signal?.aborted).toBe(false);
    await answer(pending); await finishBitmaps();
    expect(peer.current).toBeFunction(); expect(peer.current!()).not.toBeNull();
    expect(requests.filter((request) => request.url.endsWith('/notification.apng'))).toHaveLength(1);
    expect(requests.some((request) => request.url.includes('/thinking.'))).toBe(false);
    expect(warm.current).toBeNull();
  });

  test('a still successfully drawn closes its bitmap, and a live missing picture still falls back', async () => {
    await setup(); await mount(view(rig(), { reducedMotion: true }));
    await answer(requests[0]!, null);
    expect(requests).toHaveLength(2); expect(requests[1]!.url).toEndWith('/idle.apng');
    await answer(requests[1]!); const [frame] = await resolveJobs();
    expect(draws).toEqual([frame]); expect(frame!.closed).toBe(1);
    expect(urls.size).toBe(0);
  });

  test('cancelled byte generations retry immediately and ignore the old failure', async () => {
    await setup(); const shared = rig(); await mount(view(shared)); const first = requests[0]!;
    await retire(); await batch(() => mounted!.rerender(view(shared)));
    expect(requests).toHaveLength(2); const second = requests[1]!;
    expect(first.signal?.aborted).toBe(true); expect(second.signal?.aborted).toBe(false);
    await answer(second); await answer(first, null);
    expect(requests).toHaveLength(2);
    expect(mounted!.host.querySelector('img')).not.toBeNull();
    expect(clipCaches.blobs.has(second.url)).toBe(true);
  });
});

function decoderEnv(overrides: ClipDecodeEnv = {}): ClipDecodeEnv {
  return {
    ImageDecoder: null, snapshot: null, decodeResized: null, createImageBitmap: null,
    makeCanvas: composeCanvas,
    ...overrides,
  };
}
function webDecoder() {
  const support = deferred<boolean>(); const ready = deferred<void>(); const first = deferred<{ image: VideoFrame }>();
  const calls: string[] = [];
  class Decoder {
    static isTypeSupported(type: string) { calls.push(type); return support.promise; }
    tracks = { ready: ready.promise, selectedTrack: { frameCount: 10 } };
    constructor() { calls.push('construct'); }
    decode({ frameIndex }: { frameIndex: number }) { calls.push(`decode:${frameIndex}`); return first.promise; }
    close() { calls.push('close'); }
  }
  return { ImageDecoder: Decoder satisfies ImageDecoderClass, support, ready, first, calls };
}

describe('actual decoder cancellation checkpoints and resource ownership', () => {
  test('an already cancelled decode probes no decoder and parses no bytes', async () => {
    const request = new AbortController(); request.abort(); const web = webDecoder();
    const result = decodeClipFrames(bytes, decoderEnv({ signal: request.signal, ImageDecoder: web.ImageDecoder }));
    expect(web.calls).toEqual([]);
    web.support.resolve(false);
    expect(await result).toBeNull();
  });

  test('retirement during a type probe prevents construction and decoder fallback', async () => {
    const request = new AbortController(); const web = webDecoder();
    const result = decodeClipFrames(bytes, decoderEnv({ signal: request.signal, ImageDecoder: web.ImageDecoder }));
    await tick(); request.abort(); web.support.resolve(false);
    expect(await result).toBeNull();
    expect(web.calls).toEqual(['image/apng']);
  });

  test('retirement during tracks.ready closes ImageDecoder and never asks for the first frame', async () => {
    const request = new AbortController(); const web = webDecoder(); web.support.resolve(true);
    const result = decodeClipFrames(bytes, decoderEnv({ signal: request.signal, ImageDecoder: web.ImageDecoder }));
    await tick(); expect(web.calls).toEqual(['image/apng', 'construct']);
    request.abort(); expect(web.calls.at(-1)).toBe('close');
    web.ready.resolve();
    expect(await result).toBeNull();
    expect(web.calls.filter((call) => call.startsWith('decode:'))).toEqual([]);
  });

  test('retirement closes ImageDecoder immediately and closes a non-abortable first frame that arrives later', async () => {
    const request = new AbortController(); const web = webDecoder(); web.support.resolve(true); web.ready.resolve();
    let bitmapCalls = 0;
    const result = decodeClipFrames(bytes, decoderEnv({ signal: request.signal, ImageDecoder: web.ImageDecoder, createImageBitmap: async () => { bitmapCalls += 1; return bitmap(); } }));
    await tick(); expect(web.calls.at(-1)).toBe('decode:0');
    request.abort(); expect(web.calls.filter((call) => call === 'close')).toHaveLength(1);
    const frame = videoFrame(); web.first.resolve({ image: frame });
    expect(await result).toBeNull();
    expect(frame.closed).toBe(1);
    expect(bitmapCalls).toBe(0);
  });

  test('source eviction closes an already requested on-demand VideoFrame when it arrives late', async () => {
    const later = deferred<{ image: VideoFrame }>(); const first = videoFrame(); let closed = 0;
    class Decoder {
      static async isTypeSupported() { return true; }
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 10 } };
      decode({ frameIndex }: { frameIndex: number }) { return frameIndex ? later.promise : Promise.resolve({ image: first }); }
      close() { closed += 1; }
    }
    const source = await decodeClipFrames(bytes, decoderEnv({ ImageDecoder: Decoder }));
    expect(source?.kind).toBe('image-decoder');
    source!.frameAt(50, true); source!.close(); source!.close();
    const late = videoFrame(); later.resolve({ image: late }); await tick();
    expect(first.closed).toBe(1); expect(late.closed).toBe(1); expect(closed).toBe(1);
    expect(source!.frameAt(50, true)).toBeNull();
  });

  test('an adapter without reset fences old rejections without clearing a resumed on-demand request', async () => {
    const pending: ReturnType<typeof deferred<{ image: VideoFrame }>>[] = []; const first = videoFrame();
    class Decoder {
      static async isTypeSupported() { return true; }
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 10 } };
      decode({ frameIndex }: { frameIndex: number }) {
        if (!frameIndex) return Promise.resolve({ image: first });
        const job = deferred<{ image: VideoFrame }>(); pending.push(job); return job.promise;
      }
      close() {}
    }
    const source = await decodeClipFrames(bytes, decoderEnv({ ImageDecoder: Decoder }));
    source!.frameAt(50, true); source!.pause!(); source!.frameAt(90, true);
    expect(pending).toHaveLength(2);
    pending[0]!.reject(new Error('late reset rejection')); await tick();
    source!.frameAt(90, true); expect(pending).toHaveLength(2);
    const current = videoFrame(); pending[1]!.resolve({ image: current }); await tick();
    expect(source!.frameAt(90, true)).toBe(current);
    expect(first.closed).toBe(1); source!.close(); expect(current.closed).toBe(1);
  });

  test('ImageDecoder failure closes its decoder before normal fallback', async () => {
    const web = webDecoder(); web.support.resolve(true); web.ready.resolve();
    const result = decodeClipFrames(bytes, decoderEnv({ ImageDecoder: web.ImageDecoder }));
    await tick(); web.first.reject(new Error('synthetic decoder failure'));
    expect(await result).toBeNull();
    expect(web.calls.filter((call) => call === 'close')).toHaveLength(1);
  });

  test('atlas retirement closes known and late bitmaps, without composing or switching decoder', async () => {
    const request = new AbortController(); const pending: ReturnType<typeof deferred<Bitmap>>[] = []; let composed = 0;
    const env = decoderEnv({ signal: request.signal, createImageBitmap: () => {
      const job = deferred<Bitmap>(); pending.push(job); return job.promise;
    } });
    env.makeCanvas = (width, height) => composeCanvas(width, height, () => { composed += 1; });
    const result = decodeClipFrames(bytes, env); await tick();
    expect(pending).toHaveLength(8);
    const known = bitmap(); pending[0]!.resolve(known); await tick();
    request.abort(); expect(known.closed).toBe(1);
    const late = pending.slice(1).map(() => bitmap());
    pending.slice(1).forEach((job, i) => job.resolve(late[i]!));
    expect(await result).toBeNull();
    expect(late.map((frame) => frame.closed)).toEqual(Array(7).fill(1));
    expect(pending).toHaveLength(8);
    expect(composed).toBe(0);
  });

  test('an atlas batch failure disposes successful and late results exactly once', async () => {
    const pending: ReturnType<typeof deferred<Bitmap>>[] = [];
    const result = decodeClipFrames(bytes, decoderEnv({ createImageBitmap: () => {
      const job = deferred<Bitmap>(); pending.push(job); return job.promise;
    } })).catch((error: unknown) => error);
    await tick(); const known = bitmap(); pending[0]!.resolve(known); await tick();
    pending[1]!.reject(new Error('synthetic bitmap failure'));
    expect(await result).toBeInstanceOf(Error);
    expect(known.closed).toBe(1);
    const late = pending.slice(2).map(() => bitmap());
    pending.slice(2).forEach((job, i) => job.resolve(late[i]!)); await tick();
    expect(late.map((frame) => frame.closed)).toEqual(Array(6).fill(1));
    expect(known.closed).toBe(1);
  });
  test('direct resized snapshots stop after their pending batch and close every late bitmap', async () => {
    const request = new AbortController(); const pending: ReturnType<typeof deferred<Bitmap>>[] = []; let snapshots = 0;
    const result = decodeClipFrames(bytes, decoderEnv({ signal: request.signal, composeAtScale: false,
      createImageBitmap: async () => { throw new Error('direct frames must not decode full-size'); },
      decodeResized: () => { const job = deferred<Bitmap>(); pending.push(job); return job.promise; },
      snapshot: async () => { snapshots += 1; return bitmap(); },
    }));
    await tick(); expect(pending).toHaveLength(8);
    request.abort(); const late = pending.map(() => bitmap()); pending.forEach((job, i) => job.resolve(late[i]!));
    expect(await result).toBeNull();
    expect(late.map((frame) => frame.closed)).toEqual(Array(8).fill(1));
    expect(pending).toHaveLength(8); expect(snapshots).toBe(0);
  });

  test('a failed snapshot frame batch cleans successful and late frames before fallback failure', async () => {
    const pending: ReturnType<typeof deferred<Bitmap>>[] = []; let attempts = 0;
    const result = decodeClipFrames(bytes, decoderEnv({
      createImageBitmap: () => {
        attempts += 1;
        if (attempts > 8) return Promise.reject(new Error('synthetic atlas failure'));
        const job = deferred<Bitmap>(); pending.push(job); return job.promise;
      }, snapshot: async () => bitmap(),
    })).catch((error: unknown) => error);
    await tick(); const known = bitmap(); pending[0]!.resolve(known); await tick();
    pending[1]!.reject(new Error('synthetic frame failure'));
    expect(await result).toBeInstanceOf(Error); expect(known.closed).toBe(1);
    const late = pending.slice(2).map(() => bitmap()); pending.slice(2).forEach((job, i) => job.resolve(late[i]!)); await tick();
    expect(late.map((frame) => frame.closed)).toEqual(Array(6).fill(1));
    expect(known.closed).toBe(1); expect(attempts).toBe(16);
  });

  test('a failed snapshot batch cleans partial snapshots and late arrivals while atlas fallback remains usable', async () => {
    const frames: Bitmap[] = []; const pending: ReturnType<typeof deferred<Bitmap>>[] = [];
    const result = decodeClipFrames(bytes, decoderEnv({
      createImageBitmap: async () => { const frame = bitmap(); frames.push(frame); return frame; },
      snapshot: () => { const job = deferred<Bitmap>(); pending.push(job); return job.promise; },
    }));
    await tick(); expect(pending).toHaveLength(8);
    const known = bitmap(); pending[0]!.resolve(known); await tick(); pending[1]!.reject(new Error('synthetic snapshot failure'));
    const source = await result; expect(source?.kind).toBe('atlas');
    expect(known.closed).toBe(1);
    expect(frames.slice(0, 8).map((frame) => frame.closed)).toEqual(Array(8).fill(1));
    const late = pending.slice(2).map(() => bitmap()); pending.slice(2).forEach((job, i) => job.resolve(late[i]!)); await tick();
    expect(late.map((frame) => frame.closed)).toEqual(Array(6).fill(1));
    expect(source!.frameAt(0, true)).not.toBeNull(); source!.close(); source!.close();
    expect(frames.map((frame) => frame.closed)).toEqual(Array(18).fill(1));
  });
});

describe('actual shared LruLoads requester accounting', () => {
  test('last scoped requester aborts, leaves no poisoned entry and disposes a late result', async () => {
    const pending = deferred<string>(); const signals: AbortSignal[] = []; const disposed: string[] = [];
    const cache = new LruLoads<string>(2, async (_key, signal) => { signals.push(signal); return pending.promise; }, (value) => disposed.push(value));
    const requester = new AbortController();
    const first = cache.get('same', requester.signal);
    requester.abort();
    expect(signals[0]?.aborted).toBe(true);
    expect(cache.has('same')).toBe(false);
    expect(await first).toBeNull();
    pending.resolve('late'); await tick();
    expect(disposed).toEqual(['late']);
  });

  test('retiring one requester keeps its active peer and one underlying load alive', async () => {
    const pending = deferred<string>(); let signal!: AbortSignal; let loads = 0;
    const cache = new LruLoads<string>(2, async (_key, nextSignal) => { signal = nextSignal; loads += 1; return pending.promise; });
    const a = new AbortController(); const b = new AbortController();
    const first = cache.get('shared', a.signal); const second = cache.get('shared', b.signal);
    a.abort();
    expect(signal.aborted).toBe(false);
    pending.resolve('ready');
    expect(await first).toBeNull();
    expect(await second).toBe('ready');
    b.abort();
    expect(signal.aborted).toBe(false);
    expect(await cache.get('shared')).toBe('ready');
    expect(loads).toBe(1);
  });

  test('an already aborted requester neither starts nor touches a cached load', async () => {
    let loads = 0; const cache = new LruLoads<string>(2, async () => { loads += 1; return 'value'; });
    const request = new AbortController(); request.abort();
    expect(await cache.get('absent', request.signal)).toBeNull(); expect(loads).toBe(0);
    await cache.get('a'); await cache.get('b');
    expect(await cache.get('a', request.signal)).toBeNull(); expect(cache.keys()).toEqual(['a', 'b']);
  });

  test('unsignalled callers retain promise identity and keep a pending load alive after scoped callers retire', async () => {
    const pending = deferred<string>(); let signal!: AbortSignal;
    const cache = new LruLoads<string>(2, async (_key, nextSignal) => { signal = nextSignal; return pending.promise; });
    const request = new AbortController(); const scoped = cache.get('same', request.signal);
    const unscoped = cache.get('same'); expect(cache.get('same')).toBe(unscoped);
    request.abort(); expect(signal.aborted).toBe(false); expect(await scoped).toBeNull();
    pending.resolve('ready'); expect(await unscoped).toBe('ready'); expect(cache.has('same')).toBe(true);
  });

  test('a cancelled generation cannot poison a retry or its weight, and each late result is disposed once', async () => {
    const pending: ReturnType<typeof deferred<{ id: string; size: number }>>[] = []; const disposed: string[] = [];
    const cache = new LruLoads<{ id: string; size: number }>(2, async () => {
      const job = deferred<{ id: string; size: number }>(); pending.push(job); return job.promise;
    }, (value) => disposed.push(value.id), () => false, (value) => value.size, 10);
    const request = new AbortController(); const first = cache.get('same', request.signal); request.abort();
    const retry = cache.get('same'); pending[1]!.resolve({ id: 'new', size: 2 });
    expect((await retry)?.id).toBe('new');
    pending[0]!.resolve({ id: 'old', size: 100 }); expect(await first).toBeNull(); await tick();
    expect(cache.weight()).toBe(2); expect(disposed).toEqual(['old']);
    expect((await cache.get('same'))?.id).toBe('new');
    cache.clear(); await tick(); expect(disposed).toEqual(['old', 'new']);
  });

  test('cache pressure temporarily pins scoped pending work; retiring another key never aborts it', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<string>>>(); const signals = new Map<string, AbortSignal>(); const disposed: string[] = [];
    const cache = new LruLoads<string>(1, (key, signal) => {
      const job = deferred<string>(); pending.set(key, job); signals.set(key, signal); return job.promise;
    }, (value) => disposed.push(value));
    const a = new AbortController(); const b = new AbortController();
    const first = cache.get('a', a.signal); const second = cache.get('b', b.signal);
    expect(cache.keys()).toEqual(['a', 'b']);
    b.abort(); expect(signals.get('a')!.aborted).toBe(false); expect(signals.get('b')!.aborted).toBe(true);
    pending.get('a')!.resolve('a'); expect(await first).toBe('a');
    pending.get('b')!.resolve('b'); expect(await second).toBeNull(); await tick();
    expect(cache.keys()).toEqual(['a']); expect(disposed).toEqual(['b']);
  });

  test('settled scoped values keep count/weight/pinning semantics and dispose only when evicted', async () => {
    const pinned = new Set(['drawn']); const disposed: string[] = []; const sizes: Record<string, number> = { drawn: 4, a: 3, b: 3, large: 20 };
    const cache = new LruLoads<{ key: string; size: number }>(2, async (key) => ({ key, size: sizes[key]! }),
      (value) => disposed.push(value.key), (key) => pinned.has(key), (value) => value.size, 4);
    const requests = ['drawn', 'a', 'b', 'large'].map(() => new AbortController());
    for (const [i, key] of ['drawn', 'a', 'b', 'large'].entries()) {
      await cache.get(key, requests[i]!.signal); requests[i]!.abort();
    }
    await tick(); expect(cache.keys()).toEqual(['drawn', 'large']); expect(cache.weight()).toBe(20);
    expect(disposed).toEqual(['a', 'b']);
    pinned.clear(); cache.settle(); await tick();
    expect(cache.keys()).toEqual(['large']); expect(disposed).toEqual(['a', 'b', 'drawn']);
  });

  test('failed loads never poison scoped retries', async () => {
    let attempt = 0;
    const cache = new LruLoads<string>(2, () => {
      attempt += 1;
      if (attempt === 1) throw new Error('synchronous failure');
      if (attempt === 2) return Promise.reject(new Error('asynchronous failure'));
      if (attempt === 3) return Promise.resolve(null);
      return Promise.resolve('ready');
    });
    const request = new AbortController();
    for (let n = 0; n < 3; n += 1) { expect(await cache.get('same', request.signal)).toBeNull(); expect(cache.has('same')).toBe(false); }
    expect(await cache.get('same', request.signal)).toBe('ready'); expect(attempt).toBe(4);
  });
});
