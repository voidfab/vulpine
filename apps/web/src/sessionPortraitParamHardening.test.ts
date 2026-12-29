/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { installDom, waitFor } from '../tests/dom/harness';
import { live2dPlan, loadExpressionDefs, loadLive2DPlan, NO_LIVE2D_MODEL, type Live2DFetch } from './live2d/modelFiles';
import { live2dIndex, live2dServe, servedFile } from './live2d/serve';
import { useLive2DRig } from './live2d/useLive2DRig';
import { AtlasPortrait, atlasCellStyle } from './portrait/AtlasPortrait';
import { ClipPortrait, pictureBlob, prefetchUrls } from './portrait/ClipPortrait';
import { clipsFolderParam, loadClipRig, loadVigilClipRig, roamAfterParam } from './portrait/clipRigLoad';
import { faceAt, faceFor } from './portrait/faceFrames';
import {
  manifestFromClawdTheme,
  resolveAvatarRenderPlan,
  resolveCell,
  validatePortraitManifest,
  type ClipSet,
  type PersonaPortraitManifest,
  type PortraitAtlas,
} from './portrait/manifest';
import { personaPortraits } from './portrait/personaPortraits';
import { effectOf, live2dModelParam, portraitKindOf, portraitSetting } from './portrait/portraitSetting';
import { clipFiles, clipUrl } from './portrait/rig';
import { hasUnsafeControlOrInvisible as clientHasUnsafeControlOrInvisible } from '@voidfab/vulpine-voice-client/textBoundary';
import { folderFile, hasUnsafeControlOrInvisible, parseWebpSidecar, WEBP_SIDECAR_SCHEMA } from './portrait/webpSidecar';
import { observeParam } from './session/observeSession';
import { roomLabel, roomParam } from './session/sessionChoices';

const ORIGIN = 'https://vigil.test';

const UNSAFE_CHARS = [
  '\u0000',
  '\u0009',
  '\u000a',
  '\u000d',
  '\u001f',
  '\u007f',
  '\u0080',
  '\u0085',
  '\u009f',
  '\u061c',
  '\u200b',
  '\u200c',
  '\u200d',
  '\u200e',
  '\u200f',
  '\u202a',
  '\u202e',
  '\u2066',
  '\u2069',
  '\ufeff',
] as const;

describe('observeParam hardening', () => {
  test('preserves valid switches and ids', () => {
    expect(observeParam('')).toBeNull();
    expect(observeParam('?observe')).toBe(true);
    expect(observeParam('?observe=')).toBe(true);
    expect(observeParam('?observe=sess-1')).toBe('sess-1');
    const maxId = 'a'.repeat(64);
    expect(observeParam(`?observe=${maxId}`)).toBe(maxId);
    expect(observeParam(`?observe=${'a'.repeat(65)}`)).toBeNull();
  });

  test('rejects C0/C1 controls, bidi overrides, and zero-width/BOM characters', () => {
    expect(clientHasUnsafeControlOrInvisible).toBe(hasUnsafeControlOrInvisible);
    for (const ch of UNSAFE_CHARS) {
      expect(observeParam(`?observe=${encodeURIComponent(`${ch}sess-1`)}`)).toBeNull();
      expect(observeParam(`?observe=${encodeURIComponent(`sess${ch}1`)}`)).toBeNull();
      expect(observeParam(`?observe=${encodeURIComponent(`sess-1${ch}`)}`)).toBeNull();
    }
  });
});

describe('roomLabel and roomParam hardening', () => {
  test('preserves valid labels and empty default', () => {
    expect(roomLabel('')).toBe('');
    expect(roomLabel('   ')).toBe('');
    expect(roomLabel(' Living Room ')).toBe('living-room');
    expect(roomLabel('a'.repeat(40))).toBe('a'.repeat(40));
    expect(roomLabel('a'.repeat(41))).toBeNull();
    expect(roomParam('?room=')).toBe('');
    expect(roomParam('?room=Kitchen')).toBe('kitchen');
  });

  test('fails closed on C0/C1 controls (including CR/LF/TAB), bidi overrides, and zero-width/BOM', () => {
    for (const ch of UNSAFE_CHARS) {
      expect(roomLabel(`living${ch}room`)).toBeNull();
      expect(roomLabel(`${ch}kitchen`)).toBeNull();
      expect(roomLabel(`kitchen${ch}`)).toBeNull();
      expect(roomLabel(ch)).toBeNull();
      expect(roomParam(`?room=${encodeURIComponent(`living${ch}room`)}`)).toBeNull();
      expect(roomParam(`?room=${encodeURIComponent(`${ch}kitchen`)}`)).toBeNull();
    }
    expect(roomLabel('living\u00a0room')).toBeNull();
    expect(roomParam('?room=living%C2%A0room')).toBeNull();
  });
});

describe('roamAfterParam hardening', () => {
  test('preserves valid finite non-negative bounds', () => {
    expect(roamAfterParam('?roamAfter=0')).toBe(0);
    expect(roamAfterParam('?roamAfter=5')).toBe(5000);
    expect(roamAfterParam('?roamAfter=1.5')).toBe(1500);
    expect(roamAfterParam('?roamAfter=3600')).toBe(3_600_000);
  });

  test('rejects C0/C1/bidi/zero-width/BOM, non-numeric garbage, and out-of-range values', () => {
    for (const ch of UNSAFE_CHARS) {
      expect(roamAfterParam(`?roamAfter=${encodeURIComponent(`${ch}1000`)}`)).toBeNull();
      expect(roamAfterParam(`?roamAfter=${encodeURIComponent(`10${ch}0`)}`)).toBeNull();
      expect(roamAfterParam(`?roamAfter=${encodeURIComponent(`1000${ch}`)}`)).toBeNull();
    }
    for (const bad of ['', ' ', '-0', '-1', '3600.01', '3601', 'Infinity', 'NaN', '0x10', '0b10', '0o10', '1e2', '10ms', '\u00a010']) {
      expect(roamAfterParam(`?roamAfter=${encodeURIComponent(bad)}`)).toBeNull();
    }
  });
});

