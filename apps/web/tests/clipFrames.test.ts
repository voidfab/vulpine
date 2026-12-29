import { describe, expect, test } from 'bun:test';
import { testDouble } from './dom/harness';

import { ApngError, crc32, frameIndexAt, parseApng, pngChunk, PNG_SIGNATURE, type Apng } from '../src/portrait/apng';
import { ApngCompositor, decodeClipFrames, LruLoads, standsAlone, type ClipDecodeEnv, type Compose2D, type ImageDecoderClass } from '../src/portrait/clipFrames';


function u32(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
function u16(n: number): number[] {
  return [(n >>> 8) & 255, n & 255];
}
function ihdr(w: number, h: number): Uint8Array {
  return pngChunk('IHDR', Uint8Array.from([...u32(w), ...u32(h), 8, 6, 0, 0, 0]));
}
function fctl(seq: number, f: { w: number; h: number; x?: number; y?: number; num?: number; den?: number; dispose?: number; blend?: number }): Uint8Array {
  return pngChunk('fcTL', Uint8Array.from([
    ...u32(seq), ...u32(f.w), ...u32(f.h), ...u32(f.x ?? 0), ...u32(f.y ?? 0), ...u16(f.num ?? 1), ...u16(f.den ?? 25), f.dispose ?? 0, f.blend ?? 0,
  ]));
}
function cat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const iend = pngChunk('IEND', new Uint8Array(0));
const trns = pngChunk('tRNS', Uint8Array.of(1, 2));

function threeFrames(plays = 0): Uint8Array {
  return cat([
    PNG_SIGNATURE, ihdr(4, 4), pngChunk('acTL', Uint8Array.from([...u32(3), ...u32(plays)])), trns,
    fctl(0, { w: 4, h: 4 }), pngChunk('IDAT', Uint8Array.of(10, 11)), pngChunk('IDAT', Uint8Array.of(12)),
    fctl(1, { w: 2, h: 2, x: 1, y: 1, num: 2, den: 25, dispose: 1, blend: 1 }), pngChunk('fdAT', Uint8Array.from([...u32(2), 20, 21])),
    fctl(3, { w: 4, h: 4, num: 0, den: 0, dispose: 2 }), pngChunk('fdAT', Uint8Array.from([...u32(4), 30])),
    iend,
  ]);
}

function chunks(png: Uint8Array): Array<{ type: string; data: number[] }> {
  expect([...png.subarray(0, 8)]).toEqual([...PNG_SIGNATURE]);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out: Array<{ type: string; data: number[] }> = [];
  for (let pos = 8; pos < png.length;) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(...png.subarray(pos + 4, pos + 8));
    expect(view.getUint32(pos + 8 + len)).toBe(crc32(png.subarray(pos + 4, pos + 8 + len)));
    out.push({ type, data: [...png.subarray(pos + 8, pos + 8 + len)] });
    pos += 12 + len;
  }
  return out;
}

