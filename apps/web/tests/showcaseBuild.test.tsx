import { describe, expect, test } from 'bun:test';
import { testVigilOptions } from './dom/harness';
import { existsSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import viteConfig from '../vite.config';
import { SHOWCASE_SERVED, VIGIL_PAGES } from '../src/pages';
import { DiagnosticsOptions, showcaseHref } from '../src/operations/sections/DiagnosticsOptions';
import type { VigilOptions } from '../src/operations/vigilOptions';
import { clipsFolderParam } from '../src/portrait/clipRigLoad';
import { DEFAULT_CLIPS_PATH } from '../src/portrait/portraitSetting';
import { readVigilSettings } from '../src/settings';

const SERVED = 'http://127.0.0.1:28794';
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the build', () => {
  test('has the app, the showcase and the door page, from the one list the links read', () => {
    const input = /* SAFETY: test fixture narrows runtime value to asserted type */ viteConfig.build?.rolldownOptions?.input as Record<string, string>;
    expect(Object.keys(input)).toEqual(['index', 'showcase', 'door']);
    for (const [name, file] of Object.entries(VIGIL_PAGES)) expect(input[name]!.endsWith(`/apps/web/${file}`)).toBe(true);
    expect(existsSync(new URL('../showcase.html', import.meta.url))).toBe(true);
    expect(SHOWCASE_SERVED).toBe(true);
  });

  test("the showcase page's head names Vigil and carries Vigil's icon, which the build ships from public/", () => {
    const head = source('../showcase.html');
    expect(head).toContain('<title>Vigil Frames</title>');
    expect(head).toContain('<link rel="icon" href="/vigil-icon.svg" type="image/svg+xml"/>');
    expect(existsSync(new URL('../public/vigil-icon.svg', import.meta.url))).toBe(true);
    expect(head).toContain('<script type="module" src="/src/showcase/main.tsx"></script>');
  });

  test('no showcase link waits for a dev server: Diagnostics defaults to SHOWCASE_SERVED', () => {
    expect(source('../src/operations/sections/DiagnosticsOptions.tsx')).not.toContain('import.meta.env.DEV');
  });
});

const optionsWith = (portrait: VigilOptions['settings']['portrait']): VigilOptions => testVigilOptions({
  settings: { ...readVigilSettings({ env: {}, search: '', origin: SERVED, storage: null }), portrait },
});
const vigil = { connected: true, diagnostics: [], offersControl: () => false };

describe('Operations → Diagnostics → Presentation: the showcase link', () => {
  test('shows on a built page (no prop: the build ships the showcase), and not where the showcase is not served', () => {
    const built = renderToStaticMarkup(<DiagnosticsOptions options={optionsWith({ kind: 'portrait', folder: DEFAULT_CLIPS_PATH })} session={vigil} wakeLockSupported={false} />);
    expect(built).toContain('href="/showcase.html"');
    expect(built).toContain('>showcase</a>');
    const off = renderToStaticMarkup(<DiagnosticsOptions options={optionsWith({ kind: 'portrait', folder: DEFAULT_CLIPS_PATH })} session={vigil} showcaseServed={false} wakeLockSupported={false} />);
    expect(off).not.toContain('showcase.html');
    expect(off).not.toContain('tour.html');
  });

  test("carries the page's fox folder while the fox is the chosen portrait, read back through the showcase's own parser", () => {
    expect(showcaseHref({ kind: 'portrait', folder: '/clips' })).toBe('/showcase.html');
    expect(showcaseHref({ kind: 'clip', folder: '  ' })).toBe('/showcase.html');
    for (const folder of [DEFAULT_CLIPS_PATH, '/@fs/checkout/art/vulpi-v4', 'https://example.test/fox']) {
      const href = showcaseHref({ kind: 'clip', folder });
      const url = new URL(href, SERVED);
      expect(url.pathname).toBe('/showcase.html');
      expect(clipsFolderParam(url.search, SERVED)).toBe(new URL(folder, SERVED).href);
    }
    const fox = renderToStaticMarkup(<DiagnosticsOptions options={optionsWith({ kind: 'clip', folder: '/clips' })} session={vigil} wakeLockSupported={false} />);
    expect(fox).toContain('href="/showcase.html?clips=%2Fclips"');
  });
});