describe('clipsFolderParam, live2dModelParam, and portraitSetting hardening', () => {
  test('preserves valid relative, same-origin, and explicit http(s) URLs up to 256 chars', () => {
    const exact256 = `/${'a'.repeat(255)}`;
    expect(clipsFolderParam('?clips=/rigs/vulpi', ORIGIN)).toBe(`${ORIGIN}/rigs/vulpi`);
    expect(clipsFolderParam('?clips=rigs/vulpi', ORIGIN)).toBe(`${ORIGIN}/rigs/vulpi`);
    expect(clipsFolderParam('?clips=./rigs/vulpi', ORIGIN)).toBe(`${ORIGIN}/rigs/vulpi`);
    expect(clipsFolderParam('?clips=http://127.0.0.1:8000/vulpi/', ORIGIN)).toBe('http://127.0.0.1:8000/vulpi');
    expect(clipsFolderParam(`?clips=${exact256}`, ORIGIN)).toBe(`${ORIGIN}${exact256}`);

    expect(live2dModelParam('?live2d=/m/fox.model3.json', ORIGIN)).toBe(`${ORIGIN}/m/fox.model3.json`);
    expect(live2dModelParam('?live2d=https://cdn.example.test/models/fox.model3.json', ORIGIN)).toBe(
      'https://cdn.example.test/models/fox.model3.json',
    );
    expect(live2dModelParam(`?live2d=${exact256}`, ORIGIN)).toBe(`${ORIGIN}${exact256}`);
  });

  test('rejects >256 chars, control/bidi/zero-width chars, backslashes, traversal, and dangerous schemes', () => {
    const tooLong = `/${'a'.repeat(256)}`;
    const adversarial = [
      tooLong,
      ...UNSAFE_CHARS.map((ch) => `${ch}/clips`),
      ...UNSAFE_CHARS.map((ch) => `/clips${ch}`),
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      '\\evil.test\\clips',
      '/clips\\secret',
      'http://127.0.0.1:8000\\vulpi',
      '../secret',
      '/clips/../secret',
      'http://127.0.0.1:8000/a/../b',
      '/clips/%2e%2e/secret',
      '/clips/%2E%2E/secret',
      '/clips/.%2e/secret',
      '/clips/%5csecret',
      '/clips/%5Csecret',
      '/clips/%252e%252e/secret',
      '/clips/%255csecret',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>1</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://vigil.test/id',
    ];
    for (const raw of adversarial) {
      expect(clipsFolderParam(`?clips=${encodeURIComponent(raw)}`, ORIGIN)).toBeNull();
      expect(live2dModelParam(`?live2d=${encodeURIComponent(raw)}`, ORIGIN)).toBeNull();
    }
  });

  test('portraitSetting, portraitKindOf, and effectOf fail closed on poisoned inputs', () => {
    expect(portraitSetting({ env: {}, search: '?portrait=live2d&live2d=../secret', origin: ORIGIN })).toEqual({
      kind: 'live2d',
      model: '',
    });
    expect(portraitSetting({ env: {}, search: '?portrait=live2d&live2d=javascript:alert(1)', origin: ORIGIN })).toEqual({
      kind: 'live2d',
      model: '',
    });
    expect(
      portraitSetting({ env: {}, search: '', origin: ORIGIN, stored: { kind: 'clip', folder: '\ufeff/clips' } }),
    ).toEqual({ kind: 'portrait' });
    expect(
      portraitSetting({ env: {}, search: '', origin: ORIGIN, stored: { kind: 'live2d', model: '\ufeff/live2d' } }),
    ).toEqual({ kind: 'live2d', model: '' });
    expect(portraitKindOf('\ufeffclip')).toBeUndefined();
    expect(effectOf('\nascii')).toBeUndefined();
    expect(
      portraitSetting({
        env: {},
        search: '',
        origin: ORIGIN,
        stored: { kind: Object.create(null), folder: Object.create(null), model: Object.create(null) },
      }),
    ).toEqual({ kind: 'portrait' });
  });
});

