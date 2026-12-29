import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';


const root = path.join(import.meta.dir, '..');

test('the web manifest is standalone, named, themed and its icons exist', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'public', 'manifest.webmanifest'), 'utf8'));
  expect(manifest).toMatchObject({ name: 'Vigil', short_name: 'Vigil', display: 'standalone', start_url: '/', scope: '/' });
  const html = await readFile(path.join(root, 'index.html'), 'utf8');
  const theme = html.match(/<meta name="theme-color" content="([^"]+)"/)?.[1];
  expect(manifest.theme_color).toBe(theme);
  expect(manifest.icons.length).toBeGreaterThan(0);
  for (const icon of manifest.icons) {
    expect(existsSync(path.join(root, 'public', icon.src))).toBe(true);
  }
});

test('index.html links the manifest beside the apple meta tags, and registers no service worker', async () => {
  const html = await readFile(path.join(root, 'index.html'), 'utf8');
  expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest"/>');
  expect(html.indexOf('rel="manifest"')).toBeGreaterThan(html.indexOf('apple-mobile-web-app-capable'));
  expect(html).not.toContain('serviceWorker');
});