describe('parseApng: an APNG split into standalone frame PNGs', () => {
  test('crc32 is the PNG CRC (the IEND chunk CRC is the well-known AE426082)', () => {
    expect(crc32(new TextEncoder().encode('IEND'))).toBe(0xae426082);
  });

  test('reads the canvas, plays, rectangles, delays and ops', () => {
    const apng = parseApng(threeFrames(1));
    expect([apng.width, apng.height, apng.plays, apng.frames.length]).toEqual([4, 4, 1, 3]);
    expect(apng.frames.map(({ png: _png, ...f }) => f)).toEqual([
      { x: 0, y: 0, width: 4, height: 4, delayMs: 40, dispose: 'none', blend: 'source' },
      { x: 1, y: 1, width: 2, height: 2, delayMs: 80, dispose: 'background', blend: 'over' },
      { x: 0, y: 0, width: 4, height: 4, delayMs: 0, dispose: 'previous', blend: 'source' },
    ]);
    expect(apng.durationMs).toBe(120);
  });

  test('each frame is a valid PNG: its own IHDR size, the shared tRNS, its data as IDAT (sequence numbers stripped)', () => {
    const [first, second, third] = parseApng(threeFrames()).frames.map((f) => chunks(f.png));
    expect(first!.map((c) => c.type)).toEqual(['IHDR', 'tRNS', 'IDAT', 'IDAT', 'IEND']);
    expect(first!.slice(2, 4).map((c) => c.data)).toEqual([[10, 11], [12]]);
    expect(second!.map((c) => c.type)).toEqual(['IHDR', 'tRNS', 'IDAT', 'IEND']);
    expect(second![0]!.data.slice(0, 8)).toEqual([...u32(2), ...u32(2)]);
    expect(second![0]!.data.slice(8)).toEqual([8, 6, 0, 0, 0]);
    expect(second![2]!.data).toEqual([20, 21]);
    expect(third![2]!.data).toEqual([30]);
  });

  test('a default image outside the animation (no fcTL before IDAT) is not a frame', () => {
    const bytes = cat([
      PNG_SIGNATURE, ihdr(2, 2), pngChunk('acTL', Uint8Array.from([...u32(1), ...u32(0)])),
      pngChunk('IDAT', Uint8Array.of(1)), fctl(0, { w: 2, h: 2 }), pngChunk('fdAT', Uint8Array.from([...u32(1), 9])), iend,
    ]);
    const apng = parseApng(bytes);
    expect(apng.frames.length).toBe(1);
    expect(chunks(apng.frames[0]!.png)[1]!.data).toEqual([9]);
  });

  test('a plain PNG is one frame', () => {
    const apng = parseApng(cat([PNG_SIGNATURE, ihdr(3, 2), pngChunk('IDAT', Uint8Array.of(5)), iend]));
    expect(apng.frames.length).toBe(1);
    expect(apng.frames[0]).toMatchObject({ x: 0, y: 0, width: 3, height: 2 });
  });

  test('refuses what it cannot trust', () => {
    expect(() => parseApng(Uint8Array.of(1, 2, 3))).toThrow(ApngError);
    const good = threeFrames();
    expect(() => parseApng(good.subarray(0, good.length - 20))).toThrow(/truncated/);
    const bad = good.slice();
    bad[40] ^= 0xff;
    expect(() => parseApng(bad)).toThrow(/CRC|truncated|bad/);
    const outside = cat([PNG_SIGNATURE, ihdr(4, 4), pngChunk('acTL', Uint8Array.from([...u32(1), ...u32(0)])),
      fctl(0, { w: 4, h: 4, x: 1 }), pngChunk('IDAT', Uint8Array.of(1)), iend]);
    expect(() => parseApng(outside)).toThrow(/leaves the canvas/);
    expect(() => parseApng(cat([PNG_SIGNATURE, ihdr(5000, 4), pngChunk('IDAT', Uint8Array.of(1)), iend]))).toThrow(/refused/);
  });
});