describe('loadClipRig and loadVigilClipRig baseUrl fetch-boundary hardening', () => {
  test('fails closed with 0 fetch() calls on poisoned baseUrl inputs', async () => {
    const calls: string[] = [];
    const spyFetch: typeof fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response('', { status: 500 });
      },
      { preconnect: () => {} },
    );
    const poisoned = [
      '',
      '   ',
      `/${'a'.repeat(256)}`,
      '../evil',
      '/clips/../secret',
      'https://ok/%2e%2e/secret',
      'https://ok/%252e%252e/secret',
      '/clips\\secret',
      '/clips/%5csecret',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>1</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://vigil.test/id',
      'http:evil',
      'https:evil',
      '/clips?v=1',
      '/clips?',
      '/clips#frag',
      '/clips#',
      'https://vigil.test/clips?token=abc',
      'https://vigil.test/clips#top',
      '/clips%3fv=1',
      '/clips%23frag',
      '/clips%253fv=1',
      '/clips%2523frag',
      '/clips/\u202efox',
      ...UNSAFE_CHARS.map((ch) => `/clips/${ch}fox`),
    ];
    for (const bad of poisoned) {
      const direct = await loadClipRig(bad, spyFetch);
      expect(direct.problems.length).toBeGreaterThan(0);
      expect(direct.rig.baseUrl).toBe('');
      const vigil = await loadVigilClipRig(bad, spyFetch);
      expect(vigil.rig).toBeNull();
      expect(vigil.note).toContain('clip rig refused:');
    }
    for (const qf of ['/clips?v=1', '/clips?', '/clips#frag', '/clips#', 'https://vigil.test/clips?v=1', 'https://vigil.test/clips#frag', '/clips%3fv=1', '/clips%23frag']) {
      expect(clipsFolderParam(`?clips=${encodeURIComponent(qf)}`, ORIGIN)).toBeNull();
    }
    expect(calls).toEqual([]);
  });

  test('preserves valid relative, same-origin, and http(s) baseUrl fetch behavior', async () => {
    const theme = JSON.stringify({
      name: 'vulpi',
      viewBox: { width: 320, height: 320 },
      states: { idle: ['idle.apng'] },
    });
    for (const [input, expectedBase] of [
      ['/clips', '/clips'],
      ['/clips/', '/clips'],
      ['rigs/vulpi', 'rigs/vulpi'],
      ['./rigs/vulpi/', './rigs/vulpi'],
      ['https://vigil.test/clips/', 'https://vigil.test/clips'],
      ['http://127.0.0.1:8000/vulpi', 'http://127.0.0.1:8000/vulpi'],
    ] as const) {
      const asked: string[] = [];
      const mockFetch: typeof fetch = Object.assign(
        async (url: RequestInfo | URL) => {
          const href = String(url);
          asked.push(href);
          if (href === `${expectedBase}/theme.json`) {
            return new Response(theme, { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response('', { status: 404 });
        },
        { preconnect: () => {} },
      );
      const direct = await loadClipRig(input, mockFetch);
      expect(direct.source).toBe('theme');
      expect(direct.problems).toEqual([]);
      expect(direct.rig.baseUrl).toBe(expectedBase);
      expect(asked).toEqual([`${expectedBase}/theme.json`, `${expectedBase}/vulpine-webp.json`]);

      asked.length = 0;
      const vigil = await loadVigilClipRig(input, mockFetch);
      expect(vigil.rig).toMatchObject({ kind: 'clip', baseUrl: expectedBase, manifest: { id: 'vulpi' } });
      expect(vigil.note).toContain('theme.json');
      expect(asked).toEqual([`${expectedBase}/theme.json`, `${expectedBase}/vulpine-webp.json`]);
    }
  });
});

describe('clipUrl and clipFiles hardening', () => {
  test('preserves valid baseUrl and relative file joins including WebP sidecars', () => {
    expect(clipUrl('http://127.0.0.1:8000/vulpi/', 'assets/idle.apng')).toBe('http://127.0.0.1:8000/vulpi/assets/idle.apng');
    expect(clipUrl('/rigs/vulpi', './assets/idle.apng')).toBe('/rigs/vulpi/assets/idle.apng');
    expect(clipUrl('/', 'theme.json')).toBe('/theme.json');
    expect(clipUrl('rigs/vulpi/', 'assets/sub/idle.apng')).toBe('rigs/vulpi/assets/sub/idle.apng');
    expect(clipUrl('/@fs/checkout/art/vulpi-v4', 'assets/idle.apng')).toBe('/@fs/checkout/art/vulpi-v4/assets/idle.apng');
    expect(
      clipFiles({ baseUrl: 'http://rig.test/v4/', pictures: { 'assets/idle.apng': 'assets/idle.q80.webp' } }, 'assets/idle.apng'),
    ).toEqual({
      picture: 'http://rig.test/v4/assets/idle.q80.webp',
      decode: 'http://rig.test/v4/assets/idle.apng',
    });
    expect(clipFiles({ baseUrl: 'https://vigil.test/clips', pictures: {} }, 'toString')).toEqual({
      picture: 'https://vigil.test/clips/toString',
      decode: 'https://vigil.test/clips/toString',
    });
  });

  test('fails closed on poisoned baseUrl inputs in clipUrl and clipFiles', () => {
    const poisonedBases = [
      '',
      '   ',
      `/${'a'.repeat(256)}`,
      '../evil',
      '/clips/../secret',
      'https://ok/%2e%2e/secret',
      'https://ok/%252e%252e/secret',
      '/clips\\secret',
      '/clips/%5csecret',
      '/clips/%255csecret',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'javascript%3aalert(1)',
      'data:text/html,<script>1</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://vigil.test/id',
      'http:evil',
      'https:evil',
      'http://',
      '//evil.test/clips',
      '/clips?v=1',
      '/clips?',
      '/clips#frag',
      '/clips#',
      'https://vigil.test/clips?x=1',
      'https://vigil.test/clips#frag',
      '/clips%3fv=1',
      '/clips%23frag',
      '/clips%253fv=1',
      '/clips%2523frag',
      '/clips/%00fox',
      '/clips/%0afox',
      '/clips/%e2%80%aefox',
      '/clips/%ef%bb%bffox',
      ...UNSAFE_CHARS.map((ch) => `/clips/${ch}fox`),
    ];
    for (const badBase of poisonedBases) {
      expect(clipUrl(badBase, 'assets/idle.apng')).toBe('');
      expect(
        clipFiles({ baseUrl: badBase, pictures: { 'assets/idle.apng': 'assets/idle.q80.webp' } }, 'assets/idle.apng'),
      ).toEqual({ picture: '', decode: '' });
    }
  });

  test('fails closed on poisoned file segments and skips poisoned sidecar pictures', () => {
    const poisonedFiles = [
      '',
      '   ',
      `assets/${'a'.repeat(250)}.apng`,
      '.',
      './',
      '..',
      '../secret.apng',
      'assets/../secret.apng',
      './../secret.apng',
      '%2e%2e/secret.apng',
      '%2E%2E/secret.apng',
      '%252e%252e/secret.apng',
      'assets/.%2e/secret.apng',
      'assets\\idle.apng',
      '\\evil\\idle.apng',
      'assets/%5cidle.apng',
      'assets/%255cidle.apng',
      'assets%2fidle.apng',
      'assets%252fidle.apng',
      '/etc/passwd',
      '//evil.test/idle.apng',
      './/evil.test/idle.apng',
      'assets/',
      'assets//idle.apng',
      'assets/./idle.apng',
      'javascript:alert(1)',
      './javascript:alert(1)',
      'javascript%3aalert(1)',
      'data:image/png;base64,abc',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'https://evil.test/idle.apng',
      'assets/idle.apng?v=1',
      'assets/idle.apng?',
      'assets/idle.apng#frag',
      'assets/idle.apng#',
      'assets/idle.apng%3fv=1',
      'assets/idle.apng%23frag',
      'assets/idle.apng%253fv=1',
      'assets/idle.apng%2523frag',
      'assets/%00idle.apng',
      'assets/%0aidle.apng',
      'assets/%e2%80%aeidle.apng',
      'assets/%ef%bb%bfidle.apng',
      ...UNSAFE_CHARS.map((ch) => `assets/${ch}idle.apng`),
    ];
    for (const badFile of poisonedFiles) {
      expect(clipUrl('/clips', badFile)).toBe('');
      expect(
        clipFiles({ baseUrl: '/clips', pictures: { [badFile]: 'assets/idle.q80.webp' } }, badFile),
      ).toEqual({ picture: '', decode: '' });
      expect(
        clipFiles({ baseUrl: '/clips', pictures: { 'assets/idle.apng': badFile } }, 'assets/idle.apng'),
      ).toEqual({ picture: '/clips/assets/idle.apng', decode: '/clips/assets/idle.apng' });
    }
  });
});

describe('ClipPortrait empty-URL self-page fetch guards', () => {
  const sampleClips: ClipSet = {
    states: {
      idle: { file: 'assets/idle.apng', loop: true },
      thinking: { file: 'assets/thinking.apng', loop: true },
      notification: { file: 'assets/notification.apng', loop: false, durationMs: 2400 },
    },
  };

  test('prefetchUrls filters out fail-closed empty URLs from poisoned baseUrl or clip files', () => {
    expect(prefetchUrls(sampleClips, '/clips', 'idle')).toEqual([
      '/clips/assets/notification.apng',
      '/clips/assets/thinking.apng',
    ]);
    expect(prefetchUrls(sampleClips, 'javascript:alert(1)', 'idle')).toEqual([]);
    expect(prefetchUrls(sampleClips, '../evil', 'idle')).toEqual([]);
    const mixedSet: ClipSet = {
      states: {
        idle: { file: 'assets/idle.apng', loop: true },
        thinking: { file: '../secret.apng', loop: true },
        notification: { file: 'assets/notification.apng', loop: false, durationMs: 2400 },
      },
    };
    expect(prefetchUrls(mixedSet, '/clips', 'idle')).toEqual(['/clips/assets/notification.apng']);
  });

  test('pictureBlob skips empty picture/decode URLs with zero load calls on empty pairs', async () => {
    const called: string[] = [];
    const spyLoad = async (url: string) => {
      called.push(url);
      return null;
    };
    expect(await pictureBlob({ picture: '', decode: '' }, spyLoad)).toEqual({ url: '', blob: null });
    expect(called).toEqual([]);
    expect(await pictureBlob({ picture: '/clips/a.webp', decode: '' }, spyLoad)).toEqual({ url: '/clips/a.webp', blob: null });
    expect(called).toEqual(['/clips/a.webp']);
    called.length = 0;
    expect(await pictureBlob({ picture: '', decode: '/clips/a.apng' }, spyLoad)).toEqual({ url: '/clips/a.apng', blob: null });
    expect(called).toEqual(['/clips/a.apng']);
  });

  test('ClipStill and usePrefetch make zero fetch() calls when baseUrl fails closed', async () => {
    const dom = await installDom();
    const realFetch = globalThis.fetch;
    const realRic: unknown = Reflect.get(globalThis, 'requestIdleCallback');
    const realCancelRic: unknown = Reflect.get(globalThis, 'cancelIdleCallback');
    const fetched: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        fetched.push(String(input));
        return new Response('', { status: 404 });
      },
      { preconnect: () => {} },
    );
    Reflect.set(globalThis, 'requestIdleCallback', (cb: () => void) => {
      cb();
      return 1;
    });
    Reflect.set(globalThis, 'cancelIdleCallback', () => {});
    try {
      const poisonedManifest: PersonaPortraitManifest = {
        version: 1,
        id: 'vulpi',
        canvas: { w: 320, h: 320 },
        neutral: 'assets/idle.apng',
        mouths: [],
        clips: sampleClips,
      };
      const poisonedRig = { kind: 'clip' as const, manifest: poisonedManifest, baseUrl: 'javascript:alert(1)' };
      const stillPage = await dom.render(
        createElement(ClipPortrait, {
          rig: poisonedRig,
          reading: { state: 'idle' },
          reducedMotion: true,
        }),
      );
      await waitFor(() => Boolean(stillPage.host.querySelector('canvas.rigClipStill')), 1000, 'still canvas');
      await Promise.resolve();
      stillPage.unmount();

      const livePage = await dom.render(
        createElement(ClipPortrait, {
          rig: poisonedRig,
          reading: { state: 'idle' },
          reducedMotion: false,
          decodeFrames: true,
        }),
      );
      await waitFor(() => Boolean(livePage.host.querySelector('[data-rig="clip"]')), 1000, 'live clip');
      await Promise.resolve();
      livePage.unmount();

      expect(fetched).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
      Reflect.set(globalThis, 'requestIdleCallback', realRic);
      Reflect.set(globalThis, 'cancelIdleCallback', realCancelRic);
      await dom.uninstall();
    }
  });
});

