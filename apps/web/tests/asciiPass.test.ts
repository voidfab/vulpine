import { describe, expect, test } from 'bun:test';
import { installDom, testDouble, waitFor } from './dom/harness';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

import {
  ASCII_CELL_MIN,
  asciiCellDot,
  ASCII_FRAGMENT_SOURCE,
  ASCII_GLYPHS,
  ASCII_UNIFORM_NAMES,
  ASCII_VERTEX_SOURCE,
  asciiGrid,
  asciiUniforms,
  DEFAULT_ASCII_UNIFORMS,
  fitRect,
  glyphBitAt,
  glyphIndex,
  sampleLod,
} from '../src/effects/asciiShader';
import { FrameStatsWindow, percentile } from '../src/effects/frameStats';
import { stepPageFrameMeter } from '../src/showcase/effects';
import { AsciiPass, needsUpload, passInput, resolveCanvasMetrics, sourceSize, uploadKey, type AsciiPassState } from '../src/effects/AsciiPass';
import { PortraitScreen, portraitSource } from '../src/portrait/PortraitScreen';
import type { PortraitReading } from '../src/frame/types';


describe('asciiGrid: the cells a canvas splits into', () => {
  test('whole and partial cells both count', () => {
    expect(asciiGrid(320, 240, 10)).toEqual({ cell: 10, cols: 32, rows: 24 });
    expect(asciiGrid(325, 241, 10)).toEqual({ cell: 10, cols: 33, rows: 25 });
  });
  test('the cell never goes under ASCII_CELL_MIN (2 px; the shader clamps the same way)', () => {
    expect(ASCII_CELL_MIN).toBe(2);
    expect(asciiGrid(100, 100, 1)).toEqual({ cell: 2, cols: 50, rows: 50 });
    expect(asciiGrid(100, 100, 3)).toEqual({ cell: 3, cols: 34, rows: 34 });
    expect(asciiUniforms({ cell: 2 }).cell).toBe(2);
    expect(asciiUniforms({ cell: 1 }).cell).toBe(2);
    expect(ASCII_FRAGMENT_SOURCE).toContain('max(u_cell, 2.0)');
    expect(ASCII_FRAGMENT_SOURCE).toContain('cell < 5.0 ? step(');
    expect(asciiCellDot(5, 8)).toBeNull();
    expect(asciiCellDot(4, 8)).toBe(4);
    expect(asciiCellDot(3, 0)).toBe(1);
    expect(asciiCellDot(4, 4)).toBeCloseTo(20 / 9);
    expect(asciiGrid(100, 100, Number.NaN).cell).toBe(DEFAULT_ASCII_UNIFORMS.cell);
  });
  test('an empty canvas has no cells', () => {
    expect(asciiGrid(0, 0, 10)).toEqual({ cell: 10, cols: 0, rows: 0 });
  });
});

describe('glyphIndex: luma to one of nine glyphs', () => {
  test('steps of 0.1, darkest a period, brightest the densest glyph', () => {
    expect(glyphIndex(0.05, 1)).toBe(0);
    expect(glyphIndex(0.1, 1)).toBe(0);
    expect(glyphIndex(0.15, 1)).toBe(1);
    expect(glyphIndex(0.45, 1)).toBe(4);
    expect(glyphIndex(0.81, 1)).toBe(8);
    expect(glyphIndex(1, 1)).toBe(8);
  });
  test('near black draws nothing, so a dark ground stays dark', () => {
    expect(glyphIndex(0, 1)).toBe(-1);
    expect(glyphIndex(0.02, 1)).toBe(-1);
  });
  test('the curve is an exponent: above 1 sparser', () => {
    expect(glyphIndex(0.5, 2)).toBeLessThan(glyphIndex(0.5, 1));
    expect(glyphIndex(0.5, 0.5)).toBeGreaterThan(glyphIndex(0.5, 1));
  });
  test('the played level brightens (gain 1 at silence, 1.4 at full)', () => {
    expect(glyphIndex(0.5, 1, 1)).toBeGreaterThan(glyphIndex(0.5, 1, 0));
  });
});