describe('frameIndexAt: the frame for a moment of the play', () => {
  const delays = [40, 80, 40];
  test('walks the delays; a loop wraps; a play-once clip holds its last frame', () => {
    expect([0, 39, 40, 119, 120, 159].map((t) => frameIndexAt(delays, t, true))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(frameIndexAt(delays, 160, true)).toBe(0);
    expect(frameIndexAt(delays, 160 * 7 + 50, true)).toBe(1);
    expect(frameIndexAt(delays, 160, false)).toBe(2);
    expect(frameIndexAt(delays, 99_999, false)).toBe(2);
  });
  test('a negative time is the start; one frame or no duration is frame 0', () => {
    expect(frameIndexAt(delays, -5, true)).toBe(0);
    expect(frameIndexAt([40], 999, true)).toBe(0);
    expect(frameIndexAt([0, 0], 10, true)).toBe(0);
  });
});

type Op = string;
function fakeCanvas(w = 4, h = 4) {
  const ops: Op[] = [];
  const context: Compose2D = {
    clearRect: (x, y, cw, ch) => { ops.push(`clear ${x},${y} ${cw}x${ch}`); },
    drawImage: (image, x, y) => { ops.push(`draw ${String(Reflect.get(image, 'id'))} @${x},${y}`); },
    getImageData: (x, y) => { ops.push(`save ${x},${y}`); return testDouble<ImageData>({ tag: 'saved' }); },
    putImageData: (_d, x, y) => { ops.push(`restore ${x},${y}`); },
  };
  const source = testDouble<TexImageSource>({ width: w, height: h, tag: 'canvas' });
  return { ops, canvas: { width: w, height: h, context, source } };
}
const bitmap = (id: string) => testDouble<CanvasImageSource & TexImageSource>({ id, width: 1, height: 1, close: () => undefined });

describe('ApngCompositor: frames composed forward with the APNG ops', () => {
  const apng = parseApng(threeFrames());
  const bitmaps = ['f0', 'f1', 'f2'].map(bitmap);

  test('blend source clears the frame region first; blend over draws on top; dispose background clears after', () => {
    const { ops, canvas } = fakeCanvas();
    const c = new ApngCompositor(apng, bitmaps, canvas);
    expect(c.seek(1)).toBe(canvas.source);
    expect(ops).toEqual(['clear 0,0 4x4', 'draw f0 @0,0', 'draw f1 @1,1']);
    ops.length = 0;
    c.seek(2);
    expect(ops).toEqual(['clear 1,1 2x2', 'save 0,0', 'clear 0,0 4x4', 'draw f2 @0,0']);
  });

  test('the same frame twice draws nothing; a seek backwards (a loop) clears and composes again from frame 0', () => {
    const { ops, canvas } = fakeCanvas();
    const c = new ApngCompositor(apng, bitmaps, canvas);
    c.seek(2);
    ops.length = 0;
    c.seek(2);
    expect(ops).toEqual([]);
    c.seek(0);
    expect(ops).toEqual(['clear 0,0 4x4', 'clear 0,0 4x4', 'draw f0 @0,0']);
    expect(c.shown).toBe(0);
  });

  test('dispose previous restores the saved region before the next frame', () => {
    const bytes = cat([
      PNG_SIGNATURE, ihdr(4, 4), pngChunk('acTL', Uint8Array.from([...u32(3), ...u32(0)])),
      fctl(0, { w: 4, h: 4 }), pngChunk('IDAT', Uint8Array.of(1)),
      fctl(1, { w: 2, h: 2, x: 2, y: 2, dispose: 2, blend: 1 }), pngChunk('fdAT', Uint8Array.from([...u32(2), 2])),
      fctl(3, { w: 1, h: 1, blend: 1 }), pngChunk('fdAT', Uint8Array.from([...u32(4), 3])), iend,
    ]);
    const { ops, canvas } = fakeCanvas();
    new ApngCompositor(parseApng(bytes), bitmaps, canvas).seek(2);
    expect(ops).toEqual(['clear 0,0 4x4', 'draw f0 @0,0', 'save 2,2', 'draw f1 @2,2', 'restore 2,2', 'draw f2 @0,0']);
  });
});

describe('decodeClipFrames: ImageDecoder where the page has it, else the atlas', () => {
  const bytes = threeFrames();

  function atlasEnv(): ClipDecodeEnv & { decoded: number; closed: number; ops: Op[] } {
    const { ops, canvas } = fakeCanvas();
    const env = {
      decoded: 0, closed: 0, ops,
      ImageDecoder: null,
      createImageBitmap: async () => { env.decoded += 1; return testDouble<CanvasImageSource & TexImageSource>({ id: `b${env.decoded}`, close: () => { env.closed += 1; } }); },
      makeCanvas: () => canvas,
      now: () => 0,
    };
    return env;
  }

  test('without ImageDecoder: every frame decoded once, composed on the canvas, the frame for now returned', async () => {
    const env = atlasEnv();
    const source = await decodeClipFrames(bytes, env);
    expect(source?.kind).toBe('atlas');
    expect(env.decoded).toBe(3);
    expect([source!.width, source!.height, source!.frameCount, source!.durationMs]).toEqual([4, 4, 3, 120]);
    expect(source!.frameAt(50, true)).toEqual(testDouble<TexImageSource>({ width: 4, height: 4, tag: 'canvas' }));
    expect(env.ops.at(-1)).toBe('draw b2 @1,1');
    source!.close();
    expect(env.closed).toBe(3);
    expect(source!.frameAt(0, true)).toBeNull();
  });

  test('no bitmap decoder and no ImageDecoder: null (the pass reads the <img>)', async () => {
    expect(await decodeClipFrames(bytes, { ImageDecoder: null, createImageBitmap: null, makeCanvas: null })).toBeNull();
  });

  function fakeDecoder(supported: string[]) {
    const log: string[] = [];
    const frames: Array<{ index: number; closed: boolean }> = [];
    class FakeDecoder {
      static async isTypeSupported(type: string) { return supported.includes(type); }
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 3 } };
      constructor(init: { type: string }) { log.push(`new ${init.type}`); }
      async decode({ frameIndex }: { frameIndex: number }) {
        log.push(`decode ${frameIndex}`);
        const frame = { index: frameIndex, closed: false, displayWidth: 4, displayHeight: 4, close() { frame.closed = true; } };
        frames.push(frame);
        return { image: testDouble<VideoFrame>(frame) };
      }
      close() { log.push('close'); }
    }
    return { ImageDecoder: testDouble<ImageDecoderClass>(FakeDecoder), log, frames };
  }

  test('with ImageDecoder: frames decoded on demand, the newest shown, the one before closed', async () => {
    const fake = fakeDecoder(['image/png']);
    const source = await decodeClipFrames(bytes, { ...atlasEnv(), ImageDecoder: fake.ImageDecoder });
    expect(source?.kind).toBe('image-decoder');
    expect(fake.log).toEqual(['new image/png', 'decode 0']);
    expect(Reflect.get(source!.frameAt(0, true)!, 'index')).toBe(0);
    expect(Reflect.get(source!.frameAt(50, true)!, 'index')).toBe(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(Reflect.get(source!.frameAt(50, true)!, 'index')).toBe(1);
    expect(fake.frames[0]!.closed).toBe(true);
    source!.close();
    expect(fake.frames[1]!.closed).toBe(true);
    expect(fake.log.at(-1)).toBe('close');
  });

  test('an ImageDecoder that takes no PNG type falls back to the atlas', async () => {
    const fake = fakeDecoder([]);
    const source = await decodeClipFrames(bytes, { ...atlasEnv(), ImageDecoder: fake.ImageDecoder });
    expect(source?.kind).toBe('atlas');
  });

  test('a broken APNG decodes to a refusal, not a crash in the frame loop', async () => {
    await expect(decodeClipFrames(Uint8Array.of(1, 2, 3), atlasEnv())).rejects.toThrow(ApngError);
  });
});