describe('AtlasPortrait empty-URL fail-closed CSS guard', () => {
  const sampleAtlas: PortraitAtlas = {
    sheet: 'fox-atlas.png',
    frameWidth: 64,
    frameHeight: 64,
    columns: 4,
    rows: 2,
    neutral: { row: 0, col: 0 },
    states: { idle: { row: 0, frames: 2, durationMs: 400 } },
  };

  test('atlasCellStyle omits backgroundImage when sheetUrl is empty or whitespace-only', () => {
    const valid = atlasCellStyle(sampleAtlas, '/atlas/fox-atlas.png', 0, 1);
    expect(valid.backgroundImage).toBe('url("/atlas/fox-atlas.png")');
    for (const empty of ['', '   ']) {
      const style = atlasCellStyle(sampleAtlas, empty, 0, 1);
      expect('backgroundImage' in style).toBe(false);
      expect(style.backgroundImage).toBeUndefined();
      expect(style.backgroundRepeat).toBe('no-repeat');
      expect(style.backgroundSize).toBe('400% 200%');
    }
  });

  test('atlasCellStyle omits backgroundImage on CSS url() delimiters, backslashes, newlines, and control/bidi chars', () => {
    const poisonedSheetUrls = [
      '/atlas/fox"atlas.png',
      "/atlas/fox'atlas.png",
      '/atlas/fox(atlas).png',
      '/atlas/fox)atlas.png',
      '/atlas/fox\\atlas.png',
      '/atlas/fox.png");background:red;url("x',
      '/atlas/fox\natlas.png',
      '/atlas/fox\ratlas.png',
      '/atlas/fox\u2028atlas.png',
      '/atlas/fox\u2029atlas.png',
      ...UNSAFE_CHARS.map((ch) => `/atlas/${ch}fox.png`),
    ];
    for (const bad of poisonedSheetUrls) {
      const style = atlasCellStyle(sampleAtlas, bad, 0, 1);
      expect('backgroundImage' in style).toBe(false);
      expect(style.backgroundImage).toBeUndefined();
      expect(style.backgroundRepeat).toBe('no-repeat');
      expect(style.backgroundSize).toBe('400% 200%');
    }
  });

  test('AtlasPortrait omits background-image when baseUrl or atlas.sheet fails closed', () => {
    const idleLife = { gaze: { x: 0, y: 0 }, blink: 0, breath: 0, sway: 0, moodWeight: 0, beat: null };
    const manifest: PersonaPortraitManifest = {
      version: 1,
      id: 'codex-fox',
      neutral: 'fox-atlas.png',
      mouths: [],
      atlas: sampleAtlas,
    };
    const badBaseHtml = renderToStaticMarkup(
      createElement(AtlasPortrait, {
        rig: { kind: 'atlas', manifest, baseUrl: 'javascript:alert(1)' },
        reading: { state: 'idle' },
        life: idleLife,
        reducedMotion: false,
      }),
    );
    expect(badBaseHtml).not.toContain('background-image');
    expect(badBaseHtml).not.toContain('url(');

    const badSheetHtml = renderToStaticMarkup(
      createElement(AtlasPortrait, {
        rig: { kind: 'atlas', manifest: { ...manifest, atlas: { ...sampleAtlas, sheet: '../secret.png' } }, baseUrl: '/atlas' },
        reading: { state: 'idle' },
        life: idleLife,
        reducedMotion: false,
      }),
    );
    expect(badSheetHtml).not.toContain('background-image');
    expect(badSheetHtml).not.toContain('url(');
  });
});

