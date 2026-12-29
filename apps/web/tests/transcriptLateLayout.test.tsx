import { expect, test } from 'bun:test';
import React, { useEffect } from 'react';
import { TranscriptDrawer } from '../src/TranscriptDrawer';
import { installDom, waitFor } from './dom/harness';

const noop = () => {};
test('late formatter or panel layout follows the drawer only until the reader pauses', async () => {
  const dom = await installDom();
  const saved = globalThis.ResizeObserver;
  const callbacks: ResizeObserverCallback[] = [];
  let disconnected = 0;
  class ControlledResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
    observe() {} unobserve() {} disconnect() { disconnected += 1; }
  }
  globalThis.ResizeObserver = ControlledResizeObserver;
  let settled = false;
  function Reader() {
    useEffect(() => { settled = true; }, []);
    return <TranscriptDrawer lines={[{ speaker: 'You', text: 'Retained question', at: '14:30' }]} liveCaption="" onClose={noop} onCopy={noop} />;
  }
  try {
    const mounted = await dom.render(<Reader />);
    await waitFor(() => settled);
    const scroller = mounted.host.querySelector<HTMLDivElement>('.clScroller')!;
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 },
    });
    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
    const resized = () => { for (const callback of callbacks) callback([], /* SAFETY: test fixture narrows runtime value to asserted type */ {} as ResizeObserver); };
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1400 });
    resized();
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = 90;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1600 });
    resized();
    expect(scroller.scrollTop).toBe(90);
    mounted.host.querySelector<HTMLButtonElement>('[data-action="latest"]')!.click();
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1800 });
    resized();
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(scroller.scrollHeight - scroller.clientHeight);
    mounted.unmount();
    expect(disconnected).toBe(1);
  } finally {
    globalThis.ResizeObserver = saved;
    await dom.uninstall();
  }
});
