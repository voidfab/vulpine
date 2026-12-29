import { describe, expect, test } from 'bun:test';
import { installDom, testDouble, waitFor } from './dom/harness';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialRigClock, type RigClock, type RigInput } from '@voidfab/vulpine-voice-client/presentation';

import type { PortraitReading } from '../src/frame/types';
import { nextRigDeadline } from '../src/portrait/ClipPortrait';
import { clipsFolderParam, loadClipRig, loadVigilClipRig, manifestClipFiles, roamAfterParam, sanitizeAssetUrlParam, VULPI_MANIFEST, withRoamAfter } from '../src/portrait/clipRigLoad';
import {
  clipFor,
  RIG_ROAM_AFTER_MS,
  clipRigOptions,
  manifestFromClawdTheme,
  resolveClipState,
  validatePortraitManifest,
  type ClawdTheme,
  type PersonaPortraitManifest,
} from '../src/portrait/manifest';
import { PortraitScreen } from '../src/portrait/PortraitScreen';
import { clipUrl, PORTRAIT_RIG, rigInputFor, rigReport, type VigilRig } from '../src/portrait/rig';


const theme: ClawdTheme = {
  name: 'vulpi',
  viewBox: { width: 320, height: 320 },
  states: {
    idle: ['idle.apng'], thinking: ['thinking.apng'], working: ['working.apng'], sleeping: ['sleeping.apng'], waking: ['waking.apng'],
    attention: ['celebration.apng'], notification: ['notification.apng'], error: ['error-recovery.apng'], juggling: ['working.apng'],
    sweeping: { fallbackTo: 'working' }, carrying: { fallbackTo: 'working' },
  },
  timings: { wakeDuration: 2200, minDisplay: { attention: 3200, notification: 2400, error: 3600 }, autoReturn: { attention: 3200, notification: 2400, error: 3600 } },
  layout: { contentBox: { x: 18, y: 30, width: 284, height: 258 }, centerX: 160, baselineY: 286 },
  reactions: { clickLeft: { file: 'affection.apng', duration: 3200 }, double: { files: ['celebration.apng'], duration: 3200 } },
};

const themeV4: ClawdTheme = {
  name: 'vulpi v4',
  viewBox: { width: 320, height: 320 },
  states: {
    idle: ['idle.apng'], thinking: ['thinking.apng'], roam: ['roam.apng'], working: ['working.apng'], sleeping: ['sleeping.apng'],
    attention: ['attention.apng'], notification: ['notification.apng'], error: ['error.apng'], juggling: ['juggling.apng'],
    sweeping: { fallbackTo: 'working' }, carrying: { fallbackTo: 'working' },
  },
  timings: { minDisplay: { attention: 3000, notification: 3000, error: 3000 }, autoReturn: { attention: 3000, notification: 3000, error: 3000 } },
  layout: { contentBox: { x: 4, y: 1, width: 311, height: 307 }, centerX: 160, baselineY: 306 },
  reactions: { clickLeft: { file: 'affection.apng', duration: 3000 }, clickRight: { file: 'affection.apng', duration: 3000 }, double: { files: ['attention.apng'], duration: 3000 } },
};

const rest: RigInput = { phase: 'idle', activity: null, outcome: null };