describe('manifest.ts and webpSidecar.ts parse-time relative path hardening', () => {
  const sha = 'a'.repeat(64);
  const poisonedRelativePaths = [
    ...UNSAFE_CHARS.map((ch) => `assets/${ch}idle.webp`),
    'assets/idle.webp?v=1',
    'assets/idle.webp#frag',
    'assets/idle.webp%3fv=1',
    'assets/idle.webp%23frag',
    'assets/idle.webp%253fv=1',
    'assets/idle.webp%2523frag',
    '%252e%252e/secret.webp',
    'assets/%252e%252e/secret.webp',
    'assets%252fidle.webp',
    'assets/%255cidle.webp',
    'assets/%00idle.webp',
    'assets/%c2%80idle.webp',
    'assets/%c2%9fidle.webp',
    'assets/%e2%80%aeidle.webp',
    'assets/%ef%bb%bfidle.webp',
    'javascript%3aalert(1).webp',
    './javascript:alert(1).webp',
  ];

  test('validatePortraitManifest rejects C1/bidi/zero-width, query/fragment, and double-encoded paths on clips and atlas sheets', () => {
    const validManifest: PersonaPortraitManifest = {
      version: 1,
      id: 'vulpi',
      neutral: 'assets/idle.apng',
      mouths: [],
      clips: { states: { idle: { file: 'assets/idle.apng', loop: true } } },
      atlas: {
        sheet: 'assets/fox-atlas.png',
        frameWidth: 64,
        frameHeight: 64,
        columns: 2,
        rows: 2,
        neutral: { row: 0, col: 0 },
        states: { idle: { row: 0, frames: 1, durationMs: 100 } },
      },
    };
    expect(validatePortraitManifest(validManifest)).toEqual([]);

    for (const bad of poisonedRelativePaths) {
      const clipProblems = validatePortraitManifest({
        ...validManifest,
        atlas: undefined,
        clips: { states: { idle: { file: bad, loop: true } } },
      });
      expect(clipProblems.some((p) => p.includes('must be relative to the rig folder'))).toBe(true);

      const atlasProblems = validatePortraitManifest({
        ...validManifest,
        clips: undefined,
        atlas: { ...validManifest.atlas!, sheet: bad },
      });
      expect(atlasProblems.some((p) => p.includes('atlas sheet must be relative to the rig folder'))).toBe(true);
    }
  });

  test('folderFile and parseWebpSidecar reject C1/bidi/zero-width, query/fragment, and double-encoded paths', () => {
    expect(folderFile('assets/idle.q80.webp')).toBe(true);
    for (const bad of poisonedRelativePaths) {
      expect(folderFile(bad)).toBe(false);
      const parsed = parseWebpSidecar({
        schema: WEBP_SIDECAR_SCHEMA,
        clips: [
          {
            apng: { name: 'assets/idle.apng', bytes: 1000, sha256: sha, frames: 10, durationMs: 1000 },
            webp: { name: bad, bytes: 200, frames: 10, durationMs: 1000 },
            encoders: { ffmpeg: '8.1.2', img2webp: '1.6.0' },
            quality: 80,
          },
        ],
      });
      expect(parsed?.clips).toEqual([]);
    }
  });

  test('validatePortraitManifest enforces isUnsafeRelativePath on neutral, moods, mouths, blink, and axes.cells', () => {
    const validRich: PersonaPortraitManifest = {
      version: 1,
      id: 'colonel',
      neutral: 'neutral.png',
      moods: { tender: { idle: 'tender.png', talk: 'tender-talk.png' } },
      mouths: ['m1.png', 'm2.png'],
      blink: { half: 'half.png', shut: 'shut.png' },
      axes: {
        mood: ['neutral'],
        open: [0],
        form: [0.5],
        blink: [0],
        gaze: [0],
        cells: { 'neutral|0|0.5|0|0': 'cell-0.png' },
      },
    };
    expect(validatePortraitManifest(validRich)).toEqual([]);

    const extraPoisoned = [
      ...poisonedRelativePaths,
      '../secret.png',
      'assets/../secret.png',
      '/etc/passwd',
      'assets\\secret.png',
      'javascript:alert(1)',
      'https://evil.test/a.png',
    ];
    for (const bad of extraPoisoned) {
      expect(validatePortraitManifest({ ...validRich, neutral: bad }).some((p) => p.includes('neutral frame must be relative'))).toBe(true);
      expect(
        validatePortraitManifest({ ...validRich, moods: { tender: { idle: bad, talk: 'tender-talk.png' } } }).some((p) =>
          p.includes('mood tender idle frame must be relative'),
        ),
      ).toBe(true);
      expect(
        validatePortraitManifest({ ...validRich, moods: { tender: { idle: 'tender.png', talk: bad } } }).some((p) =>
          p.includes('mood tender talk frame must be relative'),
        ),
      ).toBe(true);
      expect(validatePortraitManifest({ ...validRich, mouths: ['m1.png', bad] }).some((p) => p.includes('mouth 1 frame must be relative'))).toBe(
        true,
      );
      expect(validatePortraitManifest({ ...validRich, blink: { half: bad, shut: 'shut.png' } }).some((p) => p.includes('blink half frame must be relative'))).toBe(
        true,
      );
      expect(validatePortraitManifest({ ...validRich, blink: { half: 'half.png', shut: bad } }).some((p) => p.includes('blink shut frame must be relative'))).toBe(
        true,
      );
      expect(
        validatePortraitManifest({
          ...validRich,
          axes: { ...validRich.axes!, cells: { 'neutral|0|0.5|0|0': bad } },
        }).some((p) => p.includes('cell neutral|0|0.5|0|0 frame must be relative')),
      ).toBe(true);
    }
  });
});

