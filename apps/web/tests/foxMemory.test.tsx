import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { pngChunk, PNG_SIGNATURE } from '../src/portrait/apng';
import { decodeClipFrames, CLIP_COMPOSE_AT_SCALE, type ClipDecodeEnv, type ComposeCanvas } from '../src/portrait/clipFrames';
import { loadClipRig, loadVigilClipRig, manifestClipFiles, VULPI_MANIFEST } from '../src/portrait/clipRigLoad';
import { framesKey, pictureBlob } from '../src/portrait/ClipPortrait';
import { PortraitScreen } from '../src/portrait/PortraitScreen';
import { clipFiles, type VigilRig } from '../src/portrait/rig';
import { folderFile, parseWebpSidecar, sidecarPictures, WEBP_SIDECAR, WEBP_SIDECAR_SCHEMA } from '../src/portrait/webpSidecar';
import type { PortraitReading } from '../src/frame/types';
import { DECODE_NOTE, LookOptions } from '../src/operations/sections/LookOptions';
import { decodeWords, DiagnosticsOptions } from '../src/operations/sections/DiagnosticsOptions';
import type { VigilOptions } from '../src/operations/vigilOptions';
import { composeAtScaleParam, persistVigilSetting, readVigilSettings, searchWithSetting, SETTING_KEYS, type SettingsStorage, type VigilSettings } from '../src/settings';
import type { VigilSession } from '../src/session/useVigilSession';
import { installDom, testDouble, waitFor, type Dom } from './dom/harness';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

const sha = 'a'.repeat(64);
const entry = (name: string, webp = name.replace(/\.[a-z]+$/, '.q80.webp')) => ({
  apng: { name, bytes: 1000, sha256: sha, frames: 48, durationMs: 2016 },
  webp: { name: webp, bytes: 200, frames: 27, durationMs: 2016 },
  encoders: { ffmpeg: '8.1.2', img2webp: '1.6.0' }, quality: 80,
});
const sidecarOf = (...clips: unknown[]) => ({ schema: WEBP_SIDECAR_SCHEMA, clips });

describe('the sidecar (vulpine-webp.json)', () => {
  test('its clips, in its shape; another schema word or no clips list is no sidecar', () => {
    const parsed = parseWebpSidecar(sidecarOf(entry('assets/idle.apng')));
    expect(parsed?.clips).toEqual([entry('assets/idle.apng')]);
    expect(parseWebpSidecar({ schema: 'vulpine-webp.v2', clips: [] })).toBeNull();
    expect(parseWebpSidecar({ schema: WEBP_SIDECAR_SCHEMA })).toBeNull();
    expect(parseWebpSidecar('<!doctype html>')).toBeNull();
  });

  test('an entry outside the rules is dropped: a copy in another folder, a path out of the folder, not a .webp, a bad hash, a repeat', () => {
    const parsed = parseWebpSidecar(sidecarOf(
      entry('assets/idle.apng', 'other/idle.q80.webp'),
      entry('assets/../x.apng'),
      entry('assets/roam.apng', 'assets/roam.png'),
      { ...entry('assets/sleeping.apng'), apng: { ...entry('assets/sleeping.apng').apng, sha256: 'nope' } },
      entry('assets/thinking.apng'),
      entry('assets/thinking.apng', 'assets/thinking.other.webp'),
      entry('https://elsewhere.test/a.apng'),
    ));
    expect(parsed?.clips.map((c) => c.webp.name)).toEqual(['assets/thinking.q80.webp']);
    expect([folderFile('assets/a.webp'), folderFile('/abs.webp'), folderFile('a\\b.webp'), folderFile('a//b'), folderFile('ok\u0007')]).toEqual([true, false, false, false, false]);
  });

  test('the pictures a rig shows: only the clips it draws; one the sidecar does not list keeps its APNG', () => {
    const sidecar = parseWebpSidecar(sidecarOf(entry('assets/idle.apng'), entry('assets/gone.apng')));
    expect(sidecarPictures(sidecar, ['assets/idle.apng', 'assets/thinking.apng'])).toEqual({ 'assets/idle.apng': 'assets/idle.q80.webp' });
    expect(sidecarPictures(null, ['assets/idle.apng'])).toEqual({});
  });

  test('a clip\'s two files: the picture (the copy, when listed) and the APNG the pass decodes', () => {
    const rig = { baseUrl: 'http://rig.test/v4/', pictures: { 'assets/idle.apng': 'assets/idle.q80.webp' } };
    expect(clipFiles(rig, 'assets/idle.apng')).toEqual({ picture: 'http://rig.test/v4/assets/idle.q80.webp', decode: 'http://rig.test/v4/assets/idle.apng' });
    expect(clipFiles(rig, 'assets/thinking.apng')).toEqual({ picture: 'http://rig.test/v4/assets/thinking.apng', decode: 'http://rig.test/v4/assets/thinking.apng' });
    expect(clipFiles({ baseUrl: '/clips' }, 'assets/idle.apng').picture).toBe('/clips/assets/idle.apng');
  });
});

