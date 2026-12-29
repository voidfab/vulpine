import { afterAll, beforeAll, expect, test } from 'bun:test';
import { useEffect } from 'react';
import { TranscriptDrawer } from '../src/TranscriptDrawer';
import type { TranscriptLine } from '../src/session/useVigilSession';
import { installDom, waitFor, type Dom } from './dom/harness';

let dom: Dom;
beforeAll(async () => { dom = await installDom(); });
afterAll(async () => { await dom.uninstall(); });
const noop = () => {};
const lines: TranscriptLine[] = [{ speaker: 'You', text: 'Earlier question', at: '14:30' }];

test('streaming preserves the reader position until they return to the bottom', async () => {
  const settledCaptions: string[] = [];
  function StreamingDrawer({ text }: { text: string }) {
    useEffect(() => { settledCaptions.push(text); }, [text]);
    return <TranscriptDrawer lines={lines} liveCaption={text} onCopy={noop} onClose={noop} />;
  }
  const drawer = (text: string) => <StreamingDrawer text={text} />;
  const mounted = await dom.render(drawer('first partial'));
  await waitFor(() => Boolean(mounted.host.querySelector('.clScroller')));
  const scroller = /* SAFETY: test double models host platform interface */ mounted.host.querySelector('.clScroller') as HTMLDivElement;
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 200 },
  });
  mounted.rerender(drawer('following the live reply'));
  await waitFor(() => mounted.host.textContent?.includes('following the live reply') === true);
  await waitFor(() => scroller.scrollTop >= 800);

  scroller.scrollTop = 200;
  scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
  mounted.rerender(drawer('new words while reading history'));
  await waitFor(() => mounted.host.textContent?.includes('new words while reading history') === true);
  await waitFor(() => settledCaptions.at(-1) === 'new words while reading history');
  expect(scroller.scrollTop).toBe(200);

  scroller.scrollTop = 800;
  scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1200 });
  mounted.rerender(drawer('following again'));
  await waitFor(() => scroller.scrollTop >= 1000);
  mounted.unmount();
});
