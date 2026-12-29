/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { agentAvatarPath, agentWorkspaceIdsFrom } from './catalogPaths';
import { DEFAULT_ASCII_UNIFORMS } from './effects/asciiShader';
import { hoodParam } from './live2d/hood';
import { DEFAULT_LIVE2D_PATH } from './live2d/modelFiles';
import { RIG_ROAM_AFTER_MS } from './portrait/manifest';
import { DEFAULT_CLIPS_PATH } from './portrait/portraitSetting';
import { openOnShowParam } from './render/openOnShow';
import { clientSttParam, motionPlanParam } from './session/sessionChoices';
import {
  CLIP_ROUTE_KEY,
  composeAtScaleParam,
  observeSwitchOf,
  persistVigilSetting,
  portraitSettingOf,
  readVigilSettings,
  searchWithSetting,
  SETTING_KEYS,
  storedClipRoute,
  storedObserve,
  storedRoom,
  type SettingsStorage,
} from './settings';

const ORIGIN = 'http://127.0.0.1:5173';

function memoryStorage(seed: Record<string, string> = {}): SettingsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

const UNSAFE_INVISIBLE_AND_CONTROL_CHARS = [
  '\u0000',
  '\n',
  '\r',
  '\t',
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

describe('settings readJson size boundary', () => {
  test('accepts stored JSON up to 8192 chars and fails closed above 8192 chars', () => {
    const baseClipRoute = '{"gateway":true}';
    const exact8192 = `${baseClipRoute}${' '.repeat(8192 - baseClipRoute.length)}`;
    const over8192 = `${baseClipRoute}${' '.repeat(8193 - baseClipRoute.length)}`;
    expect(exact8192.length).toBe(8192);
    expect(over8192.length).toBe(8193);

    expect(storedClipRoute(memoryStorage({ [CLIP_ROUTE_KEY]: exact8192 }))).toBe(true);
    expect(storedClipRoute(memoryStorage({ [CLIP_ROUTE_KEY]: over8192 }))).toBe(false);

    const baseRoom = '{"room":"kitchen"}';
    const exactRoom = `${baseRoom}${' '.repeat(8192 - baseRoom.length)}`;
    const overRoom = `${baseRoom}${' '.repeat(8193 - baseRoom.length)}`;
    expect(storedRoom({ search: '', storage: memoryStorage({ [SETTING_KEYS.room]: exactRoom }) })).toBe('kitchen');
    expect(storedRoom({ search: '', storage: memoryStorage({ [SETTING_KEYS.room]: overRoom }) })).toBe('');
  });
});

describe('settings portrait path hardening', () => {
  test('preserves valid relative and same-origin path shapes up to 256 chars', () => {
    const validPaths = [
      '/clips',
      '/live2d',
      '/m/fox.model3.json',
      '/@fs/checkout/art/vulpi-v4',
      'clips/vulpi',
      './clips',
      `${ORIGIN}/clips`,
      `${ORIGIN}/live2d/fox.model3.json`,
      `/${'a'.repeat(255)}`,
    ];
    for (const valid of validPaths) {
      expect(valid.length).toBeLessThanOrEqual(256);
      const settings = readVigilSettings({
        env: {},
        search: `?portrait=clip&clips=${encodeURIComponent(valid)}&live2d=${encodeURIComponent(valid)}`,
        origin: ORIGIN,
        storage: null,
      });
      expect(settings.portrait.folder).toBe(valid);
      expect(settings.portrait.model).toBe(valid);
      expect(portraitSettingOf({ kind: 'clip', folder: valid, model: valid }, ORIGIN)).not.toBe('refused');
      expect(portraitSettingOf({ kind: 'live2d', folder: valid, model: valid }, ORIGIN)).not.toBe('refused');
    }
  });

  test('rejects oversized, traversal, backslash, control/bidi/zero-width, and dangerous/cross-origin paths with fallback chain', () => {
    const crossOriginPaths = [
      'https://evil.example/clips',
      'http://127.0.0.1:9999/clips',
    ];
    const alwaysRefusedPaths = [
      `/${'a'.repeat(256)}`,
      '../clips',
      '/clips/../secret',
      '/clips/..',
      '/clips/%2e%2e/secret',
      '/clips/%5csecret',
      '\\clips',
      '/clips\\evil',
      '//evil.example/clips',
      '///evil.example/clips',
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html,<script>1</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:http://127.0.0.1:5173/id',
      'http://user:pass@127.0.0.1:5173/clips',
      'http:evil.example/clips',
      ...UNSAFE_INVISIBLE_AND_CONTROL_CHARS.map((ch) => `/clips${ch}x`),
      ...UNSAFE_INVISIBLE_AND_CONTROL_CHARS.map((ch) => `${ch}/clips`),
    ];
    const invalidStoredPaths = [...crossOriginPaths, ...alwaysRefusedPaths];

    const fallbackStorage = memoryStorage({
      [SETTING_KEYS.portrait]: JSON.stringify({ kind: 'clip', folder: '/stored-clips', model: '/stored-live2d' }),
    });
    const fallbackEnv = {
      VITE_VULPINE_VIGIL_CLIPS: '/env-clips',
      VITE_VULPINE_VIGIL_LIVE2D: '/env-live2d',
    };

    for (const bad of invalidStoredPaths) {
      const fromUrlFallback = readVigilSettings({
        env: fallbackEnv,
        search: `?portrait=clip&clips=${encodeURIComponent(bad)}&live2d=${encodeURIComponent(bad)}`,
        origin: ORIGIN,
        storage: fallbackStorage,
      });
      expect(fromUrlFallback.portrait.folder).toBe('/stored-clips');
      expect(fromUrlFallback.portrait.model).toBe('/stored-live2d');

      const fromStoredFallback = readVigilSettings({
        env: fallbackEnv,
        search: '',
        origin: ORIGIN,
        storage: memoryStorage({
          [SETTING_KEYS.portrait]: JSON.stringify({ kind: 'clip', folder: bad, model: bad }),
        }),
      });
      expect(fromStoredFallback.portrait.folder).toBe('/env-clips');
      expect(fromStoredFallback.portrait.model).toBe('/env-live2d');

      const fromEnvFallback = readVigilSettings({
        env: { VITE_VULPINE_VIGIL_CLIPS: bad, VITE_VULPINE_VIGIL_LIVE2D: bad },
        search: '',
        origin: ORIGIN,
        storage: null,
      });
      expect(fromEnvFallback.portrait.folder).toBe(DEFAULT_CLIPS_PATH);
      expect(fromEnvFallback.portrait.model).toBe(DEFAULT_LIVE2D_PATH);
    }

    for (const bad of alwaysRefusedPaths) {
      expect(portraitSettingOf({ kind: 'clip', folder: bad, model: '/live2d' }, ORIGIN)).toBe('refused');
      expect(portraitSettingOf({ kind: 'live2d', folder: '/clips', model: bad }, ORIGIN)).toBe('refused');
    }
    expect(portraitSettingOf({ kind: 'live2d', folder: '/clips', model: 'https://models.example/fox/fox.model3.json' }, ORIGIN)).toEqual({
      kind: 'live2d',
      model: 'https://models.example/fox/fox.model3.json',
    });
  });

  test('persistVigilSetting and searchWithSetting drop unsafe portrait paths instead of persisting them', () => {
    const storage = memoryStorage();
    const base = readVigilSettings({ env: {}, search: '', origin: ORIGIN, storage: null });
    const badClip = { ...base, portrait: { kind: 'clip' as const, folder: 'javascript:alert(1)', model: '../bad' } };
    const query = persistVigilSetting('portrait', badClip, {
      storage,
      location: { pathname: '/', search: '', hash: '' },
      history: null,
    });
    expect(query).toBe('?portrait=clip');
    expect(JSON.parse(storage.data.get(SETTING_KEYS.portrait)!)).toEqual({
      kind: 'clip',
      folder: DEFAULT_CLIPS_PATH,
      model: DEFAULT_LIVE2D_PATH,
    });
    expect(searchWithSetting('', 'portrait', { ...base, portrait: { kind: 'live2d', folder: '/clips', model: '//evil.example/m' } })).toBe('?portrait=live2d');
  });
});

describe('settings sessionId, room, numeric bounds & storage error resilience', () => {
  test('sessionId rejects C0/C1/bidi/zero-width/BOM across URL, storage, switch, and persist', () => {
    const validStorage = memoryStorage({
      [SETTING_KEYS.observe]: JSON.stringify({ on: true, sessionId: 'glyph-7' }),
    });
    for (const ch of UNSAFE_INVISIBLE_AND_CONTROL_CHARS) {
      const badId = `s${ch}1`;
      const leadingBad = `${ch}s1`;
      expect(observeSwitchOf({ on: true, sessionId: badId })).toBeNull();
      expect(observeSwitchOf({ on: true, sessionId: leadingBad })).toBeNull();
      expect(observeSwitchOf({ on: true, sessionId: ch })).toBeNull();

      expect(storedObserve(memoryStorage({
        [SETTING_KEYS.observe]: JSON.stringify({ on: true, sessionId: badId }),
      }))).toEqual({ on: true, sessionId: '' });
      expect(storedObserve(memoryStorage({
        [SETTING_KEYS.observe]: JSON.stringify({ on: true, sessionId: leadingBad }),
      }))).toEqual({ on: true, sessionId: '' });

      const fromUrl = readVigilSettings({
        env: {},
        search: `?observe=${encodeURIComponent(badId)}`,
        origin: ORIGIN,
        storage: validStorage,
      });
      expect(fromUrl.observe).toEqual({ on: true, sessionId: 'glyph-7' });
    }
  });

  test('room rejects C0/C1/bidi/zero-width/BOM across URL, storage, and searchWithSetting', () => {
    const validStorage = memoryStorage({
      [SETTING_KEYS.room]: JSON.stringify({ room: 'office' }),
    });
    for (const ch of UNSAFE_INVISIBLE_AND_CONTROL_CHARS) {
      const badRoom = `living${ch}room`;
      const leadingBad = `${ch}kitchen`;
      expect(storedRoom({ search: `?room=${encodeURIComponent(badRoom)}`, storage: validStorage })).toBe('office');
      expect(storedRoom({ search: `?room=${encodeURIComponent(leadingBad)}`, storage: validStorage })).toBe('office');
      expect(storedRoom({ search: `?room=${encodeURIComponent(ch)}`, storage: validStorage })).toBe('office');
      expect(storedRoom({ search: '', storage: memoryStorage({ [SETTING_KEYS.room]: JSON.stringify({ room: badRoom }) }) })).toBe('');
      expect(storedRoom({ search: '', storage: memoryStorage({ [SETTING_KEYS.room]: JSON.stringify({ room: leadingBad }) }) })).toBe('');

      const base = readVigilSettings({ env: {}, search: '', origin: ORIGIN, storage: null });
      expect(searchWithSetting('', 'room', { ...base, room: badRoom })).toBe('');
      expect(searchWithSetting('', 'room', { ...base, room: leadingBad })).toBe('');
    }
  });

  test('roamAfterMs and effect knobs fail closed on invisible/control chars and non-finite numbers', () => {
    const validStorage = memoryStorage({
      [SETTING_KEYS.roamAfterMs]: JSON.stringify({ ms: 10_000 }),
      [SETTING_KEYS.effect]: JSON.stringify({ kind: 'ascii', cell: 12, tint: 0.4, scanlines: 0.2 }),
    });
    for (const ch of UNSAFE_INVISIBLE_AND_CONTROL_CHARS) {
      const settings = readVigilSettings({
        env: {},
        search: `?roamAfter=${encodeURIComponent(`${ch}20`)}&effect=${encodeURIComponent(`${ch}none`)}`,
        origin: ORIGIN,
        storage: validStorage,
      });
      expect(settings.roamAfterMs).toBe(10_000);
      expect(settings.effect.kind).toBe('ascii');
    }

    const storage = memoryStorage();
    const base = readVigilSettings({ env: {}, search: '', origin: ORIGIN, storage: null });
    for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 3_600_001]) {
      persistVigilSetting('roamAfterMs', { ...base, roamAfterMs: badNum }, {
        storage,
        location: { pathname: '/', search: '', hash: '' },
        history: null,
      });
      expect(JSON.parse(storage.data.get(SETTING_KEYS.roamAfterMs)!)).toEqual({ ms: RIG_ROAM_AFTER_MS });
    }

    persistVigilSetting('effect', {
      ...base,
      effect: { kind: 'ascii', cell: Number.NaN, tint: Number.POSITIVE_INFINITY, scanlines: Number.NEGATIVE_INFINITY },
    }, {
      storage,
      location: { pathname: '/', search: '', hash: '' },
      history: null,
    });
    expect(JSON.parse(storage.data.get(SETTING_KEYS.effect)!)).toEqual({
      kind: 'ascii',
      cell: DEFAULT_ASCII_UNIFORMS.cell,
      tint: DEFAULT_ASCII_UNIFORMS.tint,
      scanlines: DEFAULT_ASCII_UNIFORMS.scanlines,
    });
  });

  test('persistVigilSetting catches throwing storage.setItem and history.replaceState without crashing', () => {
    const base = readVigilSettings({ env: {}, search: '', origin: ORIGIN, storage: null });
    const search = persistVigilSetting('room', { ...base, room: 'kitchen' }, {
      storage: {
        getItem: () => {
          throw new Error('denied');
        },
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      },
      location: { pathname: '/', search: '?frame=restored', hash: '#top' },
      history: {
        replaceState: () => {
          throw new Error('SecurityError');
        },
      },
    });
    expect(search).toBe('?frame=restored&room=kitchen');
  });
});

