import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { useRef } from 'react';
import type { PluginReading } from '@voidfab/vulpine-voice-client/presentation';

import { useFreshPeek } from '../src/frame/parts';
import type { PortraitReading } from '../src/frame/types';
import { clipFrameScale } from '../src/portrait/clipFrames';
import { VULPI_MANIFEST, withRoamAfter } from '../src/portrait/clipRigLoad';
import { PortraitScreen, portraitLifeStyle, useBoxWidth } from '../src/portrait/PortraitScreen';
import type { VigilRig, VigilRigReport } from '../src/portrait/rig';
import { clipFetch, installDom, testDouble, waitFor, type Dom } from './dom/harness';


const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
let dom: Dom;
let realFetch: typeof fetch;
const clips = clipFetch();

beforeAll(async () => {
  dom = await installDom();
  realFetch = globalThis.fetch;
  globalThis.fetch = clips.fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await dom.uninstall();
});

function foxRig(folder: string, roamAfterMs?: number): Extract<VigilRig, { kind: 'clip' }> {
  const rig = { kind: 'clip' as const, manifest: VULPI_MANIFEST, baseUrl: `http://rig.test/${folder}` };
  return roamAfterMs === undefined ? rig : withRoamAfter(rig, roamAfterMs);
}

function reading(rig: VigilRig, state: PortraitReading['state'], onRig?: (report: VigilRigReport) => void): PortraitReading {
  return { set: face, name: 'Fox', level: 0, active: false, state, rig, ...(onRig ? { onRig } : {}) };
}

describe('the clip rig in a page (happy-dom)', () => {
  test('the rig report reaches onRig: the v4 table, the drawn state, the <img> decode path; a phase change reports again', async () => {
    const reports: VigilRigReport[] = [];
    const rig = foxRig('report');
    const page = await dom.render(<PortraitScreen reading={reading(rig, 'idle', (r) => reports.push(r))} role="support" tick={0} reducedMotion={false} />);
    await waitFor(() => reports.some((r) => r.state === 'idle'), 2000, 'an idle rig report');
    expect(reports.at(-1)).toEqual({ manifestId: 'vulpi v4', kind: 'clip', state: 'idle', decode: 'img', decodeMs: null });
    await waitFor(() => !!page.host.querySelector('img.rigClip'), 2000, 'the clip <img>');
    expect(clips.urls).toContain('http://rig.test/report/assets/idle.apng');
    expect(page.host.querySelector('img.rigClip')!.getAttribute('src')).toStartWith('blob:');
    page.rerender(<PortraitScreen reading={reading(rig, 'thinking', (r) => reports.push(r))} role="support" tick={1} reducedMotion={false} />);
    await waitFor(() => reports.at(-1)?.state === 'thinking', 2000, 'a thinking rig report');
    expect(page.host.querySelector('[data-rig-state]')!.getAttribute('data-rig-state')).toBe('thinking');
    page.unmount();
  });

  test('an idle rig prefetches what plays next (notification, then thinking) once the page is idle', async () => {
    const rig = foxRig('prefetch');
    const page = await dom.render(<PortraitScreen reading={reading(rig, 'idle')} role="support" tick={0} reducedMotion={false} />);
    await waitFor(() => clips.urls.includes('http://rig.test/prefetch/assets/thinking.apng'), 4000, 'the thinking prefetch');
    const asked = clips.urls.filter((u) => u.startsWith('http://rig.test/prefetch/'));
    expect(asked.slice(0, 3)).toEqual([
      'http://rig.test/prefetch/assets/idle.apng',
      'http://rig.test/prefetch/assets/notification.apng',
      'http://rig.test/prefetch/assets/thinking.apng',
    ]);
    page.unmount();
  });

  test('with a short roam wait the fox crosses the stage on its own timer, and a phase change ends the travel', async () => {
    const rig = foxRig('roam', 60);
    const page = await dom.render(<PortraitScreen reading={reading(rig, 'idle')} role="support" tick={0} reducedMotion={false} />);
    await waitFor(() => !!page.host.querySelector('[data-rig-travel]'), 2000, 'the roam travel');
    const stage = page.host.querySelector<HTMLElement>('.rigStage')!;
    expect(stage.getAttribute('data-rig-travel')).toBe('right');
    expect(page.host.querySelector('[data-rig-state]')!.getAttribute('data-rig-state')).toBe('roam');
    expect(stage.getAttribute('style') ?? '').toContain('22%');
    await waitFor(() => clips.urls.includes('http://rig.test/roam/assets/roam.apng'), 2000, 'the roam clip');
    page.rerender(<PortraitScreen reading={reading(rig, 'thinking')} role="support" tick={1} reducedMotion={false} />);
    await waitFor(() => !page.host.querySelector('[data-rig-travel]'), 2000, 'the travel to end');
    expect(page.host.querySelector('[data-rig-state]')!.getAttribute('data-rig-state')).toBe('thinking');
    page.unmount();
  });

  test('the default wait (45 s) does not roam within a second', async () => {
    const page = await dom.render(<PortraitScreen reading={reading(foxRig('still'), 'idle')} role="support" tick={0} reducedMotion={false} />);
    await waitFor(() => !!page.host.querySelector('img.rigClip'), 2000, 'the clip <img>');
    for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    expect(page.host.querySelector('[data-rig-travel]')).toBeNull();
    expect(page.host.querySelector('[data-rig-state]')!.getAttribute('data-rig-state')).toBe('idle');
    page.unmount();
  });
});

function Peek({ reading: r, holdMs }: { reading: PluginReading; holdMs: number }) {
  return <output>{useFreshPeek(r, holdMs)}</output>;
}