describe('manifestFromClawdTheme: a Clawd theme.json as a clip rig', () => {
  const m = manifestFromClawdTheme(theme);
  test('state files come from assets/; one-shots carry their autoReturn or wake length; the rest loop', () => {
    expect(m.clips?.states.idle).toEqual({ file: 'assets/idle.apng', loop: true });
    expect(m.clips?.states.waking).toEqual({ file: 'assets/waking.apng', loop: false, durationMs: 2200 });
    expect(m.clips?.states.attention).toEqual({ file: 'assets/celebration.apng', loop: false, durationMs: 3200 });
    expect(m.clips?.states.error).toEqual({ file: 'assets/error-recovery.apng', loop: false, durationMs: 3600 });
    expect(m.clips?.fallbacks).toEqual({ sweeping: 'working', carrying: 'working' });
    expect(m.clips?.reactions?.double).toEqual({ file: 'assets/celebration.apng', loop: false, durationMs: 3200 });
    expect(m.clips?.layout?.contentBox).toEqual({ x: 18, y: 30, width: 284, height: 258 });
  });
  test('is a sound manifest: id, canvas, the idle clip as the neutral still', () => {
    expect(m).toMatchObject({ version: 1, id: 'vulpi', canvas: { w: 320, h: 320 }, neutral: 'assets/idle.apng', mouths: [] });
    expect(validatePortraitManifest(m)).toEqual([]);
  });
  test('reads the committed vulpi v4 table the same as v4\'s theme.json (the table adds the loop lengths and the doze)', () => {
    const v4 = manifestFromClawdTheme(themeV4);
    expect(validatePortraitManifest(VULPI_MANIFEST)).toEqual([]);
    expect(Object.keys(VULPI_MANIFEST.clips!.states).sort()).toEqual(Object.keys(v4.clips!.states).sort());
    for (const [name, clip] of Object.entries(v4.clips!.states)) expect(VULPI_MANIFEST.clips!.states[name]).toMatchObject(clip);
    expect(VULPI_MANIFEST.clips!.fallbacks).toEqual(v4.clips!.fallbacks!);
    expect(VULPI_MANIFEST.clips!.reactions).toMatchObject(v4.clips!.reactions!);
    expect(VULPI_MANIFEST.clips!.layout).toEqual(v4.clips!.layout!);
    expect(VULPI_MANIFEST.id).toBe(v4.id);
    const [table, fromTheme] = [clipRigOptions(VULPI_MANIFEST.clips!), clipRigOptions(v4.clips!)];
    expect(table.oneShotMs).toEqual(fromTheme.oneShotMs);
    expect(table.sleepAfterMs).toBe(fromTheme.sleepAfterMs!);
    expect(table.roam).toEqual({ afterMs: RIG_ROAM_AFTER_MS, unitMs: 1916 });
    expect(fromTheme.roam).toEqual({ afterMs: RIG_ROAM_AFTER_MS, unitMs: 2000 });
  });
  test('v4: no waking or celebration clip; attention is the completion pose; juggling and roam loop', () => {
    const states = VULPI_MANIFEST.clips!.states;
    expect(states.waking).toBeUndefined();
    expect(JSON.stringify(VULPI_MANIFEST)).not.toContain('celebration');
    expect(states.attention).toEqual({ file: 'assets/attention.apng', loop: false, durationMs: 3000 });
    expect(states.juggling).toMatchObject({ file: 'assets/juggling.apng', loop: true });
    expect(states.roam).toMatchObject({ file: 'assets/roam.apng', loop: true });
    expect(clipRigOptions(VULPI_MANIFEST.clips!).oneShotMs).toEqual({ attention: 3000, notification: 3000, error: 3000 });
  });
  test('a hostile theme yields nothing it cannot draw (non-string files and numbers are dropped)', () => {
    const odd = manifestFromClawdTheme(testDouble<ClawdTheme>({ states: { idle: [42], working: 'x', thinking: null }, timings: { autoReturn: { error: 'soon' } } }));
    expect(odd.clips?.states).toEqual({});
    expect(validatePortraitManifest(odd)).toContain('clips has no states');
  });
});

