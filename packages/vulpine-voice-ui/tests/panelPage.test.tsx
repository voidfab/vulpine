import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import { ConnectionsPage, PanelPage } from '../src/index';

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(HERE, '../src/panels/panels.css'), 'utf8');
const RETRO = {
  name: 'retro-weather',
  title: 'Retro weather',
  summary: 'Retro weather, a web page.',
  url: 'https://weather.com/retro/',
};

describe('the page panel', () => {
  test('the page loads in a sandboxed frame inside the card frame', () => {
    const html = renderToStaticMarkup(PanelPage({ spec: RETRO }) ?? <></>);
    expect(html).toContain('class="pnlCard pnlPage" data-kind="page.v1" data-page="retro-weather"');
    expect(html).toContain('aria-label="Retro weather, a web page."');
    expect(html).toContain('<h3 class="pnlTitle">Retro weather</h3>');
    expect(html).toContain('<p class="pnlSubtitle">weather.com</p>');
    expect(html).toContain('src="https://weather.com/retro/"');
    expect(html).toContain('sandbox="allow-scripts allow-same-origin"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('allow=""');
    expect(html).not.toContain('allow-top-navigation');
    expect(html).not.toContain('allow-popups');
    expect(CSS).toContain('.pnlPage .pnlPageFrame {');
  });

  test('a body the contract refuses draws nothing', () => {
    expect(PanelPage({ spec: { ...RETRO, url: 'javascript:alert(1)' } })).toBeNull();
    expect(PanelPage({ spec: { ...RETRO, extra: 1 } })).toBeNull();
    expect(PanelPage({ spec: 'https://weather.com/retro/' })).toBeNull();
    expect(PanelPage({ spec: Object.assign(Object.create({ sandbox: 'allow-popups' }), RETRO) })).toBeNull();
  });

  test('a page on the frontend\'s own origin is not framed: there it could take its sandbox off', () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'location');
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://vigil.example' } });
    try {
      expect(PanelPage({ spec: { ...RETRO, url: 'https://vigil.example/live2d/page' } })).toBeNull();
      expect(PanelPage({ spec: { ...RETRO, url: 'https://VIGIL.example:443/' } })).toBeNull();
      expect(PanelPage({ spec: { ...RETRO, url: 'https://vigil.example:8443/' } })).not.toBeNull();
      expect(PanelPage({ spec: RETRO })).not.toBeNull();
    } finally {
      if (before) Object.defineProperty(globalThis, 'location', before);
      else Reflect.deleteProperty(globalThis, 'location');
    }
  });

  test('ignores untrusted look values with control characters or lone surrogates', () => {
    const html = renderToStaticMarkup(
      Reflect.apply(PanelPage, undefined, [{ spec: RETRO, look: 'bogus\x1b[31m\uD800' }]) ?? <></>,
    );
    expect(html).not.toContain('data-panel-look');
    expect(html).not.toContain('bogus');
  });

  test('ConnectionsPage initialOpen sanitizes keys so unsanitized initialOpen matches sanitized row ids cleanly', () => {
    const html = renderToStaticMarkup(
      <ConnectionsPage
        view={{
          source: 'this_mac',
          rows: [
            {
              id: '\x1b[31malpha',
              label: 'Alpha',
              state: 'not_set_up',
              unlocks: 'U',
              tools: [],
              action: 'Connect',
              guide: 'README.md',
              steps: ['Step 1'],
            },
          ],
          left: 1,
          all_set: false,
          summary: 's',
        }}
        initialOpen={['\x1b[31malpha']}
      />,
    );
    expect(html).toContain('data-connection="alpha"');
    expect(html).toContain('data-open="true"');
    expect(html).toContain('data-connection-how="alpha"');
  });
});
