import { afterEach, beforeEach, expect, test } from 'bun:test';
import React from 'react';
import { useVigilOptions } from '../src/operations/vigilOptions';
import { SETTING_KEYS } from '../src/settings';
import { installDom, waitFor, type Dom } from './dom/harness';
import { flushUiFixture } from './dom/uiFixtureEvidence';

const noop = () => {};
const session: Parameters<typeof useVigilOptions>[0] = { reportRig: noop, applyObserveSwitch: () => true, onAvatarAction: () => noop, setMotionPlan: noop, applyRoom: () => true };
let dom: Dom;
let originalFetch: typeof fetch;
beforeEach(async () => { originalFetch = globalThis.fetch; dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); globalThis.fetch = originalFetch; });

for (const kind of ['clip', 'live2d'] as const) {
  test(`${kind}: explicit reload of the same source retries instead of reusing a stale error`, async () => {
    dom.window.localStorage.setItem(SETTING_KEYS.portrait, JSON.stringify({ kind, folder: '/fixture-clips', model: '/fixture.model3.json' }));
    const urls: string[] = [];
    globalThis.fetch = /* SAFETY: test fixture narrows runtime value to asserted type */ (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response('Controlled missing model', { status: 404 });
    }) as typeof fetch;
    let latest: ReturnType<typeof useVigilOptions> | null = null;
    const seen: { revision: number; status: string }[] = [];
    function Probe({ requested, revision }: { requested: boolean; revision: number }) {
      latest = useVigilOptions(session, noop, requested, revision);
      seen.push({ revision, status: latest.portraitStatus });
      return null;
    }
    const root = await dom.render(<Probe requested={false} revision={0} />);
    expect(urls).toEqual([]);
    root.rerender(<Probe requested revision={1} />);
    await waitFor(() => urls.length > 0 && Boolean(latest && !latest.portraitStatus.startsWith('loading')), 500, 'first controlled load');
    const count = () => urls.filter((url) => url.endsWith(kind === 'clip' ? '/theme.json' : '/fixture.model3.json')).length;
    const before = count();
    expect(before).toBe(1);
    root.rerender(<Probe requested revision={2} />);
    await waitFor(() => count() > before, 300, 'explicit same-source retry');
    expect(seen.find((entry) => entry.revision === 2)?.status.startsWith('loading')).toBe(true);
    root.rerender(<Probe requested={false} revision={2} />);
    await waitFor(() => latest?.supportRig === undefined, 500, 'unloaded source');
  });

  test(`${kind}: hiding or unloading aborts an in-flight metadata request`, async () => {
    dom.window.localStorage.setItem(SETTING_KEYS.portrait, JSON.stringify({ kind, folder: '/fixture-clips', model: '/fixture.model3.json' }));
    const signals: (AbortSignal | null | undefined)[] = [];
    globalThis.fetch = /* SAFETY: test fixture narrows runtime value to asserted type */ ((_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Controlled cancellation', 'AbortError')), { once: true });
      });
    }) as typeof fetch;
    function Probe({ requested }: { requested: boolean }) {
      useVigilOptions(session, noop, requested, 1);
      return null;
    }
    const root = await dom.render(<Probe requested />);
    await waitFor(() => signals.length > 0);
    expect(Boolean(signals[0])).toBe(true);
    root.rerender(<Probe requested={false} />);
    await waitFor(() => signals[0]?.aborted === true, 300, 'metadata request cancellation');
    await flushUiFixture();
  });
}
