import { describe, expect, test } from 'bun:test';
import { CLOSED_MOUTH } from '@voidfab/vulpine-voice-client/presentation';
import { testDouble } from './dom/harness';
import { renderToStaticMarkup } from 'react-dom/server';
import { RIG_BOB_MAX_PX } from '@voidfab/vulpine-voice-client/presentation';

import type { PortraitReading } from '../src/frame/types';
import { loadVigilClipRig, VULPI_MANIFEST } from '../src/portrait/clipRigLoad';
import { portraitLifeStyle, PortraitScreen } from '../src/portrait/PortraitScreen';
import { DEFAULT_CLIPS_PATH, portraitSetting } from '../src/portrait/portraitSetting';
import type { VigilRig } from '../src/portrait/rig';


const origin = 'http://127.0.0.1:28794';

describe('portraitSetting: which rig the support portrait draws', () => {
  test('the faces by default, and for an unknown kind', () => {
    expect(portraitSetting({ env: {}, search: '', origin })).toEqual({ kind: 'portrait' });
    expect(portraitSetting({ env: { VITE_VULPINE_VIGIL_PORTRAIT: 'hologram' }, search: '', origin })).toEqual({ kind: 'portrait' });
  });

  test('clip from the build env reads vigil_serve\'s /clips on the page\'s own origin unless a folder is named', () => {
    expect(DEFAULT_CLIPS_PATH).toBe('/clips');
    expect(portraitSetting({ env: { VITE_VULPINE_VIGIL_PORTRAIT: 'clip' }, search: '', origin })).toEqual({ kind: 'clip', folder: `${origin}/clips` });
    expect(portraitSetting({ env: { VITE_VULPINE_VIGIL_PORTRAIT: ' CLIP ', VITE_VULPINE_VIGIL_CLIPS: 'http://127.0.0.1:9000/vulpi/' }, search: '', origin }))
      .toEqual({ kind: 'clip', folder: 'http://127.0.0.1:9000/vulpi' });
  });

  test('the URL wins for one page load, both ways', () => {
    expect(portraitSetting({ env: {}, search: '?portrait=clip', origin })).toEqual({ kind: 'clip', folder: `${origin}/clips` });
    expect(portraitSetting({ env: { VITE_VULPINE_VIGIL_PORTRAIT: 'clip' }, search: '?portrait=portrait', origin })).toEqual({ kind: 'portrait' });
    expect(portraitSetting({ env: { VITE_VULPINE_VIGIL_PORTRAIT: 'clip', VITE_VULPINE_VIGIL_CLIPS: '/a' }, search: '?clips=/rigs/vulpi', origin }))
      .toEqual({ kind: 'clip', folder: `${origin}/rigs/vulpi` });
  });

  test('a folder that is not http(s) refuses the clip rig (the faces draw)', () => {
    expect(portraitSetting({ env: {}, search: '?portrait=clip&clips=javascript:alert(1)', origin })).toEqual({ kind: 'portrait' });
    expect(portraitSetting({ env: { VITE_VULPINE_VIGIL_PORTRAIT: 'clip', VITE_VULPINE_VIGIL_CLIPS: 'file:///Users/x' }, search: '', origin })).toEqual({ kind: 'portrait' });
  });

  test('the old VITE_CODEC_* spelling is not read for these new names', () => {
    expect(portraitSetting({ env: { VITE_CODEC_PORTRAIT: 'clip' }, search: '', origin })).toEqual({ kind: 'portrait' });
  });
});

function fakeFetch(routes: Record<string, { status?: number; body?: string; type?: string }>) {
  const asked: string[] = [];
  const impl = testDouble<typeof fetch>(async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    const hit = routes[url];
    if (!hit) return new Response('not found', { status: 404 });
    return new Response(hit.body ?? '', { status: hit.status ?? 200, headers: { 'content-type': hit.type ?? 'application/octet-stream' } });
  });
  return { asked, impl };
}