describe('Live2D loader fetch-boundary hardening', () => {
  const poisonedModelUrls = [
    '',
    '   ',
    `/${'a'.repeat(256)}`,
    '../secret',
    '/live2d/../secret',
    'https://ok/%2e%2e/secret',
    'https://ok/%252e%252e/secret',
    '/live2d\\secret',
    '/live2d/%5csecret',
    '/live2d/%255csecret',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'javascript:alert(1).model3.json',
    'data:text/html,<script>1</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://vigil.test/id',
    'http:evil',
    'https:evil',
    '//evil.test/live2d',
    '/live2d?token=abc',
    '/live2d#frag',
    '/live2d%3fv=1',
    '/live2d%23frag',
    '/live2d%253fv=1',
    '/live2d%2523frag',
    ...UNSAFE_CHARS.map((ch) => `/live2d/${ch}fox`),
  ];

  test('loadLive2DPlan, loadExpressionDefs, and live2dPlan fail closed with 0 fetch() calls on poisoned URLs', async () => {
    const called: string[] = [];
    const spyFetch: Live2DFetch = async (url) => {
      called.push(url);
      return { ok: false, headers: { get: () => 'text/html' }, json: async () => null };
    };
    for (const bad of poisonedModelUrls) {
      expect(await loadLive2DPlan(bad, ORIGIN, spyFetch)).toEqual({ plan: null, note: NO_LIVE2D_MODEL });
      const plan = live2dPlan(`${ORIGIN}/live2d/fox.model3.json`, {}, null, { model: 'fox.model3.json', core: bad }, ORIGIN);
      expect(plan.core).toBeNull();
      expect(
        await loadExpressionDefs(
          { ...plan, folderUrl: bad, expressions: [{ name: 'Emote-GRIN', file: 'exp/Emote-GRIN.exp3.json' }], emotes: ['Emote-GRIN'] },
          spyFetch,
        ),
      ).toEqual([]);
    }
    expect(called).toEqual([]);
  });

  test('loadLive2DPlan preserves valid folder and direct model3.json loads', async () => {
    const files: Record<string, { model?: string; core?: string; Version?: number; FileReferences?: { Moc: string; Textures: string[] } }> = {
      [`${ORIGIN}/live2d/vulpine-live2d.json`]: { model: 'fox.model3.json', core: '/live2d-core/live2dcubismcore.min.js' },
      [`${ORIGIN}/live2d/fox.model3.json`]: { Version: 3, FileReferences: { Moc: 'fox.moc3', Textures: [] } },
    };
    const mockFetch: Live2DFetch = async (url) => {
      const body = files[url];
      return { ok: body !== undefined, headers: { get: () => (body ? 'application/json' : 'text/html') }, json: async () => body };
    };
    const fromFolder = await loadLive2DPlan('/live2d', ORIGIN, mockFetch);
    expect(fromFolder.plan?.modelUrl).toBe(`${ORIGIN}/live2d/fox.model3.json`);
    expect(fromFolder.plan?.core).toBe(`${ORIGIN}/live2d-core/live2dcubismcore.min.js`);

    const fromDirect = await loadLive2DPlan('/live2d/fox.model3.json', ORIGIN, mockFetch);
    expect(fromDirect.plan?.modelUrl).toBe(`${ORIGIN}/live2d/fox.model3.json`);
  });

  test('useLive2DRig fails closed with 0 fetch() calls when given a poisoned model URL', async () => {
    const dom = await installDom();
    const realFetch = globalThis.fetch;
    const fetched: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        fetched.push(String(input));
        return new Response('', { status: 404 });
      },
      { preconnect: () => {} },
    );
    const notes: string[] = [];
    function Probe({ model }: { model: string }) {
      const { status } = useLive2DRig(model, () => () => {}, (note) => notes.push(note));
      return createElement('div', { 'data-status': status }, status);
    }
    try {
      for (const bad of ['javascript:alert(1)', '../secret', '/live2d/%2e%2e/secret', '/live2d/\u202efox']) {
        const page = await dom.render(createElement(Probe, { model: bad }));
        await waitFor(() => page.host.querySelector('[data-status]')?.getAttribute('data-status') === NO_LIVE2D_MODEL, 1000, 'fail-closed status');
        page.unmount();
      }
      expect(fetched).toEqual([]);
      expect(notes.every((n) => n === NO_LIVE2D_MODEL)).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
      await dom.uninstall();
    }
  });
});