describe('the clips block: fallbacks, options and the validator', () => {
  const set = manifestFromClawdTheme(theme).clips!;
  test('a state draws its own clip, else along its fallbacks, else idle', () => {
    expect(clipFor(set, 'working')?.file).toBe('assets/working.apng');
    expect(clipFor(set, 'sweeping')?.file).toBe('assets/working.apng');
    expect(clipFor(set, 'nonsense')?.file).toBe('assets/idle.apng');
  });
  test('one-shot lengths come from the theme; a one-shot that falls back to a loop is skipped', () => {
    expect(clipRigOptions(set).oneShotMs).toEqual({ waking: 2200, attention: 3200, notification: 2400, error: 3600 });
    const older = { states: { idle: set.states.idle!, working: set.states.working! }, fallbacks: { error: 'idle', notification: 'idle' } };
    expect(clipRigOptions(older).oneShotMs).toEqual({});
  });
  test('names a missing idle, a one-shot with no length, an absolute or escaping file, and a fallback loop', () => {
    const bad: PersonaPortraitManifest = {
      version: 1, id: 'bad', neutral: 'n.png', mouths: [],
      clips: {
        states: { waking: { file: 'w.apng', loop: false }, a: { file: 'https://elsewhere/a.apng', loop: true }, b: { file: '../b.apng', loop: true } },
        fallbacks: { x: 'y', y: 'x' },
      },
    };
    expect(validatePortraitManifest(bad)).toEqual([
      'clips has no idle state',
      'clip waking plays once but has no duration',
      'clip a file must be relative to the rig folder (https://elsewhere/a.apng)',
      'clip b file must be relative to the rig folder (../b.apng)',
      'fallback x loops',
      'fallback y loops',
    ]);
  });
});

describe('resolveClipState: the rig reducer with the manifest\'s lengths', () => {
  const m = VULPI_MANIFEST;
  test('v4 has no waking clip: a bind shows the idle loop at once', () => {
    const bound = resolveClipState(m, rest, initialRigClock, 0);
    expect(bound).toMatchObject({ state: 'idle', oneShotUntil: 0, clip: { file: 'assets/idle.apng', loop: true } });
  });
  test('the item\'s mapping: working tools → working, searching → thinking, approval → notification, success → attention, error → error', () => {
    const settled = resolveClipState(m, rest, resolveClipState(m, rest, initialRigClock, 0).clock, 5_000).clock;
    const at = (input: RigInput) => resolveClipState(m, input, settled, 6_000);
    expect(at({ phase: 'thinking', activity: 'testing', outcome: 'running' }).clip?.file).toBe('assets/working.apng');
    expect(at({ phase: 'thinking', activity: 'searching', outcome: 'running' }).clip?.file).toBe('assets/thinking.apng');
    expect(at({ phase: 'idle', activity: 'approval_wait', outcome: 'running' }).clip?.file).toBe('assets/notification.apng');
    expect(at({ phase: 'idle', activity: 'editing', outcome: 'success' }).clip?.file).toBe('assets/attention.apng');
    expect(at({ phase: 'idle', activity: 'editing', outcome: 'error' }).clip?.file).toBe('assets/error.apng');
    expect(at({ phase: 'speaking', activity: null, outcome: null }).clip?.file).toBe('assets/idle.apng');
  });
  test('a manifest with no clips block draws no clip', () => {
    const plain: PersonaPortraitManifest = { version: 1, id: 'p', neutral: 'n.png', mouths: [] };
    expect(resolveClipState(plain, rest, initialRigClock, 0)).toMatchObject({ state: 'idle', clip: null });
  });
  test('the next self-change: a one-shot\'s end, else the doze, else none', () => {
    const playing: RigClock = { ...initialRigClock, state: 'error', oneShot: 'error', oneShotUntil: 9_000 };
    expect(nextRigDeadline(playing, 300_000)).toBe(9_000);
    expect(nextRigDeadline({ ...initialRigClock, lastChangeAt: 1_000 }, 300_000)).toBe(301_000);
    expect(nextRigDeadline({ ...initialRigClock, state: 'working' }, 300_000)).toBe(0);
    expect(nextRigDeadline({ ...initialRigClock, state: 'sleeping', dozing: true }, 300_000)).toBe(0);
  });
});

