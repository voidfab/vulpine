import { describe, expect, test } from 'bun:test';
import { testDouble } from './dom/harness';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialRigClock, type RigClock } from '@voidfab/vulpine-voice-client/presentation';

import { needsUpload, passInput, uploadKey } from '../src/effects/AsciiPass';
import { formatFrameStats } from '../src/effects/frameStats';
import type { PortraitReading } from '../src/frame/types';
import { pngChunk, PNG_SIGNATURE } from '../src/portrait/apng';
import { clipFrameReader, nextRigDeadline, prefetchUrls, ROAM_SPAN_PERCENT, travelStyle } from '../src/portrait/ClipPortrait';
import { CLIP_FRAME_SCALE, decodeClipFrames, LruLoads, snapshotSize, type ClipDecodeEnv, type ClipFrameSource, type ComposeCanvas } from '../src/portrait/clipFrames';
import { VULPI_MANIFEST } from '../src/portrait/clipRigLoad';
import { clipRigOptions } from '../src/portrait/manifest';
import { PortraitScreen } from '../src/portrait/PortraitScreen';
import { effectSetting } from '../src/portrait/portraitSetting';
import { rigReport, type VigilRig } from '../src/portrait/rig';


describe('effect: ascii, a Vigil setting', () => {
  test('the URL wins over the build; an unknown value reads as none; none by default', () => {
    expect(effectSetting({ env: {}, search: '' })).toBe('none');
    expect(effectSetting({ env: { VITE_VULPINE_VIGIL_EFFECT: 'ascii' }, search: '' })).toBe('ascii');
    expect(effectSetting({ env: { VITE_VULPINE_VIGIL_EFFECT: ' ASCII ' }, search: '' })).toBe('ascii');
    expect(effectSetting({ env: { VITE_VULPINE_VIGIL_EFFECT: 'ascii' }, search: '?effect=none' })).toBe('none');
    expect(effectSetting({ env: {}, search: '?effect=ascii' })).toBe('ascii');
    expect(effectSetting({ env: { VITE_VULPINE_VIGIL_EFFECT: 'sparkles' }, search: '?effect=glitter' })).toBe('none');
  });
});

describe('the pass uploads only what changed', () => {
  const img = (src: string) => testDouble<HTMLImageElement>({ tagName: 'IMG', currentSrc: src, src, complete: true, naturalWidth: 4, naturalHeight: 4 });
  const video = (t: number) => testDouble<HTMLVideoElement>({ tagName: 'VIDEO', currentTime: t });

  test('an image keys on its src; a video on its time; a canvas never repeats a key of its own', () => {
    const a = img('a.png');
    expect(uploadKey(a)).toBe('a.png');
    expect(uploadKey(video(1.5))).toBe(1.5);
    const canvas = testDouble<HTMLCanvasElement>({ width: 4, height: 4 });
    expect(uploadKey(canvas)).not.toBe(uploadKey(canvas));
  });

  test('the same image twice is one upload; a new src, a new object or a new key uploads again', () => {
    const a = img('a.png');
    const first = passInput(a)!;
    expect(needsUpload(null, first)).toBe(true);
    expect(needsUpload(first, passInput(a)!)).toBe(false);
    Reflect.set(a, 'currentSrc', 'b.png');
    expect(needsUpload(first, passInput(a)!)).toBe(true);
    expect(needsUpload(first, passInput(img('a.png'))!)).toBe(true);
  });

  test('a keyed source (a clip frame over a canvas redrawn in place) uploads when its frame index moves', () => {
    const canvas = testDouble<HTMLCanvasElement>({ width: 4, height: 4 });
    const at0 = passInput({ image: canvas, key: 0 })!;
    expect(needsUpload(at0, passInput({ image: canvas, key: 0 })!)).toBe(false);
    expect(needsUpload(at0, passInput({ image: canvas, key: 1 })!)).toBe(true);
    expect(passInput(null)).toBeNull();
  });

  test('the meter line names the uploads when the pass reports them', () => {
    expect(formatFrameStats({ p50: 0.5, p95: 1, fps: 60, frames: 60, uploads: 0 })).toBe('p50 0.50 ms · p95 1.00 ms · 60 fps · 0 uploads');
    expect(formatFrameStats({ p50: 0.5, p95: 1, fps: 60, frames: 60 })).toBe('p50 0.50 ms · p95 1.00 ms · 60 fps');
  });
});