describe('the glyph table', () => {
  test('nine 5x5 glyphs, each a 25-bit mask', () => {
    expect(ASCII_GLYPHS).toHaveLength(9);
    for (const bits of ASCII_GLYPHS) {
      expect(Number.isInteger(bits)).toBe(true);
      expect(bits).toBeGreaterThan(0);
      expect(bits).toBeLessThan(2 ** 25);
    }
  });
  test('denser glyphs light more pixels, roughly', () => {
    const lit = (bits: number) => bits.toString(2).split('1').length - 1;
    expect(lit(ASCII_GLYPHS[0]!)).toBe(1);
    expect(lit(ASCII_GLYPHS[8]!)).toBeGreaterThan(lit(ASCII_GLYPHS[1]!));
  });
  test('the darkest glyph is a period: one pixel, bottom row, center column', () => {
    const on: string[] = [];
    for (let row = 0; row < 5; row++) for (let col = 0; col < 5; col++) if (glyphBitAt(ASCII_GLYPHS[0]!, col, row)) on.push(`${col},${row}`);
    expect(on).toEqual(['2,4']);
  });
  test('the second is a colon: two pixels in the center column', () => {
    const on: string[] = [];
    for (let row = 0; row < 5; row++) for (let col = 0; col < 5; col++) if (glyphBitAt(ASCII_GLYPHS[1]!, col, row)) on.push(`${col},${row}`);
    expect(on).toEqual(['2,1', '2,3']);
  });
});

describe('the shader source', () => {
  test('GLSL ES 3.00 in both stages', () => {
    expect(ASCII_VERTEX_SOURCE.startsWith('#version 300 es')).toBe(true);
    expect(ASCII_FRAGMENT_SOURCE.startsWith('#version 300 es')).toBe(true);
  });
  test('every uniform the pass sets is declared', () => {
    for (const name of ASCII_UNIFORM_NAMES) expect(ASCII_FRAGMENT_SOURCE).toMatch(new RegExp(`uniform \\w+ ${name};`));
    expect(ASCII_UNIFORM_NAMES).toEqual(expect.arrayContaining(['u_source', 'u_resolution', 'u_fit', 'u_lod', 'u_cell', 'u_tint', 'u_curve', 'u_level', 'u_scanlines', 'u_mirror']));
  });
  test('the glyph table is baked in, nine entries', () => {
    const table = ASCII_FRAGMENT_SOURCE.match(/int\[9\]\(([^)]*)\)/);
    expect(table).not.toBeNull();
    expect(table![1]!.split(',').map((s) => Number(s.trim()))).toEqual([...ASCII_GLYPHS]);
  });
  test('the cell is sampled at an explicit mip level (the averaging), not a derivative', () => {
    expect(ASCII_FRAGMENT_SOURCE).toContain('textureLod(u_source');
  });
});

describe('asciiUniforms: a plain object a decision model may set', () => {
  test('defaults when nothing is given', () => {
    expect(asciiUniforms()).toEqual(DEFAULT_ASCII_UNIFORMS);
    expect(Object.keys(DEFAULT_ASCII_UNIFORMS).sort()).toEqual(['cell', 'curve', 'level', 'scanlines', 'tint']);
  });
  test('clamps out-of-range values', () => {
    expect(asciiUniforms({ cell: 500, tint: -1, curve: 99, level: 3, scanlines: 2 })).toEqual({ cell: 64, tint: 0, curve: 4, level: 1, scanlines: 1 });
  });
  test('a non-number falls back to the default (fail closed, never NaN to the GPU)', () => {
    expect(asciiUniforms({ cell: Number.NaN, tint: Infinity, curve: testDouble<number>('x') })).toEqual(DEFAULT_ASCII_UNIFORMS);
  });
  test('the result is JSON-plain', () => {
    const u = asciiUniforms({ cell: 12 });
    expect(JSON.parse(JSON.stringify(u))).toEqual(u);
  });
});

describe('fitRect: where the source lands on the canvas', () => {
  test('contain letterboxes a square portrait in a wide box', () => {
    expect(fitRect('contain', 100, 100, 200, 100)).toEqual({ x: 50, y: 0, w: 100, h: 100 });
  });
  test('cover crops a 16:9 camera into a square box', () => {
    const r = fitRect('cover', 1280, 720, 100, 100);
    expect(r.w).toBeCloseTo(177.78, 1);
    expect(r.h).toBeCloseTo(100);
    expect(r.x).toBeCloseTo(-38.89, 1);
    expect(r.y).toBeCloseTo(0);
  });
  test('an empty source fills the box', () => {
    expect(fitRect('contain', 0, 0, 80, 60)).toEqual({ x: 0, y: 0, w: 80, h: 60 });
  });
});