describe('catalogPaths hardening', () => {
  test('rejects C1 controls, bidi overrides, and zero-width/BOM characters in paths and segments', () => {
    const extraUnsafe = [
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
    ];
    for (const ch of extraUnsafe) {
      expect(agentWorkspaceIdsFrom([`../../../../catalog/agents/op${ch}erator/SYSTEM.md`]).size).toBe(0);
      expect(agentWorkspaceIdsFrom([`bad${ch}/catalog/agents/operator/SYSTEM.md`]).size).toBe(0);
      expect(agentAvatarPath(`../../../../catalog/agents/op${ch}erator/assets/avatar/norm/frame.png`)).toBeUndefined();
      expect(agentAvatarPath(`../../../../catalog/agents/operator/assets/avatar/no${ch}rm/frame.png`)).toBeUndefined();
      expect(agentAvatarPath(`../../../../catalog/agents/operator/assets/avatar/norm/fr${ch}ame.png`)).toBeUndefined();
      expect(agentAvatarPath(`bad${ch}/catalog/agents/operator/assets/avatar/norm/frame.png`)).toBeUndefined();
    }
  });

  test('enforces bounded segment length <= 128 chars', () => {
    const exact128 = 'a'.repeat(128);
    const over128 = 'a'.repeat(129);

    expect(agentWorkspaceIdsFrom([`../../../../catalog/agents/${exact128}/SYSTEM.md`]).has(exact128)).toBe(true);
    expect(agentWorkspaceIdsFrom([`../../../../catalog/agents/${over128}/SYSTEM.md`]).size).toBe(0);

    expect(agentAvatarPath(`../../../../catalog/agents/${exact128}/assets/avatar/${exact128}/${exact128}.png`))
      .toEqual({ characterId: exact128, avatarId: exact128 });
    expect(agentAvatarPath(`../../../../catalog/agents/${over128}/assets/avatar/norm/frame.png`)).toBeUndefined();
    expect(agentAvatarPath(`../../../../catalog/agents/operator/assets/avatar/${over128}/frame.png`)).toBeUndefined();
    expect(agentAvatarPath(`../../../../catalog/agents/operator/assets/avatar/norm/${over128}.png`)).toBeUndefined();
  });
});