function tableFetch(table: Record<string, [number, string | Uint8Array, string?]>) {
  const asked: string[] = [];
  const impl = /* SAFETY: test fixture narrows runtime value to asserted type */ (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    const hit = table[url];
    if (!hit) return new Response('', { status: 404 });
    return new Response(/* SAFETY: test fixture narrows runtime value to asserted type */ hit[1] as BodyInit, { status: hit[0], headers: { 'Content-Type': hit[2] ?? 'application/json' } });
  }) as typeof fetch;
  return { asked, impl };
}

describe('the loader reads the sidecar once beside theme.json', () => {
  const base = 'http://rig.test/v4';
  const theme = JSON.stringify({ schemaVersion: 1, name: 'vulpi v4', viewBox: { width: 320, height: 320 }, states: { idle: ['idle.apng'], thinking: ['thinking.apng'] }, reactions: { clickLeft: { file: 'affection.apng' } } });

  test('a sidecar: the `<img>` shows each listed clip\'s .webp, the pass decodes the .apng; a clip it names that the rig does not draw is ignored', async () => {
    const { asked, impl } = tableFetch({
      [`${base}/theme.json`]: [200, theme],
      [`${base}/${WEBP_SIDECAR}`]: [200, JSON.stringify(sidecarOf(entry('assets/idle.apng'), entry('assets/affection.apng'), entry('assets/juggling.apng')))],
    });
    const loaded = await loadClipRig(base, impl);
    expect(asked).toEqual([`GET ${base}/theme.json`, `GET ${base}/${WEBP_SIDECAR}`]);
    expect(loaded.rig.pictures).toEqual({ 'assets/idle.apng': 'assets/idle.q80.webp', 'assets/affection.apng': 'assets/affection.q80.webp' });
    expect(clipFiles(loaded.rig, 'assets/idle.apng')).toEqual({ picture: `${base}/assets/idle.q80.webp`, decode: `${base}/assets/idle.apng` });
    expect(clipFiles(loaded.rig, 'assets/thinking.apng')).toEqual({ picture: `${base}/assets/thinking.apng`, decode: `${base}/assets/thinking.apng` });
    expect(manifestClipFiles(loaded.rig.manifest)).toEqual(['assets/idle.apng', 'assets/thinking.apng', 'assets/affection.apng']);
    const vigil = await loadVigilClipRig(base, impl);
    expect(vigil.note).toBe('clip rig vulpi v4 from its theme.json · 2 of 3 clips shown as q80 WebP (the effect decodes the APNGs)');
  });

  test('no sidecar (404), a bad file, a dev server\'s HTML fallback or a fetch that throws: the APNGs alone, no error line', async () => {
    for (const sidecar of [undefined, [200, '{not json'], [200, '<!doctype html>', 'text/html'], [200, JSON.stringify({ schema: 'other' })]] as const) {
      const table: Record<string, [number, string]> = { [`${base}/theme.json`]: [200, theme] };
      if (sidecar) table[`${base}/${WEBP_SIDECAR}`] = [sidecar[0], sidecar[1]];
      const { impl } = tableFetch(table);
      const loaded = await loadVigilClipRig(base, impl);
      expect(loaded.rig?.pictures).toBeUndefined();
      expect(loaded.note).toBe('clip rig vulpi v4 from its theme.json');
      expect(clipFiles(loaded.rig!, 'assets/idle.apng').picture).toBe(`${base}/assets/idle.apng`);
    }
    const throwing = /* SAFETY: test fixture narrows runtime value to asserted type */ (async (input: RequestInfo | URL) => {
      if (String(input).endsWith(WEBP_SIDECAR)) throw new Error('offline');
      return new Response(theme);
    }) as typeof fetch;
    expect((await loadClipRig(base, throwing)).rig.pictures).toBeUndefined();
  });

  test('the committed table over a folder with copies: the pictures and the note too', async () => {
    const { impl } = tableFetch({
      [`${base}/${WEBP_SIDECAR}`]: [200, JSON.stringify(sidecarOf(entry('assets/idle.apng'), entry('assets/thinking.apng')))],
      [`${base}/assets/idle.apng`]: [200, '', 'image/apng'],
    });
    const loaded = await loadVigilClipRig(base, impl);
    expect(loaded.rig?.manifest).toBe(VULPI_MANIFEST);
    expect(loaded.note).toBe(`clip rig vulpi v4 from the committed table · 2 of ${manifestClipFiles(VULPI_MANIFEST).length} clips shown as q80 WebP (the effect decodes the APNGs)`);
  });

  test('a picture that does not answer falls back to the APNG', async () => {
    const answers = new Map<string, Blob | null>([['p.webp', null], ['d.apng', new Blob(['apng'])]]);
    const load = async (url: string) => answers.get(url) ?? null;
    expect((await pictureBlob({ picture: 'p.webp', decode: 'd.apng' }, load)).url).toBe('d.apng');
    answers.set('p.webp', new Blob(['webp']));
    expect((await pictureBlob({ picture: 'p.webp', decode: 'd.apng' }, load)).url).toBe('p.webp');
  });
});