describe('sampleLod: the mip level that averages one cell', () => {
  test('one source texel per canvas px: log2 of the cell', () => {
    expect(sampleLod(10, 100, 100)).toBeCloseTo(Math.log2(10));
  });
  test('a big source over a small canvas reads a coarser level', () => {
    expect(sampleLod(10, 1280, 320)).toBeCloseTo(Math.log2(40));
  });
  test('never below 0', () => {
    expect(sampleLod(4, 48, 400)).toBe(0);
  });
});

describe('FrameStatsWindow: per-frame submit time over 60 frames', () => {
  test('percentile is nearest-rank', () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(xs, 0.5)).toBe(50);
    expect(percentile(xs, 0.95)).toBe(95);
    expect(percentile([], 0.5)).toBe(0);
  });
  test('keeps only the last 60 samples', () => {
    const w = new FrameStatsWindow(60);
    for (let i = 0; i < 60; i++) w.record(100, i * 16);
    for (let i = 0; i < 60; i++) w.record(1, 1000 + i * 16);
    const s = w.snapshot(1000 + 59 * 16);
    expect(s.frames).toBe(60);
    expect(s.p50).toBe(1);
    expect(s.p95).toBe(1);
  });
  test('p50 and p95 from a mixed window', () => {
    const w = new FrameStatsWindow(60);
    for (let i = 0; i < 56; i++) w.record(2, i * 16);
    for (let i = 56; i < 60; i++) w.record(9, i * 16);
    const s = w.snapshot(59 * 16);
    expect(s.p50).toBe(2);
    expect(s.p95).toBe(9);
  });
  test('fps counts the frames inside the last second', () => {
    const w = new FrameStatsWindow(60);
    for (let i = 0; i < 90; i++) w.record(1, i * (1000 / 30));
    expect(w.snapshot(89 * (1000 / 30)).fps).toBe(30);
  });
  test('a report is due once per second', () => {
    const w = new FrameStatsWindow(60);
    expect(w.due(0)).toBe(true);
    expect(w.due(500)).toBe(false);
    expect(w.due(1000)).toBe(true);
  });
  test('ignores backward or fallback-0 timestamps and negative elapsed deltas', () => {
    const w = new FrameStatsWindow(60);
    w.record(4, 5000);
    expect(w.due(5000)).toBe(true);
    w.record(0, 0);
    w.record(9, 4999);
    w.record(-5, 5016);
    expect(w.due(0)).toBe(false);
    expect(w.due(Number.NaN)).toBe(false);
    expect(w.snapshot(0)).toEqual({ p50: 4, p95: 4, fps: 1, frames: 1 });
    expect(w.snapshot(5000)).toEqual({ p50: 4, p95: 4, fps: 1, frames: 1 });
    expect(w.snapshot(7000)).toEqual({ p50: 4, p95: 4, fps: 0, frames: 1 });
    expect(w.due(6000)).toBe(true);
  });
  test('stepPageFrameMeter rejects backward RAF jumps and bounds > MAX_STAMPS across long pauses', () => {
    const m = new FrameStatsWindow(60);
    let s = stepPageFrameMeter(m, 0, 1000);
    expect(s.last).toBe(1000);
    expect(s.stats?.frames).toBe(0);
    s = stepPageFrameMeter(m, s.last, 1016);
    expect(s.last).toBe(1016);
    expect(s.stats).toBeNull();
    expect(stepPageFrameMeter(m, s.last, 500)).toEqual({ last: 1016, stats: null });
    expect(stepPageFrameMeter(m, s.last, Number.NaN)).toEqual({ last: 1016, stats: null });
    s = stepPageFrameMeter(m, s.last, 1032);
    expect(s.last).toBe(1032);
    expect(m.snapshot(1032)).toMatchObject({ p50: 16, p95: 16, frames: 2 });
    for (let i = 1; i <= 10_005; i += 1) {
      s = stepPageFrameMeter(m, s.last, 1032 + i * 0.05);
    }
    const paused = stepPageFrameMeter(m, s.last, 60_000);
    expect(paused.stats?.fps).toBe(1);
    expect(paused.stats?.frames).toBe(60);
  });
});