describe('the rig union', () => {
  test('a reading feeds the rig its phase, activity and tool tone; a tone with no activity reads working', () => {
    expect(rigInputFor({ state: 'thinking', tool: 'running', activity: 'searching' })).toEqual({ phase: 'thinking', activity: 'searching', outcome: 'running' });
    expect(rigInputFor({ state: 'idle', tool: 'success' })).toEqual({ phase: 'idle', activity: 'working', outcome: 'success' });
    expect(rigInputFor({ state: 'idle' })).toEqual({ phase: 'idle', activity: null, outcome: null });
  });
  test('clip URLs join the folder and the relative file', () => {
    expect(clipUrl('http://127.0.0.1:8000/vulpi/', 'assets/idle.apng')).toBe('http://127.0.0.1:8000/vulpi/assets/idle.apng');
    expect(clipUrl('/rigs/vulpi', './assets/idle.apng')).toBe('/rigs/vulpi/assets/idle.apng');
  });
  test('the row a rig reports for the Admin: manifest id + kind', () => {
    expect(rigReport({ kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: '/x' }, 'working')).toEqual({ manifestId: 'vulpi v4', kind: 'clip', state: 'working', decode: null, decodeMs: null });
    expect(rigReport(PORTRAIT_RIG)).toEqual({ manifestId: null, kind: 'portrait', state: null, decode: null, decodeMs: null });
  });
});

describe('PortraitScreen mounts the union (portrait by default)', () => {
  const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png' };
  const reading: PortraitReading = { set: face, name: 'Vulpi', level: 0, active: false, state: 'idle' };
  test('with no rig it is today\'s portrait, unchanged', () => {
    const html = renderToStaticMarkup(<PortraitScreen reading={reading} role="support" tick={0} reducedMotion />);
    expect(html).toContain('src="base.png"');
    expect(html).not.toContain('data-rig');
  });
  test('a clip rig draws the clip station with the rig state; the face art is not drawn', () => {
    const rig: VigilRig = { kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: 'http://127.0.0.1:8000/vulpi' };
    const html = renderToStaticMarkup(<PortraitScreen reading={{ ...reading, rig, tool: 'running', activity: 'editing', state: 'thinking' }} role="support" tick={0} reducedMotion={false} />);
    expect(html).toContain('data-rig="clip"');
    expect(html).toContain('data-rig-state="working"');
    expect(html).toContain('data-rig-loop="true"');
    expect(html).not.toContain('base.png');
  });
  test('reduced motion draws a still canvas (the idle clip\'s first frame), never a playing clip', () => {
    const rig: VigilRig = { kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: '/vulpi' };
    const html = renderToStaticMarkup(<PortraitScreen reading={{ ...reading, rig }} role="support" tick={0} reducedMotion />);
    expect(html).toContain('<canvas class="portraitArt rigClip rigClipStill" width="320" height="320"');
    expect(html).not.toContain('<img');
  });
});

