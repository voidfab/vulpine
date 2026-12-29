import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import { VoiceCatalog, voiceCatalog } from '../src/index';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src');

const OPTIONS = [
  { id: 'af_bella', label: 'Bella', group: 'American', percent: 1 },
  { id: 'bf_emma', label: 'Emma', group: 'British', percent: 0.4 },
  { id: 'af_sarah', label: 'Sarah', group: 'American', percent: 0.2 },
];

describe('voiceCatalog', () => {
  test('groups options in first-seen order and clamps percent', () => {
    const model = voiceCatalog({
      status: 'loading',
      options: [
        ...OPTIONS,
        { id: 'xx', label: 'X', group: 'Other', percent: 4 },
        { id: 'yy', label: 'Y', group: 'Other', percent: Number.NaN },
      ],
    });
    expect(model.disabled).toBe(true);
    expect(model.groups.map((group) => group.id)).toEqual(['American', 'British', 'Other']);
    expect(model.groups[0]?.options.map((option) => option.id)).toEqual(['af_bella', 'af_sarah']);
    expect(model.groups[2]?.options.map((option) => option.percent)).toEqual([1, 0]);
  });

  test('ready enables; error keeps a message; loading has no error', () => {
    expect(voiceCatalog({ status: 'ready' }).disabled).toBe(false);
    expect(voiceCatalog({ status: 'loading' }).error).toBeNull();
    expect(voiceCatalog({ status: 'error' }).error).toBe('error');
    expect(voiceCatalog({ status: 'error', error: 'Retry load' }).error).toBe('Retry load');
  });
});

describe('VoiceCatalog', () => {
  test('exposes grouped options and load status without WASM', () => {
    const html = renderToStaticMarkup(
      <VoiceCatalog status="loading" options={OPTIONS} />,
    );
    expect(html).toContain('data-chrome="voice-catalog"');
    expect(html).toContain('data-status="loading"');
    expect(html).toContain('data-disabled="true"');
    expect(html).toContain('data-group="American"');
    expect(html).toContain('data-group="British"');
    expect(html).toContain('data-option-id="af_bella"');
    expect(html).toContain('data-percent="0.4"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('wasm');
    expect(html).not.toContain('from_pretrained');
  });
});

describe('voice catalog source', () => {
  test('does not adopt Kokoro WASM or Hub', () => {
    const catalog = readFileSync(join(SRC_DIR, 'catalog.ts'), 'utf8');
    const chrome = readFileSync(join(SRC_DIR, 'VoiceCatalog.tsx'), 'utf8');
    for (const src of [catalog, chrome]) {
      expect(src).not.toContain('Kokoro');
      expect(src).not.toContain('wasm');
      expect(src).not.toContain('huggingface');
      expect(src).not.toContain('from_pretrained');
    }
  });
});
