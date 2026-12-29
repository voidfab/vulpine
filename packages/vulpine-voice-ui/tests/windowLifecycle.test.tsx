import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import { QUIT_MODES, WindowLifecycle, describeWindowLifecycle } from '../src/index';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src');

describe('describeWindowLifecycle', () => {
  test('emits QuitMode and WindowOptions field names as closed rows', () => {
    expect(QUIT_MODES).toEqual(['default', 'last-window-closed', 'explicit']);
    const rows = describeWindowLifecycle({
      quitMode: 'last-window-closed',
      app_id: 'com.voidfab.vulpine',
      is_movable: false,
    });
    expect(rows.map((row) => row.id)).toEqual([
      'quitMode',
      'window_bounds',
      'titlebar',
      'focus',
      'show',
      'kind',
      'is_movable',
      'is_resizable',
      'is_minimizable',
      'display_id',
      'window_background',
      'app_id',
      'window_min_size',
      'window_decorations',
      'tabbing_identifier',
    ]);
    expect(rows.find((row) => row.id === 'quitMode')?.value).toBe('last-window-closed');
    expect(rows.find((row) => row.id === 'is_movable')?.value).toBe('false');
    expect(rows.find((row) => row.id === 'app_id')?.value).toBe(
      'com.voidfab.vulpine',
    );
  });
});

describe('WindowLifecycle', () => {
  test('exposes quit mode as data without vendoring Lucie', () => {
    const html = renderToStaticMarkup(<WindowLifecycle quitMode="explicit" />);
    expect(html).toContain('data-chrome="window-lifecycle"');
    expect(html).toContain('data-quit-mode="explicit"');
    expect(html).toContain('data-row="titlebar"');
  });
});

describe('window lifecycle source', () => {
  test('does not import Lucie or GPUI', () => {
    const windowSrc = readFileSync(join(SRC_DIR, 'window.ts'), 'utf8');
    const chrome = readFileSync(join(SRC_DIR, 'WindowLifecycle.tsx'), 'utf8');
    for (const src of [windowSrc, chrome]) {
      expect(src).not.toContain('lucie');
      expect(src).not.toContain('gpui');
      expect(src).not.toContain('objc');
    }
  });
});