describe('sourceSize: any TexImageSource, ready or not', () => {
  test('an image not yet decoded is not ready', () => {
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'IMG', complete: false, naturalWidth: 0, naturalHeight: 0 }))).toBeNull();
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'IMG', complete: true, naturalWidth: 320, naturalHeight: 320 }))).toEqual({ w: 320, h: 320 });
  });
  test('a video needs a current frame', () => {
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'VIDEO', readyState: 1, videoWidth: 1280, videoHeight: 720 }))).toBeNull();
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'VIDEO', readyState: 2, videoWidth: 1280, videoHeight: 720 }))).toEqual({ w: 1280, h: 720 });
  });
  test('a canvas needs a size', () => {
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'CANVAS', width: 0, height: 56 }))).toBeNull();
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'CANVAS', width: 48, height: 56 }))).toEqual({ w: 48, h: 56 });
  });
});

describe('the pass in markup', () => {
  test('off under reduced motion: nothing drawn', () => {
    expect(renderToStaticMarkup(createElement(AsciiPass, { source: () => null, reducedMotion: true }))).toBe('');
  });
  test('a canvas otherwise', () => {
    expect(renderToStaticMarkup(createElement(AsciiPass, { source: () => null, reducedMotion: false, className: 'x' }))).toContain('<canvas class="asciiPass x"');
  });
});