describe('effect timers in a page (happy-dom)', () => {
  test("a receipt's peek shows when the count rises and clears after its hold", async () => {
    const at = (count: number, line: string) => testDouble<PluginReading>({ count, line });
    const page = await dom.render(<Peek reading={at(0, '')} holdMs={80} />);
    expect(page.host.textContent).toBe('');
    page.rerender(<Peek reading={at(1, 'tier-2 sweep settled')} holdMs={80} />);
    await waitFor(() => page.host.textContent === 'tier-2 sweep settled', 1000, 'the peek');
    await waitFor(() => page.host.textContent === '', 1000, 'the peek to clear');
    page.unmount();
  });

  test('the portrait box is measured before paint, and its width picks the snapshot scale', async () => {
    const proto = dom.window.HTMLElement.prototype;
    const real = proto.getBoundingClientRect;
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      writable: true,
      value: () => testDouble<DOMRect>({ width: 300, height: 300, top: 0, left: 0, right: 300, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }),
    });
    function Probe() {
      const box = useRef<HTMLDivElement | null>(null);
      const extent = useBoxWidth(box, true);
      return <div ref={box} data-measured={String(extent.measured)} data-scale={clipFrameScale(10, extent.width, 320)}>{extent.width}</div>;
    }
    try {
      const page = await dom.render(<Probe />);
      await waitFor(() => page.host.querySelector('[data-measured="true"]') !== null, 1000, 'the measure');
      expect(page.host.textContent).toBe('300');
      expect(page.host.querySelector('div')!.getAttribute('data-scale')).toBe('0.25');
      page.unmount();
    } finally {
      proto.getBoundingClientRect = real;
    }
  });

  test('portraitLifeStyle sanitizes non-finite gaze/breath/lift values without emitting NaNpx or Infinitypx', () => {
    const brokenLife = { blink: 0, breath: Number.NaN, gaze: { x: Number.POSITIVE_INFINITY, y: Number.NEGATIVE_INFINITY }, sway: 0 };
    expect(portraitLifeStyle(brokenLife, Number.NaN)).toBeUndefined();
    expect(portraitLifeStyle({ blink: 0, breath: 2, gaze: { x: Number.NaN, y: 0 }, sway: 0 }, Number.POSITIVE_INFINITY)).toEqual({ transform: 'translate(0px, 1px)' });
  });

  test('useBoxWidth clamps non-finite/throwing rects, disconnects ResizeObserver and resets when deactivated', async () => {
    const proto = dom.window.HTMLElement.prototype;
    const realRect = proto.getBoundingClientRect;
    const savedRO = globalThis.ResizeObserver;
    let rectWidth = Number.NaN;
    let throwRect = false;
    let disconnected = 0;
    let lastCb: ResizeObserverCallback | null = null;
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      writable: true,
      value: () => {
        if (throwRect) throw new Error('layout unavailable');
        return testDouble<DOMRect>({ width: rectWidth, height: 100, top: 0, left: 0, right: rectWidth, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
      },
    });
    class MockRO {
      constructor(cb: ResizeObserverCallback) { lastCb = cb; }
      observe() {}
      unobserve() {}
      disconnect() { disconnected += 1; }
    }
    globalThis.ResizeObserver = testDouble<typeof ResizeObserver>(MockRO);
    function Probe({ active }: { active: boolean }) {
      const box = useRef<HTMLDivElement | null>(null);
      const extent = useBoxWidth(box, active);
      return <div ref={box} data-measured={String(extent.measured)}>{extent.width}</div>;
    }
    try {
      const page = await dom.render(<Probe active />);
      await waitFor(() => page.host.querySelector('[data-measured="true"]') !== null, 1000, 'initial measure');
      expect(page.host.textContent).toBe('0');
      throwRect = true;
      lastCb?.([], testDouble<ResizeObserver>({}));
      await Promise.resolve();
      expect(page.host.textContent).toBe('0');
      throwRect = false;
      rectWidth = 240.4;
      lastCb?.([], testDouble<ResizeObserver>({}));
      await waitFor(() => page.host.textContent === '240', 1000, 'resized width');
      page.rerender(<Probe active={false} />);
      await waitFor(() => page.host.querySelector('[data-measured="false"]') !== null, 1000, 'reset on inactive');
      expect(page.host.textContent).toBe('0');
      const countAfterDeactivate = disconnected;
      expect(countAfterDeactivate).toBeGreaterThanOrEqual(1);
      rectWidth = 500;
      lastCb?.([], testDouble<ResizeObserver>({}));
      await Promise.resolve();
      expect(page.host.textContent).toBe('0');
      page.unmount();
    } finally {
      proto.getBoundingClientRect = realRect;
      globalThis.ResizeObserver = savedRO;
    }
  });

  test('PortraitScreen sanitizes prototype/control attributes, isolates throwing onRig, and detaches FeedVideo streams on unmount', async () => {
    const stream = new dom.window.MediaStream();
    const malformed = testDouble<PortraitReading>({
      set: face,
      name: 'Fox',
      level: Number.NaN,
      active: false,
      state: '__proto__',
      tool: 'constructor',
      feed: { stream },
      onRig: () => { throw new Error('observer boom'); },
    });
    const page = await dom.render(<PortraitScreen reading={malformed} role="operator" tick={Number.NaN} reducedMotion={false} className={'\u202emirror\u0007 '} />);
    const root = page.host.querySelector<HTMLElement>('.portraitScreen')!;
    expect(root.getAttribute('data-state')).toBe('idle');
    expect(root.getAttribute('data-tool')).toBeNull();
    expect(root.className).toBe('portraitScreen mirror');
    const video = page.host.querySelector<HTMLVideoElement>('video.portraitFeed')!;
    expect(video.srcObject).toBe(stream);
    page.unmount();
    expect(video.srcObject).toBeNull();
  });
});