describe('loading a rig folder (?clips=)', () => {
  test('takes an http(s) URL or a same-origin path, refuses anything else', () => {
    expect(clipsFolderParam('?clips=http://127.0.0.1:8000/vulpi/', 'http://localhost:5173')).toBe('http://127.0.0.1:8000/vulpi');
    expect(clipsFolderParam('?clips=/rigs/vulpi', 'http://localhost:5173')).toBe('http://localhost:5173/rigs/vulpi');
    expect(clipsFolderParam('?clips=javascript:alert(1)', 'http://localhost:5173')).toBeNull();
    expect(clipsFolderParam('?frame=restored', 'http://localhost:5173')).toBeNull();
  });
  test('reads the folder\'s theme.json; falls back to the committed v4 table when it cannot', async () => {
    const asked: string[] = [];
    const ok = testDouble<typeof fetch>(async (url: string) => { asked.push(url); return new Response(JSON.stringify(theme)); });
    const loaded = await loadClipRig('http://h/vulpi', ok);
    expect(asked).toEqual(['http://h/vulpi/theme.json', 'http://h/vulpi/vulpine-webp.json']);
    expect(loaded.rig.pictures).toBeUndefined();
    expect(loaded).toMatchObject({ source: 'theme', problems: [], rig: { kind: 'clip', baseUrl: 'http://h/vulpi', manifest: { id: 'vulpi' } } });
    const missing = testDouble<typeof fetch>(async () => new Response('', { status: 404 }));
    expect(await loadClipRig('http://h/vulpi', missing)).toMatchObject({ source: 'committed', problems: [], rig: { manifest: VULPI_MANIFEST } });
    const down = testDouble<typeof fetch>(async () => { throw new Error('offline'); });
    expect((await loadClipRig('http://h/vulpi', down)).source).toBe('committed');

    let htmlCanceled = false;
    const htmlFallback = testDouble<typeof fetch>(async () => new Response(
      new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([60, 104, 116, 109, 108, 62])); }, cancel() { htmlCanceled = true; } }),
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
    ));
    expect((await loadClipRig('http://h/vulpi', htmlFallback)).source).toBe('committed');
    expect(htmlCanceled).toBe(true);

    let bigCanceled = false;
    const oversized = testDouble<typeof fetch>(async () => new Response(
      new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([123, 125])); }, cancel() { bigCanceled = true; } }),
      { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(2 * 1024 * 1024) } },
    ));
    expect((await loadClipRig('http://h/vulpi', oversized)).source).toBe('committed');
    expect(bigCanceled).toBe(true);
  });

  test('hardens multi-encoded/credentialed/protocol-relative URLs, streaming bounds, hostile getters, and note display', async () => {
    const calls: string[] = [];
    const spyFetch = testDouble<typeof fetch>(async (url: string) => {
      calls.push(url);
      return new Response('', { status: 500 });
    });
    const adversarial = [
      '//evil.test/clips',
      '%2f%2fevil.test/clips',
      'http:evil',
      'https:///evil',
      'https://user:pass@vigil.test/clips',
      '/clips/%25252e%25252e/secret',
      'javascript%253aalert(1)',
      '/clips/%2500null',
      '/clips/%25e2%2580%25aebidi',
      '/clips/\u2028line',
    ];
    for (const bad of adversarial) {
      expect(sanitizeAssetUrlParam(bad, 'https://vigil.test')).toBeNull();
      expect(clipsFolderParam(`?clips=${encodeURIComponent(bad)}`, 'https://vigil.test')).toBeNull();
      expect((await loadClipRig(bad, spyFetch)).problems).toEqual(['invalid clip rig baseUrl']);
      expect((await loadVigilClipRig(bad, spyFetch)).rig).toBeNull();
    }
    expect(calls).toEqual([]);
    expect(sanitizeAssetUrlParam(testDouble<string>(123), 'https://vigil.test')).toBeNull();
    expect(clipsFolderParam(testDouble<string>(null), 'https://vigil.test')).toBeNull();
    expect(roamAfterParam('?roamAfter=10\u2028')).toBeNull();

    const baseRig = { kind: 'clip' as const, manifest: VULPI_MANIFEST, baseUrl: '/clips' };
    expect(Object.is(withRoamAfter(baseRig, -0).manifest.clips?.roamAfterMs, 0)).toBe(true);
    expect(withRoamAfter(baseRig, Number.NaN).manifest.clips?.roamAfterMs).toBe(0);
    expect(withRoamAfter(baseRig, 9_999_999).manifest.clips?.roamAfterMs).toBe(3_600_000);
    const throwingRig = Object.defineProperty({ kind: 'clip' as const, baseUrl: '/clips' }, 'manifest', {
      enumerable: true,
      get() { throw new Error('hostile'); },
    });
    expect(withRoamAfter(testDouble<typeof baseRig>(throwingRig), 1000)).toBe(testDouble<typeof baseRig>(throwingRig));

    const hostileStates = Object.defineProperty({ idle: { file: 'assets/idle.apng', loop: true }, empty: { file: '', loop: true } }, 'boom', {
      enumerable: true,
      get() { throw new Error('hostile'); },
    });
    expect(manifestClipFiles({ ...VULPI_MANIFEST, clips: { states: hostileStates } })).toEqual(['assets/idle.apng']);

    let streamedCancel = false;
    const chunkedOverLimit = testDouble<typeof fetch>(async () => new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array(600 * 1024));
          c.enqueue(new Uint8Array(600 * 1024));
        },
        cancel() { streamedCancel = true; },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    expect((await loadClipRig('http://h/vulpi', chunkedOverLimit)).source).toBe('committed');
    expect(streamedCancel).toBe(true);

    let headCanceled = false;
    const xhtmlHead = testDouble<typeof fetch>(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'HEAD') {
        return new Response(
          new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1])); }, cancel() { headCanceled = true; } }),
          { status: 200, headers: { 'content-type': ' Application/XHTML+XML; charset=utf-8' } },
        );
      }
      return new Response('', { status: 404 });
    });
    expect((await loadVigilClipRig('http://h/vulpi', xhtmlHead)).rig).toBeNull();
    expect(headCanceled).toBe(true);

    const dirtyThemeFetch = testDouble<typeof fetch>(async (url: string) => (
      url.endsWith('theme.json')
        ? new Response(JSON.stringify({ ...theme, name: 'vulpi\u2028spoof' }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('', { status: 404 })
    ));
    const dirtyLoaded = await loadVigilClipRig('http://h/vulpi', dirtyThemeFetch);
    expect(dirtyLoaded.note).toBe('clip rig clip-rig from its theme.json');
  });

  test('PortraitScreen and ClipPortrait emit zero NaN CSS or timer delays under degraded performance.now()', async () => {
    const dom = await installDom('http://127.0.0.1:5173/');
    const origPerfNow = performance.now.bind(performance);
    const origSetTimeout = dom.window.setTimeout.bind(dom.window);
    const delays: number[] = [];
    dom.window.setTimeout = testDouble<typeof dom.window.setTimeout>((fn: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      return origSetTimeout(fn, ms);
    });
    performance.now = () => Number.NaN;
    try {
      const clipReading: PortraitReading = {
        set: { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png' },
        name: 'Vulpi',
        level: 0.3,
        active: true,
        state: 'idle',
        rig: { kind: 'clip', manifest: manifestFromClawdTheme(themeV4), baseUrl: 'http://h/vulpi' },
      };
      const staticHtml = renderToStaticMarkup(createElement(PortraitScreen, { reading: clipReading, role: 'support', tick: 0, reducedMotion: false }));
      expect(staticHtml).not.toContain('NaN');
      const m1 = await dom.render(createElement(PortraitScreen, { reading: clipReading, role: 'support', tick: 0, reducedMotion: false }));
      await waitFor(() => m1.host.querySelector('[data-rig="clip"]') !== null, 1000, 'clip rig mounted');
      expect(m1.host.innerHTML).not.toContain('NaN');
      m1.unmount();

      const faceReading: PortraitReading = {
        set: { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png' },
        name: 'Vigil',
        level: 0.5,
        active: true,
        state: 'speaking',
      };
      const m2 = await dom.render(createElement(PortraitScreen, { reading: faceReading, role: 'support', tick: 0, reducedMotion: false }));
      await waitFor(() => m2.host.querySelector('.portraitArt') !== null, 1000, 'portrait mounted');
      expect(m2.host.innerHTML).not.toContain('NaN');
      m2.unmount();

      for (const delay of delays) {
        expect(Number.isFinite(delay) && delay >= 0).toBe(true);
      }
    } finally {
      performance.now = origPerfNow;
      dom.window.setTimeout = origSetTimeout;
      await dom.uninstall();
    }
  });
});