describe('PortraitScreen: the ascii frame option (default off)', () => {
  const reading: PortraitReading = { set: { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png' }, name: 'You', level: 0.4, active: true, state: 'speaking' };
  test('off by default: no pass', () => {
    expect(renderToStaticMarkup(createElement(PortraitScreen, { reading, role: 'support', tick: 0, reducedMotion: false }))).not.toContain('asciiPass');
  });
  test('on: the pass over the art', () => {
    const html = renderToStaticMarkup(createElement(PortraitScreen, { reading: { ...reading, effect: { kind: 'ascii' } }, role: 'support', tick: 0, reducedMotion: false }));
    expect(html).toContain('asciiPass portraitEffect');
  });
  test('reduced motion wins over the option', () => {
    const html = renderToStaticMarkup(createElement(PortraitScreen, { reading: { ...reading, effect: { kind: 'ascii' } }, role: 'support', tick: 0, reducedMotion: true }));
    expect(html).not.toContain('asciiPass');
  });
  test('the source is the drawn art, never the outgoing fade or the static', () => {
    const art = { tagName: 'IMG' };
    const box = testDouble<HTMLElement>({ querySelector: (sel: string) => (sel === 'img.portraitArt:not(.portraitArtFade)' ? art : null) });
    expect(portraitSource(box)).toBe(testDouble<TexImageSource>(art));
    expect(portraitSource(null)).toBeNull();
  });
});

describe('AsciiPass boundary hardening', () => {
  test('sourceSize rejects zero, negative, and non-finite dimensions across all source types', () => {
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'IMG', complete: true, naturalWidth: 100, naturalHeight: 0 }))).toBeNull();
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'img', complete: true, naturalWidth: 64, naturalHeight: 48 }))).toEqual({ w: 64, h: 48 });
    expect(sourceSize(testDouble<TexImageSource>({ tagName: 'VIDEO', readyState: 2, videoWidth: 1280, videoHeight: Number.NaN }))).toBeNull();
    expect(sourceSize(testDouble<TexImageSource>({ displayWidth: 320, displayHeight: 0 }))).toBeNull();
    expect(sourceSize(testDouble<TexImageSource>({ displayWidth: 320, displayHeight: Number.POSITIVE_INFINITY }))).toBeNull();
    expect(sourceSize(testDouble<TexImageSource>({ width: Number.POSITIVE_INFINITY, height: 100 }))).toBeNull();
    expect(sourceSize(testDouble<TexImageSource>({ width: -10, height: 100 }))).toBeNull();
  });

  test('uploadKey and passInput harden non-finite video time and prototype-inherited keys', () => {
    const nanVideo = testDouble<HTMLVideoElement>({ tagName: 'VIDEO', currentTime: Number.NaN });
    const first = passInput(nanVideo)!;
    const second = passInput(nanVideo)!;
    expect(needsUpload(first, second)).toBe(true);
    expect(uploadKey(testDouble<HTMLVideoElement>({ tagName: 'video', currentTime: 2.5 }))).toBe(2.5);

    const canvas = testDouble<HTMLCanvasElement>({ width: 16, height: 16 });
    const inherited = Object.assign(Object.create({ image: canvas, key: 'proto-key' }), { width: 16, height: 16 });
    const parsedInherited = passInput(inherited)!;
    expect(parsedInherited.image).toBe(inherited);
    expect(parsedInherited.key).not.toBe('proto-key');
    expect(passInput(testDouble({ image: null, key: 0 }))).toBeNull();
  });

  test('resolveCanvasMetrics clamps non-finite, negative, and oversized dimensions and DPR', () => {
    expect(resolveCanvasMetrics(320, 240, 2)).toEqual({ dpr: 2, width: 640, height: 480 });
    expect(resolveCanvasMetrics(320, 240, 4)).toEqual({ dpr: 2, width: 640, height: 480 });
    expect(resolveCanvasMetrics(320, 240, -2)).toEqual({ dpr: 1, width: 320, height: 240 });
    expect(resolveCanvasMetrics(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN)).toEqual({ dpr: 1, width: 1, height: 1 });
    expect(resolveCanvasMetrics(100_000, -5, 1)).toEqual({ dpr: 1, width: 16384, height: 1 });
  });

  test('mounted AsciiPass cleans partial GL init failures, survives throwing source/onStats, and stops on lost context', async () => {
    const dom = await installDom('http://127.0.0.1:5173/');
    const originalGetContext = dom.window.HTMLCanvasElement.prototype.getContext;
    const rafQueue: Array<FrameRequestCallback> = [];
    dom.window.requestAnimationFrame = testDouble<typeof dom.window.requestAnimationFrame>((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    dom.window.cancelAnimationFrame = () => {};

    const makeFakeGl = (opts: { failTexture?: boolean; lost?: boolean; throwUpload?: boolean } = {}) => {
      let contextLost = opts.lost ?? false;
      const deleted: string[] = [];
      let lostCalled = 0;
      let draws = 0;
      const gl = {
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
        TEXTURE_2D: 5, TEXTURE_MIN_FILTER: 6, TEXTURE_MAG_FILTER: 7, TEXTURE_WRAP_S: 8, TEXTURE_WRAP_T: 9,
        LINEAR_MIPMAP_LINEAR: 10, LINEAR: 11, CLAMP_TO_EDGE: 12, TEXTURE0: 13,
        RGBA: 14, UNSIGNED_BYTE: 15, COLOR_BUFFER_BIT: 16, TRIANGLES: 17,
        createShader: (type: number) => ({ type }),
        shaderSource: () => {},
        compileShader: () => {},
        getShaderParameter: () => true,
        getShaderInfoLog: () => '',
        deleteShader: (s: { type: number }) => { deleted.push(`shader:${s.type}`); },
        createProgram: () => ({ kind: 'program' }),
        attachShader: () => {},
        linkProgram: () => {},
        getProgramParameter: () => true,
        getProgramInfoLog: () => '',
        detachShader: () => {},
        deleteProgram: () => { deleted.push('program'); },
        createVertexArray: () => ({ kind: 'vao' }),
        deleteVertexArray: () => { deleted.push('vao'); },
        createTexture: () => (opts.failTexture ? null : { kind: 'tex' }),
        deleteTexture: () => { deleted.push('tex'); },
        bindTexture: () => {},
        texParameteri: () => {},
        getUniformLocation: (_p: unknown, name: string) => ({ name }),
        viewport: () => {},
        useProgram: () => {},
        bindVertexArray: () => {},
        activeTexture: () => {},
        texImage2D: () => { if (opts.throwUpload) throw Object.assign(new Error('tainted'), { name: 'SecurityError\x1b[31m' }); },
        generateMipmap: () => {},
        uniform1i: () => {},
        uniform2f: () => {},
        uniform4f: () => {},
        uniform1f: () => {},
        clearColor: () => {},
        clear: () => {},
        drawArrays: () => { draws += 1; },
        isContextLost: () => contextLost,
        getExtension: () => ({ loseContext: () => { lostCalled += 1; } }),
      };
      return { gl, deleted, setLost: (next: boolean) => { contextLost = next; }, stats: () => ({ lostCalled, draws }) };
    };

    try {
      const partial = makeFakeGl({ failTexture: true });
      dom.window.HTMLCanvasElement.prototype.getContext = testDouble<typeof originalGetContext>(() => partial.gl);
      const partialStates: Array<[AsciiPassState, string | undefined]> = [];
      const m1 = await dom.render(createElement(AsciiPass, {
        source: () => null,
        reducedMotion: false,
        onState: (s, d) => { partialStates.push([s, d]); },
      }));
      await waitFor(() => partialStates.length > 0, 1000, 'partial init error');
      expect(partialStates[0]).toEqual(['error', 'GL object creation failed']);
      expect(partial.deleted).toEqual(['vao', 'shader:1', 'shader:2', 'program']);
      expect(partial.stats().lostCalled).toBe(1);
      m1.unmount();

      rafQueue.length = 0;
      const live = makeFakeGl();
      dom.window.HTMLCanvasElement.prototype.getContext = testDouble<typeof originalGetContext>(() => live.gl);
      const liveStates: Array<[AsciiPassState, string | undefined]> = [];
      let sourceCalls = 0;
      const reportedStats: Array<{ p50: number; p95: number; fps: number; frames: number; uploads?: number }> = [];
      const img = testDouble<HTMLImageElement>({ tagName: 'IMG', currentSrc: 'a.png', src: 'a.png', complete: true, naturalWidth: 32, naturalHeight: 32 });
      const origPerfNow = performance.now.bind(performance);
      let perfSeq: number[] = [];
      let perfIdx = 0;
      const m2 = await dom.render(createElement(AsciiPass, {
        source: () => {
          sourceCalls += 1;
          if (sourceCalls === 1) throw new Error('transient source failure');
          return img;
        },
        reducedMotion: false,
        onState: (s, d) => { liveStates.push([s, d]); },
        onStats: (st) => {
          reportedStats.push(st);
          if (reportedStats.length === 1) throw new Error('stats observer failure');
        },
      }));
      try {
        await waitFor(() => rafQueue.length >= 1, 1000, 'first raf scheduled');
        rafQueue.shift()!(16);
        expect(live.stats().draws).toBe(0);
        expect(liveStates).toEqual([]);
        performance.now = () => (perfIdx < perfSeq.length ? perfSeq[perfIdx++]! : 6100);
        perfSeq = [5000, Number.NaN];
        perfIdx = 0;
        rafQueue.shift()!(32);
        expect(live.stats().draws).toBe(1);
        expect(liveStates).toEqual([['running', undefined]]);
        expect(reportedStats).toEqual([]);
        perfSeq = [5016, 5020];
        perfIdx = 0;
        rafQueue.shift()!(48);
        expect(reportedStats[0]).toMatchObject({ p50: 4, p95: 4, frames: 1 });
        live.setLost(true);
        rafQueue.shift()!(64);
        expect(liveStates.at(-1)).toEqual(['error', 'context lost']);
      } finally {
        performance.now = origPerfNow;
        m2.unmount();
      }

      rafQueue.length = 0;
      const taint = makeFakeGl({ throwUpload: true });
      dom.window.HTMLCanvasElement.prototype.getContext = testDouble<typeof originalGetContext>(() => taint.gl);
      const taintStates: Array<[AsciiPassState, string | undefined]> = [];
      const m3 = await dom.render(createElement(AsciiPass, {
        source: () => img,
        reducedMotion: false,
        onState: (s, d) => { taintStates.push([s, d]); },
      }));
      await waitFor(() => rafQueue.length >= 1, 1000, 'taint raf scheduled');
      rafQueue.shift()!(16);
      expect(taintStates).toEqual([['error', 'SecurityError']]);
      m3.unmount();
    } finally {
      dom.window.HTMLCanvasElement.prototype.getContext = originalGetContext;
      await dom.uninstall();
    }
  });
});