describe('boolean query params and invisible formatters parity', () => {
  test('rejects C0/C1/bidi/invisible/lone-surrogate and non-ASCII spaces before ASCII trimming across boolean query params', () => {
    expect(motionPlanParam('?motionPlan= 1 ')).toBe(true);
    expect(motionPlanParam('?motionPlan= 0 ')).toBe(false);
    expect(openOnShowParam('?openOnShow= true ')).toBe(true);
    expect(hoodParam('?hood= off ')).toBe(false);
    expect(composeAtScaleParam('?composeAtScale= on ')).toBe(true);
    expect(clientSttParam('?clientStt= 1 ')).toBe(true);
    expect(clientSttParam('?clientStt')).toBe(true);

    const poisoned = ['\t1', '\n1', '\r0', '\u00a01', '\u30001', '\u00ad1', '\u200b1', '\u20601', '\ufeff1', '\u202e1'];
    for (const raw of poisoned) {
      const enc = encodeURIComponent(raw);
      expect(motionPlanParam(`?motionPlan=${enc}`)).toBeNull();
      expect(openOnShowParam(`?openOnShow=${enc}`)).toBeNull();
      expect(hoodParam(`?hood=${enc}`)).toBeNull();
      expect(composeAtScaleParam(`?composeAtScale=${enc}`)).toBeNull();
      expect(clientSttParam(`?clientStt=${enc}`)).toBe(false);
    }
    expect(motionPlanParam('?motionPlan=\ud8001')).toBeNull();
    expect(openOnShowParam('?openOnShow=\ud8001')).toBeNull();
    expect(hoodParam('?hood=\ud8001')).toBeNull();
    expect(composeAtScaleParam('?composeAtScale=\ud8001')).toBeNull();
    expect(clientSttParam('?clientStt=\ud8001')).toBe(false);

    for (const ch of ['\u00ad', '\u2060', '\u2028', '\u2029']) {
      expect(observeSwitchOf({ on: true, sessionId: `sess${ch}1` })).toBeNull();
      const s = readVigilSettings({
        env: {},
        search: `?portrait=clip&clips=${encodeURIComponent(`/clips/${ch}fox`)}`,
        origin: ORIGIN,
        storage: null,
      });
      expect(s.portrait.folder).toBe(DEFAULT_CLIPS_PATH);
    }
    expect(observeSwitchOf({ on: true, sessionId: 'sess\ud8001' })).toBeNull();
    expect(readVigilSettings({ env: { VITE_VULPINE_VIGIL_CLIPS: '/clips/\ud800fox' }, search: '', origin: ORIGIN, storage: null }).portrait.folder).toBe(DEFAULT_CLIPS_PATH);
    const doubleEncoded = readVigilSettings({
      env: {},
      search: `?portrait=clip&clips=${encodeURIComponent('/clips/%252e%252e/secret')}`,
      origin: ORIGIN,
      storage: null,
    });
    expect(doubleEncoded.portrait.folder).toBe(DEFAULT_CLIPS_PATH);
  });
});
