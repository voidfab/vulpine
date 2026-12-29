import { afterEach, beforeEach, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryPicker } from '../src/memory/MemoryPicker';
import type { FaceSet } from '../src/portrait/faceFrames';
import type { VigilCharacterInfo } from '../src/services/gatewayClient';
import { installDom, waitFor, type Dom } from './dom/harness';

let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });

const noop = () => {};
const okFace: FaceSet = { base: '/portrait-base.png', mouth1: '/m1.png', mouth2: '/m2.png' };
const chars: VigilCharacterInfo[] = [
  { id: 'alpha', displayName: 'Alpha', speakerName: 'Alpha', frequency: '140.10' },
  { id: 'beta', displayName: 'Beta', speakerName: 'Beta', frequency: '140.20' },
  { id: 'gamma', displayName: 'Gamma', speakerName: 'Gamma', frequency: '140.30' },
];

function fireKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

test('MemoryPicker ignores modifier-qualified, composing, and repeated activation keys', async () => {
  const selected: string[] = [];
  let cursors = 0;
  const mounted = await dom.render(
    <MemoryPicker
      presentation="minimal"
      characters={chars}
      current="beta"
      faceOf={() => okFace}
      onCursor={() => { cursors += 1; }}
      onSelect={(id) => selected.push(id)}
      onClose={noop}
    />,
  );
  const options = [...mounted.host.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  await waitFor(() => dom.document.activeElement === options[1]);

  expect(fireKey(options[1]!, 'ArrowDown', { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(fireKey(options[1]!, 'Home', { altKey: true }).defaultPrevented).toBe(false);
  expect(fireKey(options[1]!, 'End', { metaKey: true }).defaultPrevented).toBe(false);
  expect(fireKey(options[1]!, 'Enter', { metaKey: true }).defaultPrevented).toBe(false);
  expect(fireKey(options[1]!, 'Enter', { isComposing: true }).defaultPrevented).toBe(false);

  const repeatedEnter = fireKey(options[1]!, 'Enter', { repeat: true });
  expect(repeatedEnter.defaultPrevented).toBe(true);
  const repeatedSpace = fireKey(options[1]!, ' ', { repeat: true });
  expect(repeatedSpace.defaultPrevented).toBe(true);

  expect(cursors).toBe(0);
  expect(selected).toEqual([]);
  mounted.unmount();
});

test('MemoryPicker clamps active index when characters shrink and handles throwing focus/scrollIntoView on unmount', async () => {
  const selected: string[] = [];
  let cursors = 0;
  const queuedFrames: FrameRequestCallback[] = [];
  const origRaf = dom.window.requestAnimationFrame;
  const origCaf = dom.window.cancelAnimationFrame;
  dom.window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    queuedFrames.push(cb);
    return queuedFrames.length;
  };
  dom.window.cancelAnimationFrame = noop;

  try {
    const view = (list: VigilCharacterInfo[], current: string) => (
      <MemoryPicker
        presentation="minimal"
        characters={list}
        current={current}
        faceOf={() => okFace}
        onCursor={() => { cursors += 1; }}
        onSelect={(id) => selected.push(id)}
        onClose={noop}
      />
    );
    const mounted = await dom.render(view(chars, 'gamma'));
    const initialOptions = [...mounted.host.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(initialOptions[2]?.getAttribute('aria-selected')).toBe('true');

    mounted.rerender(view([chars[0]!], 'missing'));
    await waitFor(() => mounted.host.querySelectorAll('[role="option"]').length === 1);
    const shrunkOption = mounted.host.querySelector<HTMLButtonElement>('[role="option"]')!;
    expect(shrunkOption.getAttribute('aria-selected')).toBe('true');
    expect(shrunkOption.tabIndex).toBe(0);

    shrunkOption.focus = () => { throw new Error('focus blocked'); };
    shrunkOption.scrollIntoView = () => { throw new Error('scroll blocked'); };
    fireKey(shrunkOption, 'ArrowDown');
    expect(cursors).toBe(0);
    fireKey(shrunkOption, 'Enter');
    expect(selected).toEqual(['alpha']);

    mounted.unmount();
    for (const cb of queuedFrames) cb(0);
  } finally {
    dom.window.requestAnimationFrame = origRaf;
    dom.window.cancelAnimationFrame = origCaf;
  }
});

test('MemoryPicker isolates throwing faceOf, rejects unsafe face URLs, and handles duplicate ids cleanly', () => {
  const unsafeUrls = [
    'javascript:alert(1)',
    'vbscript:msgbox(1)',
    '//evil.example/a.png',
    '../secret.png',
    'data:text/html,<svg onload=alert(1)>',
    'https://user:pass@example.com/a.png',
    '/ok.png\u202e',
  ];
  const entries: VigilCharacterInfo[] = [
    ...unsafeUrls.map((_, i) => ({ id: `bad-${i}`, displayName: `Bad ${i}`, speakerName: `Bad ${i}`, frequency: '140.00' })),
    { id: 'throws', displayName: 'Throws', speakerName: 'Throws' },
    { id: 'dup', displayName: 'First Dup', speakerName: 'First' },
    { id: 'dup', displayName: 'Second Dup', speakerName: 'Second' },
    { id: 'good-data', displayName: 'Data Face', speakerName: 'Data' },
    { id: 'good-https', displayName: 'Https Face', speakerName: 'Https' },
  ];

  const html = renderToStaticMarkup(
    <MemoryPicker
      characters={entries}
      current="good-data"
      faceOf={(id) => {
        if (id === 'throws') throw new Error('face lookup boom');
        if (id.startsWith('bad-')) {
          const idx = Number(id.slice(4));
          return { base: unsafeUrls[idx]!, mouth1: '', mouth2: '' };
        }
        if (id === 'good-data') return { base: 'data:image/png;base64,AAAA', mouth1: '', mouth2: '' };
        if (id === 'good-https') return { base: 'https://cdn.example/face.png', mouth1: '', mouth2: '' };
        return okFace;
      }}
      onCursor={noop}
      onSelect={noop}
      onClose={noop}
    />,
  );

  expect(html).not.toContain('javascript:');
  expect(html).not.toContain('vbscript:');
  expect(html).not.toContain('evil.example');
  expect(html).not.toContain('../secret.png');
  expect(html).not.toContain('data:text/html');
  expect(html).not.toContain('user:pass');
  expect(html).toContain('src="data:image/png;base64,AAAA"');
  expect(html).toContain('src="https://cdn.example/face.png"');
  expect(html).toContain('Throws');
  expect(html).toContain('First Dup');
  expect(html).toContain('Second Dup');
});