describe('the page: the `<img>` from the WebP, the pass from the APNG (happy-dom)', () => {
  let dom: Dom;
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  const missing = new Set<string>();
  beforeAll(async () => {
    dom = await installDom();
    globalThis.fetch = /* SAFETY: test fixture narrows runtime value to asserted type */ (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      asked.push(url);
      if (missing.has(url)) return new Response('', { status: 404 });
      const type = url.endsWith('.webp') ? 'image/webp' : 'image/apng';
      return new Response(new Blob([Uint8Array.of(137, 80, 78, 71)], { type }), { status: 200, headers: { 'Content-Type': type } });
    }) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    await dom.uninstall();
  });

  function foxWithCopies(folder: string): Extract<VigilRig, { kind: 'clip' }> {
    const pictures = Object.fromEntries(manifestClipFiles(VULPI_MANIFEST).map((file) => [file, file.replace(/\.apng$/, '.q80.webp')]));
    return { kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: `http://rig.test/${folder}`, pictures };
  }
  const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png' };
  const reading = (rig: VigilRig, effect?: PortraitReading['effect']): PortraitReading => ({ set: face, name: 'Fox', level: 0, active: false, state: 'idle', rig, ...(effect ? { effect } : {}) });
  const mine = (folder: string) => asked.filter((u) => u.startsWith(`http://rig.test/${folder}/`)).map((u) => u.slice(`http://rig.test/${folder}/`.length));

  test('the pass off: the idle `<img>` and the prefetch fetch the WebP copies and no APNG', async () => {
    const page = await dom.render(<PortraitScreen reading={reading(foxWithCopies('webp'))} role="support" tick={0} reducedMotion={false} />);
    await waitFor(() => !!page.host.querySelector('img.rigClip'), 2000, 'the clip <img>');
    expect(page.host.querySelector('img.rigClip')!.getAttribute('src')).toStartWith('blob:');
    await waitFor(() => mine('webp').includes('assets/thinking.q80.webp'), 4000, 'the thinking prefetch');
    expect(mine('webp').slice(0, 3)).toEqual(['assets/idle.q80.webp', 'assets/notification.q80.webp', 'assets/thinking.q80.webp']);
    expect(mine('webp').filter((u) => u.endsWith('.apng'))).toEqual([]);
    page.unmount();
  });

  test('the pass on: the `<img>` still shows the WebP and the pass decodes the APNG', async () => {
    const page = await dom.render(<PortraitScreen reading={reading(foxWithCopies('pass'), { kind: 'ascii' })} role="support" tick={0} reducedMotion={false} />);
    await waitFor(() => mine('pass').includes('assets/idle.apng'), 2000, 'the decode fetch');
    expect(mine('pass')).toContain('assets/idle.q80.webp');
    page.unmount();
  });

  test('a copy that does not answer: the `<img>` falls back to the APNG', async () => {
    missing.add('http://rig.test/gone/assets/idle.q80.webp');
    const page = await dom.render(<PortraitScreen reading={reading(foxWithCopies('gone'))} role="support" tick={0} reducedMotion={false} />);
    await waitFor(() => mine('gone').includes('assets/idle.apng'), 2000, 'the APNG fallback');
    await waitFor(() => !!page.host.querySelector('img.rigClip'), 2000, 'the clip <img>');
    expect(mine('gone').slice(0, 2)).toEqual(['assets/idle.q80.webp', 'assets/idle.apng']);
    page.unmount();
  });
});

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
function deltaClip(): Uint8Array {
  const parts = [PNG_SIGNATURE, pngChunk('IHDR', Uint8Array.from([...u32(8), ...u32(8), 8, 6, 0, 0, 0])), pngChunk('acTL', Uint8Array.from([...u32(2), ...u32(0)]))];
  parts.push(pngChunk('fcTL', Uint8Array.from([...u32(0), ...u32(8), ...u32(8), ...u32(0), ...u32(0), 0, 1, 0, 25, 0, 0])), pngChunk('IDAT', Uint8Array.of(0)));
  parts.push(pngChunk('fcTL', Uint8Array.from([...u32(1), ...u32(4), ...u32(4), ...u32(4), ...u32(4), 0, 1, 0, 25, 0, 1])), pngChunk('fdAT', Uint8Array.from([...u32(2), 1])));
  parts.push(pngChunk('IEND', new Uint8Array(0)));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function fakePage(): { env: ClipDecodeEnv; canvases: string[]; decoded: string[] } {
  const canvases: string[] = [];
  const decoded: string[] = [];
  const bitmap = (id: string) => testDouble<CanvasImageSource & TexImageSource>({ id, close: () => undefined });
  const makeCanvas = (width: number, height: number): ComposeCanvas => {
    canvases.push(`${width}x${height}`);
    return { width, height, source: testDouble<TexImageSource>({}), context: { clearRect: () => undefined, drawImage: () => undefined, getImageData: () => testDouble<ImageData>({}), putImageData: () => undefined } };
  };
  return {
    canvases, decoded,
    env: {
      ImageDecoder: null, makeCanvas, now: () => 0,
      createImageBitmap: async () => { decoded.push('full'); return bitmap('f'); },
      decodeResized: async (_blob, w, h) => { decoded.push(`${w}x${h}`); return bitmap('r'); },
      snapshot: async (_s, w, h) => bitmap(`s${w}x${h}`),
    },
  };
}

describe('composeAtScale is the snapshot decoder\'s default', () => {
  test('nothing said: every frame decoded at its scaled rectangle onto a canvas the snapshot\'s size (no full-size bitmap)', async () => {
    expect(CLIP_COMPOSE_AT_SCALE).toBe(true);
    const page = fakePage();
    const source = await decodeClipFrames(deltaClip(), { ...page.env, frameScale: 0.5 });
    expect(page.canvases).toEqual(['4x4']);
    expect(page.decoded).toEqual(['4x4', '2x2']);
    expect(source!.decodePeakBytes).toBe((16 + 16 + 4 + 2 * 16) * 4);
  });

  test('turned off: full size through the compositor, then scaled (the peak holds the full canvas)', async () => {
    const page = fakePage();
    const source = await decodeClipFrames(deltaClip(), { ...page.env, frameScale: 0.5, composeAtScale: false });
    expect(page.canvases).toEqual(['8x8']);
    expect(page.decoded).toEqual(['full', 'full']);
    expect(source!.decodePeakBytes).toBe((64 + 64 + 16 + 2 * 16) * 4);
  });

  test('the decoded cache keeps the two modes apart', () => {
    expect(framesKey('http://rig.test/a.apng', 0.25)).toBe('0.25:cell@http://rig.test/a.apng');
    expect(framesKey('http://rig.test/a.apng', 0.25, false)).toBe('0.25:full@http://rig.test/a.apng');
  });
});

function memoryStorage(seed: JsonRecord = {}): SettingsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.stringify(value)]));
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
}
const read = (search = '', storage: SettingsStorage | null = null) => readVigilSettings({ env: {}, search, origin: 'http://127.0.0.1:5173', storage });