describe('LruLoads: the bounded clip caches', () => {
  test('keeps the most recently used, evicts the rest, loads each key once while kept', async () => {
    const loads: string[] = [];
    const evicted: string[] = [];
    const cache = new LruLoads<string>(2, async (k) => { loads.push(k); return `v:${k}`; }, (v) => evicted.push(v));
    await cache.get('a');
    await cache.get('b');
    await cache.get('a');
    await cache.get('c');
    await Promise.resolve();
    expect(cache.keys()).toEqual(['a', 'c']);
    expect(evicted).toEqual(['v:b']);
    await cache.get('a');
    expect(loads).toEqual(['a', 'b', 'c']);
  });

  test('a failed load is not kept; pinned keys never count or go', async () => {
    let fail = true;
    const cache = new LruLoads<string>(1, async (k) => (fail ? null : k), () => undefined, (k) => k === 'idle');
    expect(await cache.get('x')).toBeNull();
    await Promise.resolve();
    expect(cache.keys()).toEqual([]);
    fail = false;
    await cache.get('idle');
    await cache.get('x');
    await cache.get('y');
    expect(cache.keys()).toEqual(['idle', 'y']);
  });

  test('a load that throws reads as null', async () => {
    const cache = new LruLoads<string>(1, async () => { throw new Error('offline'); });
    expect(await cache.get('k')).toBeNull();
  });

  test('clear evicts every value', async () => {
    const evicted: string[] = [];
    const cache = new LruLoads<string>(3, async (k) => k, (v) => evicted.push(v));
    await cache.get('a');
    await cache.get('b');
    cache.clear();
    await Promise.resolve();
    expect(evicted.sort()).toEqual(['a', 'b']);
    expect(cache.keys()).toEqual([]);
  });

  test('handles NaN/negative budgets, throwing weigh/evict, and prototype keys safely', async () => {
    const evicted: string[] = [];
    const cache = new LruLoads<string>(
      3,
      async (k) => k,
      (v) => {
        evicted.push(v);
        if (v === '__proto__') throw new Error('evict boom');
      },
      () => false,
      (v) => {
        if (v === 'constructor') throw new Error('weigh boom');
        return 0;
      },
      Number.NaN,
    );
    expect(await cache.get('__proto__')).toBe('__proto__');
    expect(await cache.get('constructor')).toBe('constructor');
    expect(cache.keys()).toEqual(['__proto__', 'constructor']);
    expect(cache.weight()).toBe(0);
    cache.clear();
    await Promise.resolve();
    expect(evicted.sort()).toEqual(['__proto__', 'constructor']);
  });
});

