import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { OpenOnShowSwitch } from '../src/operations/sections/SessionOptions';
import type { VigilOptions } from '../src/operations/vigilOptions';
import { openOnShowLine, openOnShowParam, showOpens, useShowOpens } from '../src/render/openOnShow';
import { persistVigilSetting, readVigilSettings, SETTING_KEYS, storedOpenOnShow, type PanelPlacement, type SettingsStorage } from '../src/settings';
import { installDom, waitFor, type Dom } from './dom/harness';
import { installFakeVigilGateway, loadVigilMainForTest } from './dom/sessionHarness';

function memoryStorage(seed: Record<string, string> = {}): SettingsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(seed));
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
}

describe('what a new panel opens', () => {
  test('only the closed log, only when panels draw there alone, only with the switch on', () => {
    const cases: [boolean, PanelPlacement, boolean, 'log' | null][] = [
      [true, 'inline', false, 'log'],
      [true, 'inline', true, null],
      [true, 'both', false, null],
      [true, 'floating', false, null],
      [false, 'inline', false, null],
    ];
    for (const [openOnShow, placement, logOpen, opens] of cases) {
      expect(showOpens({ openOnShow, placement, logOpen }), `${openOnShow} ${placement} ${logOpen}`).toBe(opens);
    }
    expect(openOnShowLine(true)).toContain('opens the conversation log');
    expect(openOnShowLine(false)).toContain('Off');
  });
});

describe('the setting: on unless turned off, remembered, mirrored by the URL', () => {
  test('ships on; ?openOnShow=0 or a stored off turns it off; the URL carries only the off', () => {
    expect(storedOpenOnShow({ search: '', storage: memoryStorage() })).toBe(true);
    expect(storedOpenOnShow({ search: '?openOnShow=0', storage: memoryStorage() })).toBe(false);
    expect(storedOpenOnShow({ search: '?openOnShow=on', storage: memoryStorage({ [SETTING_KEYS.openOnShow]: '{"on":false}' }) })).toBe(true);
    expect(storedOpenOnShow({ search: '', storage: memoryStorage({ [SETTING_KEYS.openOnShow]: '{"on":false}' }) })).toBe(false);
    expect(openOnShowParam('?openOnShow=maybe')).toBeNull();
    const storage = memoryStorage();
    const settings = { ...readVigilSettings({ env: {}, search: '?frame=restored', origin: 'http://127.0.0.1:5173', storage }), openOnShow: false };
    const search = persistVigilSetting('openOnShow', settings, { storage, location: { pathname: '/', search: '?frame=restored', hash: '' }, history: null });
    expect(search).toBe('?frame=restored&openOnShow=0');
    expect(storage.data.get(SETTING_KEYS.openOnShow)).toBe('{"on":false}');
    expect(persistVigilSetting('openOnShow', { ...settings, openOnShow: true }, { storage, location: { pathname: '/', search, hash: '' }, history: null })).toBe('?frame=restored');
  });
});

describe('the page', () => {
  let dom: Dom;
  beforeAll(async () => { dom = await installDom('http://127.0.0.1:5173/'); });
  afterAll(async () => { await dom.uninstall(); });

  test('Session → Panel → Open on a show is a labeled switch, on, that reaches the options', async () => {
    const turned: [string, unknown][] = [];
    const stand = { settings: { openOnShow: true }, update: (name: string, value: unknown) => turned.push([name, value]) };
    const options = /* SAFETY: test double supplies fields exercised by this case */ stand as unknown;
    const page = await dom.render(<OpenOnShowSwitch options={/* SAFETY: test fixture narrows runtime value to asserted type */ options as VigilOptions} />);
    const box = page.host.querySelector<HTMLInputElement>('#vigil-open-on-show')!;
    expect(box.checked).toBe(true);
    expect(page.host.textContent).toContain('Open on a show');
    box.click();
    expect(turned).toEqual([['openOnShow', false]]);
    page.unmount();
  });

  test('each new render id opens the closed log once; the same id again, or a closed log by choice, does not', async () => {
    const opened: string[] = [];
    function Probe({ renderId, logOpen, openOnShow }: { renderId: string | null; logOpen: boolean; openOnShow: boolean }) {
      useShowOpens(renderId, { openOnShow, placement: 'inline', logOpen }, () => opened.push(renderId ?? '?'));
      return null;
    }
    const page = await dom.render(<Probe renderId={null} logOpen={false} openOnShow />);
    page.rerender(<Probe renderId="r1" logOpen={false} openOnShow />);
    await waitFor(() => opened.length === 1, 2000, 'the first show');
    page.rerender(<Probe renderId="r1" logOpen={false} openOnShow />);
    page.rerender(<Probe renderId="r2" logOpen={false} openOnShow={false} />);
    page.rerender(<Probe renderId="r3" logOpen={false} openOnShow />);
    await waitFor(() => opened.length === 2, 2000, 'the third show');
    expect(opened).toEqual(['r1', 'r3']);
    page.unmount();
  });

  test('the page wires it: App opens the closed conversation log on a new inline render and respects openOnShow=0', async () => {
    const gateway = installFakeVigilGateway();
    try {
      const { App } = await loadVigilMainForTest();

      window.localStorage.clear();
      window.history.replaceState(null, '', '/?frame=restored&panels=inline');
      const onPage = await dom.render(<App />);
      await waitFor(() => gateway.latest() !== null, 1500, 'openOnShow socket');
      const socket1 = gateway.latest()!;
      socket1.openAndHandshake();
      await waitFor(() => gateway.sentOf('start_session').length >= 1, 1500, 'session started');
      expect(onPage.host.querySelector('.transcriptDrawer')).toBeNull();

      socket1.receive({
        type: 'render',
        render_id: 'r-open-1',
        kind: 'bar.v1',
        status: 'complete',
        data: { series: [{ label: 'a', values: [3] }] },
      });
      await waitFor(() => onPage.host.querySelector('.transcriptDrawer') !== null, 1500, 'transcript drawer opened on render');
      onPage.unmount();

      const socketsBeforeOff = gateway.sockets.length;
      const receiptsBeforeOff = gateway.sentOf('render_receipt').length;
      window.history.replaceState(null, '', '/?frame=restored&panels=inline&openOnShow=0');
      const offPage = await dom.render(<App />);
      await waitFor(() => gateway.sockets.length > socketsBeforeOff, 1500, 'openOnShow=0 socket');
      const socket2 = gateway.latest()!;
      socket2.openAndHandshake();
      await waitFor(() => gateway.sentOf('start_session').length >= 2, 1500, 'second session started');
      socket2.receive({
        type: 'render',
        render_id: 'r-closed-2',
        kind: 'bar.v1',
        status: 'complete',
        data: { series: [{ label: 'a', values: [5] }] },
      });
      await waitFor(
        () => gateway.sentOf('render_receipt').length > receiptsBeforeOff,
        1500,
        'render receipt with openOnShow=0',
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(offPage.host.querySelector('.transcriptDrawer')).toBeNull();
      offPage.unmount();
    } finally {
      gateway.restore();
    }
  });
});