function u32(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
function fctl(seq: number, w: number, h: number, x = 0, y = 0): Uint8Array {
  return pngChunk('fcTL', Uint8Array.from([...u32(seq), ...u32(w), ...u32(h), ...u32(x), ...u32(y), 0, 1, 0, 25, 0, 0]));
}
function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function threeFrames(plays = 0): Uint8Array {
  return cat([
    PNG_SIGNATURE, pngChunk('IHDR', Uint8Array.from([...u32(4), ...u32(4), 8, 6, 0, 0, 0])), pngChunk('acTL', Uint8Array.from([...u32(3), ...u32(plays)])),
    fctl(0, 4, 4), pngChunk('IDAT', Uint8Array.of(10)),
    fctl(1, 2, 2, 1, 1), pngChunk('fdAT', Uint8Array.from([...u32(2), 20])),
    fctl(3, 4, 4), pngChunk('fdAT', Uint8Array.from([...u32(4), 30])),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

describe('the snapshots decoder: frames composed once, kept at half size', () => {
  function snapshotEnv(): ClipDecodeEnv & { log: string[]; open: Set<string> } {
    const log: string[] = [];
    const open = new Set<string>();
    let n = 0;
    const bitmap = (id: string) => {
      open.add(id);
      return testDouble<CanvasImageSource & TexImageSource>({ id, close: () => { open.delete(id); log.push(`close ${id}`); } });
    };
    const context = { clearRect: () => undefined, drawImage: (image: CanvasImageSource) => { log.push(`draw ${String(Reflect.get(image, 'id'))}`); }, getImageData: () => testDouble<ImageData>({}), putImageData: () => undefined };
    const canvas: ComposeCanvas = { width: 4, height: 4, context, source: testDouble<TexImageSource>({ tag: 'canvas' }) };
    return {
      log, open,
      ImageDecoder: null,
      createImageBitmap: async () => bitmap(`f${(n += 1)}`),
      makeCanvas: () => canvas,
      snapshot: async (_source, width, height) => bitmap(`s${log.filter((l) => l.startsWith('draw')).length}@${width}x${height}`),
      now: () => 0,
    };
  }

  test('each frame composed in order, snapshotted at half the canvas, and its frame bitmap closed', async () => {
    const env = snapshotEnv();
    const source = await decodeClipFrames(threeFrames(), env);
    expect(source?.kind).toBe('snapshots');
    expect([source!.width, source!.height, source!.frameCount, source!.plays]).toEqual([2, 2, 3, 0]);
    expect(source!.heldBytes).toBe(3 * 2 * 2 * 4);
    expect([...env.open].sort()).toEqual(['s1@2x2', 's2@2x2', 's3@2x2']);
    expect(source!.shown).toBe(-1);
    expect(Reflect.get(source!.frameAt(50, true)!, 'id')).toBe('s2@2x2');
    expect(source!.shown).toBe(1);
    source!.close();
    expect(env.open.size).toBe(0);
    expect(source!.frameAt(0, true)).toBeNull();
  });

  test('a page that cannot resize a bitmap keeps the full-size atlas', async () => {
    const env = { ...snapshotEnv(), snapshot: null };
    const source = await decodeClipFrames(threeFrames(), env);
    expect(source?.kind).toBe('atlas');
    expect(source!.heldBytes).toBe((16 + 4 + 16) * 4 + 16 * 4);
  });

  test('the snapshot size is the scale of the canvas, at least a pixel; a bad scale reads as the default', () => {
    expect(CLIP_FRAME_SCALE).toBe(0.5);
    expect(snapshotSize(320, 320, 0.5)).toEqual({ width: 160, height: 160 });
    expect(snapshotSize(320, 320, 2)).toEqual({ width: 320, height: 320 });
    expect(snapshotSize(1, 1, 0.1)).toEqual({ width: 1, height: 1 });
    expect(snapshotSize(320, 320, Number.NaN)).toEqual({ width: 160, height: 160 });
  });
});

describe('the clip frame reader', () => {
  function fakeSource(plays: number): ClipFrameSource & { asked: Array<[number, boolean]> } {
    let shown = -1;
    const asked: Array<[number, boolean]> = [];
    return {
      asked, kind: 'snapshots', width: 2, height: 2, frameCount: 3, durationMs: 120, decodeMs: 0, plays, heldBytes: 0,
      get shown() { return shown; },
      frameAt: (ms, loop) => { asked.push([ms, loop]); shown = 2; return testDouble<TexImageSource>({ id: 'frame' }); },
      close: () => undefined,
    };
  }
  test('reads the frame for now with its index as the upload key', () => {
    const source = fakeSource(1);
    const read = clipFrameReader(source, 1_000, false, () => 1_250);
    expect(read()).toEqual({ image: testDouble<TexImageSource>({ id: 'frame' }), key: 2 });
    expect(source.asked).toEqual([[250, false]]);
  });
  test('an APNG that loops forever loops under the pass as its <img> does, even for a one-shot (v4\'s cue loops in its 3 s)', () => {
    const source = fakeSource(0);
    clipFrameReader(source, 0, false, () => 2_000)();
    expect(source.asked).toEqual([[2_000, true]]);
  });
});

describe('LruLoads with a byte budget', () => {
  test('loose values stay under the budget; the newest is never dropped for weight; pinned ones never count', async () => {
    const evicted: string[] = [];
    const pinned = new Set<string>();
    const sizes: Record<string, number> = { thinking: 20, idle: 3, sleeping: 9, attention: 1 };
    const cache = new LruLoads<{ key: string; size: number }>(
      6, async (key) => ({ key, size: sizes[key]! }), (v) => evicted.push(v.key), (k) => pinned.has(k), (v) => v.size, 24,
    );
    await cache.get('thinking');
    await cache.get('idle');
    await Promise.resolve();
    expect(cache.weight()).toBe(23);
    await cache.get('sleeping');
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.keys()).toEqual(['idle', 'sleeping']);
    expect(evicted).toEqual(['thinking']);
    pinned.add('idle');
    await cache.get('thinking');
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.keys()).toEqual(['idle', 'thinking']);
    expect(cache.has('sleeping')).toBe(false);
  });
});

describe('the v4 rig on the clip portrait', () => {
  const rig: VigilRig = { kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: '/clips' };
  const set = VULPI_MANIFEST.clips!;
  const reading: PortraitReading = { set: { base: 'b.png', mouth1: 'm1.png', mouth2: 'm2.png' }, name: 'Vulpi', level: 0, active: false, state: 'idle', rig };

  test('the Admin\'s rig report names the manifest id vulpi v4', () => {
    expect(rigReport(rig, 'roam').manifestId).toBe('vulpi v4');
  });

  test('prefetch: attention after work; notification and thinking (the slowest decode) while idle or roaming; nothing asleep', () => {
    expect(prefetchUrls(set, '/clips', 'working')).toEqual(['/clips/assets/attention.apng']);
    expect(prefetchUrls(set, '/clips', 'thinking')).toEqual(['/clips/assets/attention.apng']);
    expect(prefetchUrls(set, '/clips', 'idle')).toEqual(['/clips/assets/notification.apng', '/clips/assets/thinking.apng']);
    expect(prefetchUrls(set, '/clips', 'roam')).toEqual(['/clips/assets/notification.apng', '/clips/assets/thinking.apng']);
    expect(prefetchUrls(set, '/clips', 'sleeping')).toEqual([]);
    expect(prefetchUrls(undefined, '/clips', 'working')).toEqual([]);
  });

  test('the next self-change includes the roam: due, then its end', () => {
    const roam = clipRigOptions(set).roam;
    const resting: RigClock = { ...initialRigClock, lastChangeAt: 1_000 };
    expect(nextRigDeadline(resting, 300_000, roam)).toBe(46_000);
    expect(nextRigDeadline(resting, 300_000)).toBe(301_000);
    const going: RigClock = { ...resting, state: 'roam', travel: { from: 0, to: 1, startedAt: 46_000, until: 47_916 } };
    expect(nextRigDeadline(going, 300_000, roam)).toBe(47_916);
  });

  test('the travel style: a linear transition toward the end, mirrored only while going left', () => {
    const right: RigClock = { ...initialRigClock, state: 'roam', travel: { from: 0, to: 1, startedAt: 0, until: 2_000 } };
    expect(travelStyle(right, 500)).toEqual({ stage: { translate: `${ROAM_SPAN_PERCENT}% 0`, transition: 'translate 2000ms linear' }, mirror: false });
    const left: RigClock = { ...right, travel: { from: 1, to: -1, startedAt: 0, until: 4_000 } };
    expect(travelStyle(left, 500).mirror).toBe(true);
    expect(travelStyle({ ...initialRigClock, x: -1 }, 0)).toEqual({ stage: { translate: `-${ROAM_SPAN_PERCENT}% 0` }, mirror: false });
    expect(travelStyle(initialRigClock, 0)).toEqual({ stage: undefined, mirror: false });
  });

  test('under the ascii setting the pass sits inside the rig\'s stage, so the roam carries it', () => {
    const html = renderToStaticMarkup(<PortraitScreen reading={{ ...reading, effect: { kind: 'ascii' } }} role="support" tick={0} reducedMotion={false} />);
    expect(html).toMatch(/<span class="rigStage"><span class="rigClipBox"[^>]*data-rig-state="idle"[^>]*>.*<\/span><canvas class="asciiPass portraitEffect"/);
    const faces = renderToStaticMarkup(<PortraitScreen reading={{ ...reading, rig: undefined, effect: { kind: 'ascii' } }} role="support" tick={0} reducedMotion={false} />);
    expect(faces).not.toContain('rigStage');
    expect(faces).toContain('class="asciiPass portraitEffect"');
  });
});