describe('clipFrames boundary hardening', () => {
  test('ApngCompositor and standsAlone tolerate empty, sparse, or corrupted frame metadata', () => {
    const emptyApng: Apng = { width: 4, height: 4, plays: 0, durationMs: 0, frames: [] };
    const { ops, canvas } = fakeCanvas();
    const empty = new ApngCompositor(emptyApng, [], canvas);
    expect(empty.seek(0)).toBe(canvas.source);
    empty.restartAt(2);
    expect(empty.shown).toBe(-1);

    const badApng: Apng = {
      width: 4,
      height: 4,
      plays: 0,
      durationMs: 40,
      frames: [{ x: Number.NaN, y: 0, width: -2, height: 4, delayMs: 40, dispose: 'none', blend: 'source', png: new Uint8Array(0) }],
    };
    ops.length = 0;
    const bad = new ApngCompositor(badApng, [bitmap('bad')], canvas);
    expect(bad.seek(0)).toBe(canvas.source);
    expect(ops).toEqual([]);

    expect(standsAlone({ width: 0, height: 4, plays: 0, durationMs: 0, frames: badApng.frames }, 0)).toBe(false);
    const sparseFrames: Apng['frames'] = [];
    sparseFrames[1] = { x: 0, y: 0, width: 4, height: 4, delayMs: 40, dispose: 'none', blend: 'over', png: new Uint8Array(0) };
    expect(standsAlone({ width: 4, height: 4, plays: 0, durationMs: 40, frames: sparseFrames }, 1)).toBe(false);
  });

  test('decodeClipFrames rejects empty parsed clips, clamps negative decodeMs, recovers sync decode throws, and finishes closing', async () => {
    const emptyParsed: Apng = { width: 0, height: 0, plays: -1, durationMs: Number.NaN, frames: [] };
    const { canvas } = fakeCanvas();
    expect(await decodeClipFrames(Uint8Array.of(1), {
      ImageDecoder: null,
      snapshot: null,
      createImageBitmap: async () => bitmap('x'),
      makeCanvas: () => canvas,
      parse: () => emptyParsed,
    })).toBeNull();

    let clockCalls = 0;
    const clocks = [100, 50];
    let closedSecond = false;
    let decoderClosed = false;
    let syncThrowOnce = true;
    class ResilientDecoder {
      static async isTypeSupported(type: string) { return type === 'image/png'; }
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: Number.NaN } };
      decode({ frameIndex }: { frameIndex: number }) {
        if (frameIndex === 1 && syncThrowOnce) {
          syncThrowOnce = false;
          throw new Error('transient sync error');
        }
        return Promise.resolve({
          image: testDouble<VideoFrame>({
            index: frameIndex,
            close() {
              if (frameIndex === 0) throw new Error('close boom');
              closedSecond = true;
            },
          }),
        });
      }
      close() { decoderClosed = true; }
    }
    const source = await decodeClipFrames(threeFrames(), {
      ImageDecoder: testDouble<ImageDecoderClass>(ResilientDecoder),
      createImageBitmap: null,
      makeCanvas: null,
      now: () => clocks[clockCalls++] ?? 50,
    });
    expect(source?.kind).toBe('image-decoder');
    expect(source!.frameCount).toBe(3);
    expect(source!.decodeMs).toBe(0);
    expect(Reflect.get(source!.frameAt(50, true)!, 'index')).toBe(0);
    expect(Reflect.get(source!.frameAt(50, true)!, 'index')).toBe(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(Reflect.get(source!.frameAt(50, true)!, 'index')).toBe(1);
    source!.close();
    expect(closedSecond).toBe(true);
    expect(decoderClosed).toBe(true);
  });
});
