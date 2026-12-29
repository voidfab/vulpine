import { describe, expect, test } from 'bun:test';
import { ApngError, frameIndexAt, parseApng, pngChunk, PNG_SIGNATURE } from '../src/portrait/apng';
import { testDouble } from './dom/harness';

const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
const ihdr = (w: number, h: number): Uint8Array => pngChunk('IHDR', Uint8Array.from([...u32(w), ...u32(h), 8, 6, 0, 0, 0]));
const actl = (frames: number, plays = 0): Uint8Array => pngChunk('acTL', Uint8Array.from([...u32(frames), ...u32(plays)]));
const fctl = (seq: number, w: number, h: number, x = 0, y = 0, num = 1, den = 25, dispose = 0, blend = 0): Uint8Array =>
  pngChunk('fcTL', Uint8Array.from([...u32(seq), ...u32(w), ...u32(h), ...u32(x), ...u32(y), (num >> 8) & 255, num & 255, (den >> 8) & 255, den & 255, dispose, blend]));
const fdat = (seq: number, ...payload: number[]): Uint8Array => pngChunk('fdAT', Uint8Array.from([...u32(seq), ...payload]));
const IEND = pngChunk('IEND', new Uint8Array(0));

describe('portrait/apng hardening', () => {
  test('pngChunk rejects non-ASCII, numeric, and non-Uint8Array inputs with ApngError', () => {
    expect(() => pngChunk('1234', new Uint8Array(0))).toThrow(ApngError);
    expect(() => pngChunk('IH\x00R', new Uint8Array(0))).toThrow(ApngError);
    expect(() => pngChunk('IH\u0144R', new Uint8Array(0))).toThrow(ApngError);
    expect(() => pngChunk('IDAT', testDouble<Uint8Array>(null))).toThrow(ApngError);
  });

  test('parseApng rejects non-Uint8Array inputs, late IHDR, duplicate/zero/late acTL, and invalid ops', () => {
    expect(() => parseApng(testDouble<Uint8Array>(null))).toThrow(ApngError);
    expect(() => parseApng(testDouble<Uint8Array>('not-bytes'))).toThrow(ApngError);

    const lateIhdr = concat([PNG_SIGNATURE, actl(1), ihdr(4, 4), fctl(0, 4, 4), pngChunk('IDAT', Uint8Array.of(1)), IEND]);
    expect(() => parseApng(lateIhdr)).toThrow(ApngError);

    const dupActl = concat([PNG_SIGNATURE, ihdr(4, 4), actl(1), actl(1), fctl(0, 4, 4), pngChunk('IDAT', Uint8Array.of(1)), IEND]);
    expect(() => parseApng(dupActl)).toThrow(ApngError);

    const zeroFramesActl = concat([PNG_SIGNATURE, ihdr(4, 4), actl(0), pngChunk('IDAT', Uint8Array.of(1)), IEND]);
    expect(() => parseApng(zeroFramesActl)).toThrow(ApngError);

    const lateActl = concat([PNG_SIGNATURE, ihdr(4, 4), pngChunk('IDAT', Uint8Array.of(1)), actl(1), IEND]);
    expect(() => parseApng(lateActl)).toThrow(ApngError);

    const badDispose = concat([PNG_SIGNATURE, ihdr(4, 4), actl(1), fctl(0, 4, 4, 0, 0, 1, 25, 3, 0), pngChunk('IDAT', Uint8Array.of(1)), IEND]);
    expect(() => parseApng(badDispose)).toThrow(ApngError);

    const badBlend = concat([PNG_SIGNATURE, ihdr(4, 4), actl(1), fctl(0, 4, 4, 0, 0, 1, 25, 0, 2), pngChunk('IDAT', Uint8Array.of(1)), IEND]);
    expect(() => parseApng(badBlend)).toThrow(ApngError);
  });

  test('parseApng rejects out-of-order sequences, mixed IDAT/fdAT frames, non-full default fcTL, and excessive shared chunks', () => {
    const outOfOrderSeq = concat([
      PNG_SIGNATURE,
      ihdr(4, 4),
      actl(2),
      fctl(0, 4, 4),
      pngChunk('IDAT', Uint8Array.of(1)),
      fctl(5, 4, 4),
      fdat(6, 2),
      IEND,
    ]);
    expect(() => parseApng(outOfOrderSeq)).toThrow(ApngError);

    const mixedIdatFdat = concat([
      PNG_SIGNATURE,
      ihdr(4, 4),
      actl(1),
      fctl(0, 4, 4),
      pngChunk('IDAT', Uint8Array.of(1)),
      fdat(1, 2),
      IEND,
    ]);
    expect(() => parseApng(mixedIdatFdat)).toThrow(ApngError);

    const subRectDefaultFrame = concat([
      PNG_SIGNATURE,
      ihdr(8, 8),
      actl(1),
      fctl(0, 4, 4, 1, 1),
      pngChunk('IDAT', Uint8Array.of(1)),
      IEND,
    ]);
    expect(() => parseApng(subRectDefaultFrame)).toThrow(ApngError);

    const sharedFlood = concat([
      PNG_SIGNATURE,
      ihdr(4, 4),
      ...Array.from({ length: 65 }, () => pngChunk('sRGB', Uint8Array.of(0))),
      pngChunk('IDAT', Uint8Array.of(1)),
      IEND,
    ]);
    expect(() => parseApng(sharedFlood)).toThrow(ApngError);
  });

  test('parseApng still decodes valid multi-frame APNGs and plain PNGs with zero denominator fallback', () => {
    const valid = concat([
      PNG_SIGNATURE,
      ihdr(8, 8),
      pngChunk('sRGB', Uint8Array.of(0)),
      actl(2, 3),
      fctl(0, 8, 8, 0, 0, 5, 0, 1, 0),
      pngChunk('IDAT', Uint8Array.of(10)),
      fctl(1, 4, 4, 2, 2, 1, 10, 2, 1),
      fdat(2, 20),
      IEND,
    ]);
    const parsed = parseApng(valid);
    expect(parsed.width).toBe(8);
    expect(parsed.height).toBe(8);
    expect(parsed.plays).toBe(3);
    expect(parsed.frames).toHaveLength(2);
    expect(parsed.frames[0]?.delayMs).toBe(50);
    expect(parsed.frames[0]?.dispose).toBe('background');
    expect(parsed.frames[1]?.delayMs).toBe(100);
    expect(parsed.frames[1]?.blend).toBe('over');
    expect(parsed.durationMs).toBe(150);
  });

  test('frameIndexAt handles non-array delays, zero-delay leading frames, overflow totals, and non-finite clocks', () => {
    expect(frameIndexAt(testDouble<number[]>(null), 50, true)).toBe(0);
    expect(frameIndexAt([0, 100, 100], 0, true)).toBe(1);
    expect(frameIndexAt([100, 100], Number.POSITIVE_INFINITY, false)).toBe(1);
    expect(frameIndexAt([100, 100], Number.POSITIVE_INFINITY, true)).toBe(0);
    expect(frameIndexAt([100, 100], Number.NaN, false)).toBe(0);
    expect(frameIndexAt([1e308, 1e308], 10, true)).toBe(0);
    expect(frameIndexAt([50, 100], 175, true)).toBe(0);
    expect(frameIndexAt([50, 100], 175, false)).toBe(1);
  });
});