describe('servedFile dev-server path boundary hardening', () => {
  test('rejects C0/C1/bidi/zero-width, backslashes, query/fragment, and single/double-encoded traversal before FS access', () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-hardening-'));
    try {
      mkdirSync(join(root, 'exp'));
      writeFileSync(join(root, 'exp', 'Emote-GRIN.exp3.json'), '{}');
      writeFileSync(join(root, 'exp', 'with space.json'), '{}');
      writeFileSync(join(root, 'exp', '\u0085c1.json'), '{}');
      writeFileSync(join(root, 'exp', '\u202ebidi.json'), '{}');
      writeFileSync(join(root, 'exp', '\u200bzw.json'), '{}');
      writeFileSync(join(root, 'exp', '%2edouble.json'), '{}');
      writeFileSync(join(root, 'exp', 'query?a=1.json'), '{}');
      writeFileSync(join(root, 'exp', 'hash#frag.json'), '{}');

      expect(servedFile(root, 'exp/Emote-GRIN.exp3.json')).toContain('Emote-GRIN.exp3.json');
      expect(servedFile(root, 'exp/with%20space.json')).toContain('with space.json');

      const poisoned = [
        '',
        '/exp/Emote-GRIN.exp3.json',
        './exp/Emote-GRIN.exp3.json',
        'exp/./Emote-GRIN.exp3.json',
        'exp//Emote-GRIN.exp3.json',
        '../etc/passwd.json',
        'exp/../Emote-GRIN.exp3.json',
        '%2e%2e/x.json',
        'exp/%2e%2e/x.json',
        'exp/%252edouble.json',
        '%252e%252e/x.json',
        'exp%2fEmote-GRIN.exp3.json',
        'exp%252fEmote-GRIN.exp3.json',
        'exp\\Emote-GRIN.exp3.json',
        'exp%5cEmote-GRIN.exp3.json',
        'exp%255cEmote-GRIN.exp3.json',
        'exp/query?a=1.json',
        'exp/hash#frag.json',
        'exp/Emote-GRIN.exp3.json%3fv=1',
        'exp/Emote-GRIN.exp3.json%23frag',
        'exp/Emote-GRIN.exp3.json%253fv=1',
        'exp/Emote-GRIN.exp3.json%2523frag',
        'exp/%00x.json',
        'exp/%c2%85c1.json',
        'exp/%25c2%2585c1.json',
        'exp/%e2%80%aebidi.json',
        'exp/%25e2%2580%25aebidi.json',
        'exp/%e2%80%8bzw.json',
        'exp/%ef%bb%bfbom.json',
        'exp/\u0085c1.json',
        'exp/\u202ebidi.json',
        'exp/\u200bzw.json',
        '%E0%A4%A.json',
        ...UNSAFE_CHARS.map((ch) => `exp/${ch}x.json`),
      ];
      for (const bad of poisoned) {
        expect(servedFile(root, bad)).toBeNull();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('v1 sprite, lattice, Clawd theme join, and faceFrames runtime fail-closed boundaries', () => {
  const validManifest: PersonaPortraitManifest = {
    version: 1,
    id: 'colonel',
    neutral: 'neutral.png',
    moods: { tender: { idle: 'tender.png', talk: 'tender-talk.png' } },
    mouths: ['m1.png', 'm2.png'],
    blink: { half: 'half.png', shut: 'shut.png' },
    axes: {
      mood: ['neutral'],
      open: [0, 1],
      form: [0.5],
      blink: [0],
      gaze: [0],
      cells: { 'neutral|0|0.5|0|0': 'cell-0.png', 'neutral|1|0.5|0|0': 'cell-1.png' },
    },
  };

  const poisonedFrames = [
    '../secret.png',
    'assets/../secret.png',
    '/etc/passwd',
    '//evil.test/a.png',
    'assets\\secret.png',
    'assets/%252e%252e/secret.png',
    'assets%2fsecret.png',
    'assets/%5csecret.png',
    'neutral.png?v=1',
    'neutral.png#frag',
    'neutral.png%3fv=1',
    'neutral.png%23frag',
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'https://evil.test/a.png',
    ...UNSAFE_CHARS.map((ch) => `assets/${ch}frame.png`),
  ];

  test('resolveAvatarRenderPlan and resolveCell fail closed on direct unvalidated manifests', () => {
    expect(resolveAvatarRenderPlan(validManifest, { mouth: 0, blink: 0 }).src).toBe('neutral.png');
    expect(resolveCell(validManifest, { mouth: 0, blink: 0 })).toBe('cell-0.png');

    for (const bad of poisonedFrames) {
      expect(resolveAvatarRenderPlan({ ...validManifest, neutral: bad }, { mouth: 0, blink: 0 }).src).toBe('');
      expect(
        resolveAvatarRenderPlan({ ...validManifest, moods: { tender: { idle: bad, talk: 'tender-talk.png' } } }, { mood: 'tender', mouth: 0, blink: 0 }).src,
      ).toBe('');
      expect(
        resolveAvatarRenderPlan({ ...validManifest, moods: { tender: { idle: 'tender.png', talk: bad } } }, { mood: 'tender', mouth: 1, blink: 0 }).src,
      ).toBe('');
      expect(resolveAvatarRenderPlan({ ...validManifest, mouths: [bad, 'm2.png'] }, { mouth: 1, blink: 0 }).src).toBe('');
      expect(resolveAvatarRenderPlan({ ...validManifest, blink: { half: bad, shut: 'shut.png' } }, { mouth: 0, blink: 0.3 }).src).toBe('');
      expect(resolveAvatarRenderPlan({ ...validManifest, blink: { half: 'half.png', shut: bad } }, { mouth: 0, blink: 0.9 }).src).toBe('');
      expect(
        resolveCell(
          { ...validManifest, axes: { ...validManifest.axes!, cells: { 'neutral|0|0.5|0|0': bad, 'neutral|1|0.5|0|0': 'cell-1.png' } } },
          { mouth: 0, blink: 0 },
        ),
      ).toBe('');
      expect(resolveCell({ ...validManifest, axes: undefined, neutral: bad }, { mouth: 0, blink: 0 })).toBe('');
    }
  });

  test('manifestFromClawdTheme drops poisoned state and reaction asset joins', () => {
    const clean = manifestFromClawdTheme({
      name: 'vulpi',
      states: { idle: ['idle.apng'] },
      reactions: { pet: { file: 'pet.apng', duration: 600 } },
    });
    expect(clean.clips?.states.idle?.file).toBe('assets/idle.apng');
    expect(clean.clips?.reactions?.pet?.file).toBe('assets/pet.apng');

    for (const bad of poisonedFrames) {
      const poisoned = manifestFromClawdTheme({
        name: 'vulpi',
        states: { idle: [bad] },
        reactions: { pet: { file: bad, duration: 600 } },
      });
      expect(poisoned.clips?.states.idle).toBeUndefined();
      expect(poisoned.clips?.reactions).toBeUndefined();
      expect(poisoned.neutral).toBe('');
    }
  });

  test('faceFor and faceAt preserve relative, Vite root-relative, and safe image data URLs while failing closed on poisoned frames', () => {
    const viteFace = {
      base: '/assets/operator-abc.png',
      mouth1: '/@fs/repo/catalog/agents/operator/m1.png',
      mouth2: 'data:image/svg+xml,%3csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3e',
      eyes1: 'data:image/png;base64,iVBORw0KGgo=',
      eyes2: 'assets/half.png',
    };
    expect(faceFor(viteFace, 0, false, 0, 0).src).toBe(viteFace.base);
    expect(faceFor(viteFace, 0.3, true, 0, 0).src).toBe(viteFace.mouth1);
    expect(faceFor(viteFace, 0.9, true, 0, 0).src).toBe(viteFace.mouth2);
    expect(faceFor(viteFace, 0, false, 0.9, 0).src).toBe(viteFace.eyes1);
    expect(faceFor(viteFace, 0, false, 0.3, 0).src).toBe(viteFace.eyes2);

    const badFaceUrls = [
      ...poisonedFrames.filter((p) => p !== '/etc/passwd'),
      '/assets/../secret.png',
      '/assets/%252e%252e/secret.png',
      '/assets/\u202efox.png',
      'data:image/svg+xml,\u202e<svg/>',
    ];
    for (const bad of badFaceUrls) {
      expect(faceFor({ base: bad, mouth1: 'm1.png', mouth2: 'm2.png' }, 0, false, 0, 0).src).toBe('');
      expect(faceFor({ base: 'base.png', mouth1: 'm1.png', mouth2: bad }, 0.9, true, 0, 0).src).toBe('');
      expect(faceFor({ base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: bad }, 0, false, 0.9, 0).src).toBe('');

      const activeBad = faceAt({ base: 'base.png', mouth1: 'm1.png', mouth2: bad }, 0.9, true, 0, { shape: 0, since: 0 }, 1000);
      expect(activeBad.src).toBe('');
      expect(activeBad.fade).toBeNull();

      const outgoingBad = faceAt({ base: bad, mouth1: 'm1.png', mouth2: 'm2.png' }, 0.9, true, 0, { shape: 0, since: 0 }, 1000);
      expect(outgoingBad.src).toBe('m2.png');
      expect(outgoingBad.fade).toBeNull();
    }
  });
});

describe('live2dIndex walk() and /live2d-core/ hardening', () => {
  type Middleware = (
    req: { url?: string; socket?: { remoteAddress?: string } },
    res: PassThrough & { statusCode: number; setHeader: (name: string, value: string) => void },
    next: () => void,
  ) => void;

  function middlewareFor(env: Record<string, string | undefined>): Middleware {
    let captured: Middleware | null = null;
    const plugin = live2dServe(env);
    if (typeof plugin.configureServer === 'function') {
      Reflect.apply(plugin.configureServer, plugin, [{ middlewares: { use: (fn: Middleware) => { captured = fn; } } }]);
    }
    if (!captured) throw new Error('live2dServe middleware not registered');
    return captured;
  }

  async function runRequest(mw: Middleware, url: string): Promise<{ nextCalled: boolean; status: number; contentType: string; body: string }> {
    return new Promise((resolve) => {
      const stream = new PassThrough();
      const headers = new Map<string, string>();
      const chunks: Buffer[] = [];
      let nextCalled = false;
      const res = Object.assign(stream, {
        statusCode: 0,
        setHeader(name: string, value: string) {
          headers.set(name.toLowerCase(), value);
        },
      });
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        resolve({ nextCalled, status: res.statusCode, contentType: headers.get('content-type') ?? '', body: Buffer.concat(chunks).toString('utf8') });
      });
      mw({ url, socket: { remoteAddress: '127.0.0.1' } }, res, () => {
        nextCalled = true;
        resolve({ nextCalled, status: res.statusCode, contentType: headers.get('content-type') ?? '', body: '' });
      });
    });
  }

  test('live2dIndex walk() filters unsafe filenames and poisoned subdirectories so listed files match servedFile', () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-walk-'));
    const poisonedOnly = mkdtempSync(join(tmpdir(), 'vigil-live2d-walk-bad-'));
    try {
      mkdirSync(join(root, 'exp'));
      mkdirSync(join(root, 'motions'));
      mkdirSync(join(root, '\u202ebaddir'));
      writeFileSync(join(root, 'fox.model3.json'), '{}');
      writeFileSync(join(root, 'fox.vtube.json'), '{}');
      writeFileSync(join(root, 'fox.physics3.json'), '{}');
      writeFileSync(join(root, 'exp', 'Emote-GRIN.exp3.json'), '{}');
      writeFileSync(join(root, 'motions', 'idle.motion3.json'), '{}');
      writeFileSync(join(root, 'exp', '\u202ebidi.exp3.json'), '{}');
      writeFileSync(join(root, 'exp', '\u0085c1.exp3.json'), '{}');
      writeFileSync(join(root, 'exp', '\u200bzw.exp3.json'), '{}');
      writeFileSync(join(root, 'exp', '%2edouble.exp3.json'), '{}');
      writeFileSync(join(root, 'exp', 'query?a=1.exp3.json'), '{}');
      writeFileSync(join(root, 'exp', 'hash#frag.exp3.json'), '{}');
      writeFileSync(join(root, 'motions', 'bad..idle.motion3.json'), '{}');
      writeFileSync(join(root, '\u202ebaddir', 'Emote-HIDDEN.exp3.json'), '{}');
      writeFileSync(join(poisonedOnly, '\u202efox.model3.json'), '{}');

      const index = live2dIndex(root, false);
      expect(index).toEqual({
        model: 'fox.model3.json',
        vtube: 'fox.vtube.json',
        expressions: ['exp/Emote-GRIN.exp3.json'],
        motions: ['motions/idle.motion3.json'],
        physics: 'fox.physics3.json',
        core: null,
      });
      for (const rel of [index!.model, index!.vtube!, index!.physics!, ...index!.expressions!, ...index!.motions!]) {
        expect(servedFile(root, rel)).not.toBeNull();
      }
      expect(live2dIndex(poisonedOnly, false)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(poisonedOnly, { recursive: true, force: true });
    }
  });

  test('/live2d-core/ enforces .js allowlist, rejects control/bidi/zero-width chars, and canonicalizes symlinks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-core-'));
    try {
      const validJs = join(root, 'live2dcubismcore.min.js');
      const linkToJs = join(root, 'core-link.js');
      const nonJs = join(root, 'secret.txt');
      const linkToNonJs = join(root, 'disguised.js');
      const dirAsJs = join(root, 'folder.js');
      writeFileSync(join(root, 'fox.model3.json'), '{}');
      writeFileSync(validJs, 'console.log("core");');
      writeFileSync(nonJs, 'secret');
      symlinkSync(validJs, linkToJs);
      symlinkSync(nonJs, linkToNonJs);
      mkdirSync(dirAsJs);

      const okRes = await runRequest(middlewareFor({ VULPINE_VIGIL_LIVE2D_CORE: validJs }), '/live2d-core/live2dcubismcore.min.js');
      expect(okRes).toEqual({ nextCalled: false, status: 200, contentType: 'text/javascript', body: 'console.log("core");' });

      const linkOkRes = await runRequest(middlewareFor({ VULPINE_VIGIL_LIVE2D_CORE: linkToJs }), '/live2d-core/live2dcubismcore.min.js');
      expect(linkOkRes).toEqual({ nextCalled: false, status: 200, contentType: 'text/javascript', body: 'console.log("core");' });

      const refusedPaths = [
        nonJs,
        linkToNonJs,
        dirAsJs,
        `\n${validJs}`,
        `${validJs}\t`,
        `\ufeff${validJs}`,
        ...UNSAFE_CHARS.map((ch) => `${ch}${validJs}`),
      ];
      for (const badCore of refusedPaths) {
        const mw = middlewareFor({ VULPINE_VIGIL_LIVE2D_DIR: root, VULPINE_VIGIL_LIVE2D_CORE: badCore });
        const coreRes = await runRequest(mw, '/live2d-core/live2dcubismcore.min.js');
        expect(coreRes.nextCalled).toBe(true);
        const indexRes = await runRequest(mw, '/live2d/vulpine-live2d.json');
        expect(indexRes.nextCalled).toBe(false);
        expect(JSON.parse(indexRes.body)).toMatchObject({ model: 'fox.model3.json', core: null });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('personaPortraits hardening', () => {
  test('preserves valid vigil entries and data:image URLs while rejecting poisoned personaIds and URLs', () => {
    const valid = personaPortraits({
      '../../../../catalog/personas/sample-persona/vigil/portrait.png': '/assets/sample.png',
      '../../../../catalog/personas/mira-chen/vigil/portrait.png': '/@fs/repo/catalog/personas/mira-chen/vigil/portrait.png',
      '../../../../catalog/personas/inline-fox/vigil/portrait.png': 'data:image/png;base64,iVBORw0KGgo=',
      '../../../../catalog/personas/fallback-ok/vigil/portrait.png': '/assets/fallback-ok.png',
      'personas/fallback-ok/vigil/portrait.png': 'javascript:alert(1)',
    });
    expect(Object.fromEntries(valid)).toEqual(Object.fromEntries([
      ['sample-persona', '/assets/sample.png'],
      ['fallback-ok', '/assets/fallback-ok.png'],
      ['inline-fox', 'data:image/png;base64,iVBORw0KGgo='],
      ['mira-chen', '/@fs/repo/catalog/personas/mira-chen/vigil/portrait.png'],
    ]));

    const poisonedIds = [
      '.',
      '..',
      '.hidden',
      'a..b',
      '%2e%2e',
      '%252e%252e',
      'a%2fb',
      'a%5cb',
      'javascript:alert(1)',
      'with space',
      'a'.repeat(65),
      ...UNSAFE_CHARS.map((ch) => `alex${ch}grant`),
    ];
    for (const badId of poisonedIds) {
      expect(personaPortraits({ [`../../../../catalog/personas/${badId}/vigil/portrait.png`]: '/ok.png' }).size).toBe(0);
    }
    for (const ch of UNSAFE_CHARS) {
      expect(personaPortraits({ [`${ch}../../../../catalog/personas/sample-persona/vigil/portrait.png`]: '/ok.png' }).size).toBe(0);
    }

    const poisonedUrls = [
      '',
      '   ',
      '/',
      '//evil.test/portrait.png',
      'https://evil.test/portrait.png',
      'javascript:alert(1)',
      'data:text/html,<script>1</script>',
      'data:image/svg+xml,\u202e<svg/>',
      '/assets/../secret.png',
      '/assets/%252e%252e/secret.png',
      '/assets/portrait.png?v=1',
      '/assets/portrait.png#frag',
      '/assets\\portrait.png',
      ...UNSAFE_CHARS.map((ch) => `/assets/${ch}portrait.png`),
    ];
    for (const badUrl of poisonedUrls) {
      expect(personaPortraits({ '../../../../catalog/personas/sample-persona/vigil/portrait.png': badUrl }).size).toBe(0);
    }
  });
});
