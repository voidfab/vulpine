import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsLoading } from '../src/operations/SettingsLoading';
import { installDom, waitFor, type Dom } from './dom/harness';

const noop = () => {};

describe('the default settings download is not the legacy Operations interface', () => {
  test('Minimal has neutral settings copy and its own layout before the chunk arrives', () => {
    const html = renderToStaticMarkup(<SettingsLoading presentation="minimal" onClose={noop} />);
    expect(html).toContain('aria-label="Loading Settings"');
    expect(html).toContain('<h2>Settings</h2>');
    expect(html).toContain('Loading settings…');
    expect(html).toContain('minimalLoadingOverlay');
    expect(html).not.toContain('operationsModal');
    expect(html).not.toContain('Operations');
  });

  test('explicit legacy presentation keeps the existing loading contract', () => {
    const html = renderToStaticMarkup(<SettingsLoading presentation="legacy" onClose={noop} />);
    expect(html).toContain('aria-label="Loading Operations"');
    expect(html).toContain('operationsModal');
    expect(html).toContain('Loading Operations…');
  });
});

describe('settings loading owns keyboard focus and is cancellable', () => {
  let dom: Dom;
  beforeAll(async () => { dom = await installDom(); });
  afterAll(async () => { await dom.uninstall(); });

  async function open() {
    function Page() {
      const [shown, setShown] = useState(false);
      return <><button id="settings-opener" onClick={() => setShown(true)}>Settings</button>{shown && <SettingsLoading presentation="minimal" onClose={() => setShown(false)} />}</>;
    }
    const page = await dom.render(<Page />);
    const opener = page.host.querySelector<HTMLButtonElement>('#settings-opener')!;
    opener.focus();
    opener.click();
    await waitFor(() => page.host.querySelector('[role="dialog"]') !== null);
    return { page, opener };
  }

  test('Escape cancels the download dialog and restores the connected opener', async () => {
    const { page, opener } = await open();
    const close = page.host.querySelector<HTMLButtonElement>('[role="dialog"] button')!;
    await waitFor(() => dom.document.activeElement === close);
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(dom.document.activeElement === close).toBe(true);
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await waitFor(() => page.host.querySelector('[role="dialog"]') === null);
    expect(dom.document.activeElement === opener).toBe(true);
    page.unmount();
  });

  test('the close button cancels without waiting for network completion', async () => {
    const { page, opener } = await open();
    page.host.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click();
    await waitFor(() => page.host.querySelector('[role="dialog"]') === null);
    expect(dom.document.activeElement === opener).toBe(true);
    page.unmount();
  });
});