describe('loadVigilClipRig: the rig, or the faces with the reason', () => {
  const base = `${origin}/clips`;
  test('a folder with a theme.json draws its theme', async () => {
    const theme = { name: 'vulpi', viewBox: { width: 320, height: 320 }, states: { idle: ['idle.apng'] } };
    const { impl } = fakeFetch({ [`${base}/theme.json`]: { body: JSON.stringify(theme), type: 'application/json' } });
    const loaded = await loadVigilClipRig(base, impl);
    expect(loaded.rig).toMatchObject({ kind: 'clip', baseUrl: base, manifest: { id: 'vulpi' } });
    expect(loaded.note).toContain('theme.json');
  });

  test('no theme.json but the neutral clip answers: the committed v4 table over the folder', async () => {
    const { asked, impl } = fakeFetch({ [`${base}/assets/idle.apng`]: { type: 'image/apng' } });
    const loaded = await loadVigilClipRig(base, impl);
    expect(loaded.rig).toMatchObject({ manifest: VULPI_MANIFEST, baseUrl: base });
    expect(asked).toEqual([`GET ${base}/theme.json`, `GET ${base}/vulpine-webp.json`, `HEAD ${base}/assets/idle.apng`]);
  });

  test('nothing served (no --clips-dir), or a dev server\'s HTML fallback: no rig, the faces draw', async () => {
    expect((await loadVigilClipRig(base, fakeFetch({}).impl)).rig).toBeNull();
    const html = fakeFetch({
      [`${base}/theme.json`]: { body: '<!doctype html>', type: 'text/html' },
      [`${base}/assets/idle.apng`]: { body: '<!doctype html>', type: 'text/html; charset=utf-8' },
    });
    const loaded = await loadVigilClipRig(base, html.impl);
    expect(loaded.rig).toBeNull();
    expect(loaded.note).toContain('not served');
  });
});

describe('the speaking bob on a clip rig', () => {
  const rig: VigilRig = { kind: 'clip', manifest: VULPI_MANIFEST, baseUrl: '/clips' };
  const base: PortraitReading = { set: { base: 'b.png', mouth1: 'm1.png', mouth2: 'm2.png' }, name: 'Vulpi', level: 0, active: true, state: 'speaking', rig };
  const still = { blink: 0, gaze: { x: 0, y: 0 }, breath: 0, sway: 0, moodWeight: 0, beat: null };

  test('the lift moves the art up by whole pixels; no lift, no transform', () => {
    expect(portraitLifeStyle(still)).toBeUndefined();
    expect(portraitLifeStyle(still, RIG_BOB_MAX_PX)).toEqual({ transform: `translate(0px, -${RIG_BOB_MAX_PX}px)` });
  });

  test('a speaking fox with an open mouth is drawn lifted; the effects canvas moves with it', () => {
    const mouth: PortraitReading['mouth'] = { ...CLOSED_MOUTH, open: 1, shape: 2, playing: true };
    const html = renderToStaticMarkup(<PortraitScreen reading={{ ...base, mouth, effect: { kind: 'ascii' } }} role="support" tick={0} reducedMotion={false} />);
    const lifts = [...html.matchAll(/translate\(-?\d+px, (-?\d+)px\)/g)].map((m) => Number(m[1]));
    expect(lifts.length).toBe(2);
    for (const y of lifts) expect(y).toBeLessThanOrEqual(-RIG_BOB_MAX_PX + 2);
    expect(html).toContain('class="asciiPass portraitEffect"');
  });

  test('no bob under reduced motion, nor for the faces', () => {
    const mouth: PortraitReading['mouth'] = { ...CLOSED_MOUTH, open: 1, shape: 2, playing: true };
    expect(renderToStaticMarkup(<PortraitScreen reading={{ ...base, mouth }} role="support" tick={0} reducedMotion />)).not.toContain('translate(');
    const faces = renderToStaticMarkup(<PortraitScreen reading={{ ...base, rig: undefined, mouth }} role="support" tick={0} reducedMotion={false} />);
    for (const m of faces.matchAll(/translate\(-?\d+px, (-?\d+)px\)/g)) expect(Number(m[1])).toBeGreaterThan(-RIG_BOB_MAX_PX);
  });
});