describe('Look → Effect → Decode at the cell\'s scale (vigil.decode.v1, ?composeAtScale=0|1)', () => {
  test('on by default; the browser\'s choice next; the URL wins for its load', () => {
    expect(read().decode).toEqual({ composeAtScale: true });
    const off = memoryStorage({ [SETTING_KEYS.decode]: { composeAtScale: false } });
    expect(read('', off).decode.composeAtScale).toBe(false);
    expect(read('?composeAtScale=1', off).decode.composeAtScale).toBe(true);
    expect(read('?composeAtScale=0').decode.composeAtScale).toBe(false);
    expect(read('', memoryStorage({ [SETTING_KEYS.decode]: { composeAtScale: 'no' } })).decode.composeAtScale).toBe(true);
    expect([composeAtScaleParam('?composeAtScale=off'), composeAtScaleParam('?composeAtScale=true'), composeAtScaleParam('?composeAtScale=maybe'), composeAtScaleParam('')]).toEqual([false, true, null, null]);
  });

  test('a change is remembered under its own key and written into the address bar', () => {
    const storage = memoryStorage();
    const replaced: string[] = [];
    const next: VigilSettings = { ...read(), decode: { composeAtScale: false } };
    const search = persistVigilSetting('decode', next, { storage, location: { pathname: '/', search: '?effect=ascii', hash: '' }, history: { replaceState: (_s: unknown, _t: string, url?: string | URL | null) => { replaced.push(String(url)); } } });
    expect(search).toBe('?effect=ascii&composeAtScale=0');
    expect(JSON.parse(storage.data.get(SETTING_KEYS.decode)!)).toEqual({ composeAtScale: false });
    expect(replaced).toEqual(['/?effect=ascii&composeAtScale=0']);
    expect(searchWithSetting('?composeAtScale=0', 'decode', read())).toBe('?composeAtScale=1');
  });

  function options(settings: VigilSettings, calls: unknown[][] = []): VigilOptions {
    return /* SAFETY: test double supplies fields exercised by this case */ {
      settings, update: /* SAFETY: test double supplies fields exercised by this case */ ((name: string, value: unknown) => { calls.push([name, value]); }) as VigilOptions['update'],
      portraitStatus: 'the persona faces draw', supportRig: undefined, rigNames: [], roamNow: false, setRoamNow: () => undefined,
      supportEffect: null, effectStats: null, camera: { state: 'off', word: 'off', start: () => undefined, stop: () => undefined, choice: { deviceId: '', deviceLabel: '' }, cameras: [], choose: () => undefined, refresh: () => undefined },
      operatorFeed: {}, lastRig: null, reportRig: () => undefined, caption: '', applyObserve: () => undefined,
    } as VigilOptions;
  }
  const ascii = (composeAtScale: boolean): VigilSettings => ({ ...read(), effect: { kind: 'ascii', cell: 10, tint: 0, scanlines: 0.35 }, decode: { composeAtScale } });
  const vigil: Pick<VigilSession, 'requestAvatar'> = { requestAvatar: () => undefined };

  test('the control: under ASCII, labeled, checked by default, with its one-line note; absent with no effect', () => {
    const html = renderToStaticMarkup(<LookOptions options={options(ascii(true))} vigil={vigil} />);
    expect(html).toContain('id="vigil-decode-at-scale"');
    expect(html).toMatch(/<input id="vigil-decode-at-scale" type="checkbox" checked=""\/> Decode at the cell(&#x27;|')s scale<\/label>/);
    expect(html).toContain('7.9 to 5.1 MB');
    expect(DECODE_NOTE).toContain('Off decodes full size, then scales.');
    expect(renderToStaticMarkup(<LookOptions options={options(ascii(false))} vigil={vigil} />)).not.toContain('checked=""/> Decode at');
    expect(renderToStaticMarkup(<LookOptions options={options(read())} vigil={vigil} />)).not.toContain('vigil-decode-at-scale');
  });

  test('a click turns it off through the store', async () => {
    const dom = await installDom();
    try {
      const calls: unknown[][] = [];
      const page = await dom.render(<LookOptions options={options(ascii(true), calls)} vigil={vigil} />);
      page.host.querySelector<HTMLInputElement>('#vigil-decode-at-scale')!.click();
      await waitFor(() => calls.length > 0, 1000, 'the update');
      expect(calls).toEqual([['decode', { composeAtScale: false }]]);
      page.unmount();
    } finally {
      await dom.uninstall();
    }
  });

  test('Diagnostics → Presentation\'s Effect row names the mode', () => {
    const session: Pick<VigilSession, 'connected' | 'diagnostics' | 'offersControl'> = { connected: false, diagnostics: [], offersControl: () => false };
    expect(decodeWords(true)).toBe('frames decoded at the cell\'s scale');
    expect(decodeWords(false)).toBe('frames decoded full size, then scaled');
    const html = renderToStaticMarkup(<DiagnosticsOptions options={options(ascii(false))} session={session} showcaseServed={false} wakeLockSupported={false} />);
    expect(html).toContain('frames decoded full size, then scaled');
    expect(renderToStaticMarkup(<DiagnosticsOptions options={options(read())} session={session} showcaseServed={false} wakeLockSupported={false} />)).not.toContain('frames decoded');
  });
});
