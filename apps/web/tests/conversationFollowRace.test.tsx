import { afterEach, beforeEach, expect, test } from 'bun:test';
import React from 'react';
import { useConversationFollow } from '../src/useConversationFollow';
import { installDom, waitFor, type Dom } from './dom/harness';

let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });

function Reader() {
  const follow = useConversationFollow('unchanged content identity');
  return <>
    <input aria-label="Unsent draft" defaultValue="Keep my draft" />
    <output>{follow.following ? 'Following latest' : 'Reading history'}</output>
    <div ref={follow.scrollerRef} onScroll={follow.onScroll} data-reader>
      <div ref={follow.contentRef}>A streamed conversation with deferred layout.</div>
    </div>
    <button type="button" onClick={follow.jumpToLatest}>Jump to latest</button>
  </>;
}

test('a queued automatic scroll does not detach follow when content grows before resize delivery', async () => {
  const saved = globalThis.ResizeObserver;
  const callbacks: ResizeObserverCallback[] = [];
  class ControlledResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ControlledResizeObserver;
  try {
    const mounted = await dom.render(<Reader />);
    const scroller = mounted.host.querySelector<HTMLDivElement>('[data-reader]')!;
    const draft = mounted.host.querySelector<HTMLInputElement>('input')!;
    let height = 600;
    let top = 0;
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, value: 200 },
      scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - 200)); } },
    });
    const resized = () => { for (const callback of callbacks) callback([], /* SAFETY: test fixture narrows runtime value to asserted type */ {} as ResizeObserver); };
    resized();
    expect(top).toBe(400);
    draft.focus();
    height = 1000;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    resized();
    expect(top).toBe(800);
    await waitFor(() => mounted.host.querySelector('output')?.textContent === 'Following latest');
    expect(dom.document.activeElement === draft).toBe(true);
    expect(draft.value).toBe('Keep my draft');

    height = 1200;
    scroller.scrollTop = 140;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    resized();
    expect(top).toBe(140);
    await waitFor(() => mounted.host.querySelector('output')?.textContent === 'Reading history');

    mounted.host.querySelector<HTMLButtonElement>('button')!.click();
    expect(top).toBe(1000);
    height = 1400;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    resized();
    expect(top).toBe(1200);
    await waitFor(() => mounted.host.querySelector('output')?.textContent === 'Following latest');
    expect(dom.document.activeElement === draft).toBe(true);
    expect(draft.value).toBe('Keep my draft');
  } finally {
    globalThis.ResizeObserver = saved;
  }
});
