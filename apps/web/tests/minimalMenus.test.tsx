import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import React, { useEffect, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialTurnLog, reduceTurnLog, type TurnLog } from '@voidfab/vulpine-voice-client/presentation';
import manifest from '../../../catalog/agents/manifest.json';
import { ConversationLog } from '../src/ConversationLog';
import { TranscriptDrawer } from '../src/TranscriptDrawer';
import { sampleTurnLog } from '../src/conversationSample';
import { MemoryPicker } from '../src/memory/MemoryPicker';
import type { FaceSet } from '../src/portrait/faceFrames';
import type { VigilCharacterInfo } from '../src/services/gatewayClient';
import type { TranscriptLine } from '../src/session/useVigilSession';
import { transcriptToVerbatimText } from '../src/transcriptText';
import { installDom, waitFor, type Dom } from './dom/harness';

let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });
const noop = () => {};
const face: FaceSet = { base: '/portrait-base.png', mouth1: '/portrait-mouth-1.png', mouth2: '/portrait-mouth-2.png' };
const catalog: VigilCharacterInfo[] = manifest.characters.filter((character) => character.enabled !== false);
const personas: VigilCharacterInfo[] = [...catalog, { id: 'test-persona-2', displayName: 'Second test persona', speakerName: 'Second' }, { id: 'test-persona-3', displayName: 'Third test persona', speakerName: 'Third' }];
const memoryProps = { characters: catalog, current: catalog[0]!.id, faceOf: () => face, onCursor: noop, onSelect: noop, onClose: noop };
const transcriptProps = { lines: [], liveCaption: '', onCopy: noop, onClose: noop };
const name = (speaker: string | null) => speaker ?? 'Reply';

function key(target: EventTarget, value: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function MemoryJourney({ characters = personas, selected, closed }: { characters?: VigilCharacterInfo[]; selected: (id: string) => void; closed: () => void }) {
  const [open, setOpen] = useState(false);
  return <><button data-opener onClick={() => setOpen(true)}>Memory</button>{open && <MemoryPicker {...memoryProps} presentation="minimal" characters={characters}
    onSelect={(id) => { selected(id); setOpen(false); }} onClose={() => { closed(); setOpen(false); }} />}</>;
}

async function openMemory(characters = personas) {
  const selected: string[] = [];
  let closes = 0;
  const mounted = await dom.render(<MemoryJourney characters={characters} selected={(id) => selected.push(id)} closed={() => { closes += 1; }} />);
  const opener = mounted.host.querySelector<HTMLButtonElement>('[data-opener]')!;
  opener.focus();
  opener.click();
  await waitFor(() => Boolean(mounted.host.querySelector('[role="dialog"]')));
  await waitFor(() => Boolean(mounted.host.querySelector('[role="dialog"]')?.contains(dom.document.activeElement)));
  return { ...mounted, opener, selected, closes: () => closes };
}

test('Minimal Memory uses real catalog labels and ids without even resolving portrait assets', () => {
  let portraits = 0;
  const html = renderToStaticMarkup(<MemoryPicker {...memoryProps} presentation="minimal" faceOf={() => { portraits += 1; return face; }} />);
  expect(html).toContain('minimalMemoryOverlay');
  expect(html).toContain('role="listbox"');
  expect(html).toContain('aria-label="Personas"');
  for (const character of catalog) {
    expect(html).toContain(character.displayName);
    expect(html).toContain(character.id);
    if (character.frequency) expect(html).not.toContain(character.frequency);
  }
  expect(html).toContain('Current');
  expect(html).not.toMatch(/<img|image\/|portrait-|memoryGrid|memoryCard|memoryFace|vigil/i);
  expect(portraits).toBe(0);
});

test('omitted and explicit legacy Memory retain the portrait grid and catalog frequency', () => {
  const defaults = renderToStaticMarkup(<MemoryPicker {...memoryProps} />);
  expect(renderToStaticMarkup(<MemoryPicker {...memoryProps} presentation="legacy" />)).toBe(defaults);
  expect(defaults).toContain('memoryGrid');
  expect(defaults).toContain('memoryCard');
  expect(defaults).toContain('src="/portrait-base.png"');
  expect(defaults).toContain(catalog[0]!.frequency!);
  expect(defaults).not.toContain('minimalMemory');
});

test('Minimal Memory focuses the current persona, navigates without selecting, and commits the exact id', async () => {
  const selected: string[] = [];
  let cursors = 0;
  const mounted = await dom.render(<MemoryPicker {...memoryProps} presentation="minimal" characters={personas} current={personas[1]!.id}
    onCursor={() => { cursors += 1; }} onSelect={(id) => selected.push(id)} />);
  const options = [...mounted.host.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  await waitFor(() => dom.document.activeElement === options[1]);
  const browse = async (value: string, index: number) => {
    const event = key(dom.document.activeElement!, value);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => dom.document.activeElement === options[index]);
    await waitFor(() => options[index]?.getAttribute('aria-selected') === 'true');
    expect(options.filter((option) => option.tabIndex === 0).length).toBe(1);
  };
  await browse('ArrowDown', 2);
  await browse('ArrowDown', 2);
  await browse('ArrowLeft', 1);
  await browse('Home', 0);
  await browse('ArrowUp', 0);
  await browse('End', 2);
  expect(cursors).toBe(4);
  expect(selected).toEqual([]);
  key(options[2]!, 'Enter');
  key(options[2]!, ' ');
  options[0]!.click();
  expect(selected).toEqual([personas[2]!.id, personas[2]!.id, catalog[0]!.id]);
});

test('Minimal Memory restores focus after selection and keeps Tab inside the dialog', async () => {
  const mounted = await openMemory();
  const options = [...mounted.host.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  await waitFor(() => dom.document.activeElement === options[0]);
  const close = mounted.host.querySelector<HTMLButtonElement>('[data-action="close"]')!;
  key(options[0]!, 'Tab');
  expect(dom.document.activeElement === close).toBe(true);
  key(close, 'Tab', true);
  expect(dom.document.activeElement === options[0]).toBe(true);
  key(options[0]!, 'Enter');
  await waitFor(() => !mounted.host.querySelector('[role="dialog"]'));
  expect(mounted.selected).toEqual([catalog[0]!.id]);
  expect(mounted.closes()).toBe(0);
  expect(dom.document.activeElement === mounted.opener).toBe(true);
});

test('Minimal Memory closes once on Escape or Close, including an empty offline catalog', async () => {
  const mounted = await openMemory([]);
  expect(mounted.host.textContent).toContain('No personas available');
  key(window, 'Escape');
  await waitFor(() => !mounted.host.querySelector('[role="dialog"]'));
  expect(mounted.closes()).toBe(1);
  expect(mounted.selected).toEqual([]);
  expect(dom.document.activeElement === mounted.opener).toBe(true);
  mounted.opener.click();
  await waitFor(() => Boolean(mounted.host.querySelector('[role="dialog"]')));
  mounted.host.querySelector<HTMLButtonElement>('[data-action="close"]')!.click();
  await waitFor(() => !mounted.host.querySelector('[role="dialog"]'));
  expect(mounted.closes()).toBe(2);
  expect(dom.document.activeElement === mounted.opener).toBe(true);
});

test('Minimal Memory reconciles a changed catalog/current id and never selects a removed row', async () => {
  const selected: string[] = [];
  const view = (characters: VigilCharacterInfo[], current: string) => <MemoryPicker {...memoryProps} presentation="minimal" characters={characters} current={current} onSelect={(id) => selected.push(id)} />;
  const mounted = await dom.render(view(personas, personas[2]!.id));
  await waitFor(() => dom.document.activeElement?.textContent?.includes(personas[2]!.displayName) === true);
  mounted.rerender(view(catalog, 'not-in-catalog'));
  await waitFor(() => mounted.host.querySelectorAll('[role="option"]').length === catalog.length);
  await waitFor(() => dom.document.activeElement?.textContent?.includes(catalog[0]!.displayName) === true);
  await waitFor(() => mounted.host.querySelector('[role="option"][aria-selected="true"]') === dom.document.activeElement);
  key(dom.document.activeElement!, 'Enter');
  expect(selected).toEqual([catalog[0]!.id]);
  mounted.rerender(view([], 'not-in-catalog'));
  await waitFor(() => mounted.host.querySelectorAll('[role="option"]').length === 0);
  await waitFor(() => dom.document.activeElement === mounted.host.querySelector('[data-action="close"]'));
  key(mounted.host.querySelector('[role="listbox"]')!, 'Enter');
  expect(selected).toEqual([catalog[0]!.id]);
});

test('Minimal Full log keeps the actual ConversationLog, actions, jobs, panels and all metadata', () => {
  const log = sampleTurnLog(Date.now());
  const renderer = renderToStaticMarkup(<ConversationLog log={log} placement="inline" speakerName={name} liveCaption="unfinished words" />);
  const html = renderToStaticMarkup(<TranscriptDrawer {...transcriptProps} presentation="minimal" log={log} placement="inline" speakerName={name}
    lines={[{ speaker: 'You', text: 'must not shadow the authoritative log', at: '00:00' }]} liveCaption="unfinished words" observing="read-only-test-session" />);
  expect(html).toContain('minimalTranscriptOverlay');
  expect(html).toContain('minimalTranscriptDialog');
  expect(html).toContain('<h2>Full log</h2>');
  expect(html).toContain(renderer);
  expect(html).toContain('Copy with metadata');
  expect(html).toContain('oldest first');
  expect(html).toContain('observing read-only-test-session · read only');
  expect(html).not.toContain('must not shadow the authoritative log');
  for (const className of ['clChip', 'clJob', 'clPanel', 'clMeta']) expect(html).toContain(`class="${className}`);
});

test('omitted and explicit legacy Full log retain their existing layout and words', () => {
  const defaults = renderToStaticMarkup(<TranscriptDrawer {...transcriptProps} />);
  expect(renderToStaticMarkup(<TranscriptDrawer {...transcriptProps} presentation="legacy" />)).toBe(defaults);
  expect(defaults).toContain('class="transcriptDrawer conversationDrawer"');
  expect(defaults).toContain('<h2>Conversation</h2>');
  expect(defaults).toContain('copy with metadata');
  expect(defaults).not.toContain('minimalTranscript');
});

test('Minimal Full log preserves line clocks, observed markers, live caption and the empty state', () => {
  const lines: TranscriptLine[] = [{ speaker: 'You', text: 'Observed question', at: '14:30:01', observed: true }, { speaker: 'Unmodified speaker', text: 'Observed reply', at: '14:30:02', observed: true }];
  const html = renderToStaticMarkup(<TranscriptDrawer {...transcriptProps} presentation="minimal" lines={lines} liveCaption="still speaking" observing="test-session" />);
  expect(html).toContain('<time>14:30:01</time>');
  expect(html).toContain('data-observed="true"');
  expect(html).toContain('data-badge="observed"');
  for (const words of ['Observed question', 'Observed reply', 'Unmodified speaker', 'still speaking', 'read only']) expect(html).toContain(words);
  expect(renderToStaticMarkup(<TranscriptDrawer {...transcriptProps} presentation="minimal" />)).toContain('Nothing said yet.');
});

test('Minimal Full log delegates Copy with metadata once without replacing the verbatim authority', async () => {
  const raw = '**untouched**\r\n<' + '|channel|' + '>thought  raw spacing';
  const lines: TranscriptLine[] = [{ speaker: 'Original speaker', text: raw, at: '14:30' }];
  const copied: string[] = [];
  const authority = `test metadata\n\n${transcriptToVerbatimText(lines)}`;
  const mounted = await dom.render(<TranscriptDrawer {...transcriptProps} presentation="minimal" lines={lines} onCopy={() => copied.push(authority)} />);
  await waitFor(() => mounted.host.textContent?.includes('raw spacing') === true);
  expect(mounted.host.textContent).not.toContain('<' + '|channel|' + '>');
  const button = mounted.host.querySelector<HTMLButtonElement>('[data-action="copy"]')!;
  expect(button === null).toBe(false);
  button.click();
  expect(copied).toEqual([`test metadata\n\nORIGINAL SPEAKER\n${raw}`]);
  expect(lines[0]!.text).toBe(raw);
});

test('Minimal Full log traps both Tab directions, closes once on Escape and restores its opener', async () => {
  const opener = dom.document.createElement('button');
  dom.document.body.appendChild(opener);
  opener.focus();
  let closes = 0;
  const mounted = await dom.render(<TranscriptDrawer {...transcriptProps} presentation="minimal" onClose={() => { closes += 1; }} />);
  const first = mounted.host.querySelector<HTMLButtonElement>('[data-action="copy"]')!;
  const last = mounted.host.querySelector<HTMLButtonElement>('[data-action="latest"]')!;
  await waitFor(() => dom.document.activeElement === first);
  key(first, 'Tab', true);
  expect(dom.document.activeElement === last).toBe(true);
  key(last, 'Tab');
  expect(dom.document.activeElement === first).toBe(true);
  opener.focus();
  expect(dom.document.activeElement === first).toBe(true);
  key(first, 'Escape');
  expect(closes).toBe(1);
  mounted.host.querySelector<HTMLButtonElement>('[data-action="close"]')!.click();
  expect(closes).toBe(2);
  mounted.unmount();
  expect(dom.document.activeElement === opener).toBe(true);
  opener.remove();
});

test('nested Minimal Memory owns Escape without closing Full log and returns focus to that dialog', async () => {
  let outerCloses = 0;
  let innerCloses = 0;
  const outer = await dom.render(<TranscriptDrawer {...transcriptProps} presentation="minimal" onClose={() => { outerCloses += 1; }} />);
  await waitFor(() => outer.host.contains(dom.document.activeElement));
  const previous = dom.document.activeElement;
  const inner = await dom.render(<MemoryPicker {...memoryProps} presentation="minimal" characters={[]} onClose={() => { innerCloses += 1; }} />);
  await waitFor(() => inner.host.contains(dom.document.activeElement));
  key(window, 'Escape');
  expect(innerCloses).toBe(1);
  expect(outerCloses).toBe(0);
  inner.unmount();
  expect(dom.document.activeElement === previous).toBe(true);
});

test('Minimal Full log follows real log updates and streaming only while the reader stays at the end', async () => {
  let settled = '';
  function Reader({ log, caption }: { log: TurnLog; caption: string }) {
    useEffect(() => { settled = caption; }, [log, caption]);
    return <TranscriptDrawer {...transcriptProps} presentation="minimal" log={log} liveCaption={caption} />;
  }
  let log = reduceTurnLog(initialTurnLog, { type: 'user_transcript', sessionId: 'test-session', text: 'A streaming question', final: true }, 0);
  log = reduceTurnLog(log, { type: 'turn_started', turnId: 'test-turn', character: 'Original speaker' }, 1);
  log = reduceTurnLog(log, { type: 'assistant_delta', turnId: 'test-turn', delta: 'First streamed reply' }, 2);
  const mounted = await dom.render(<Reader log={initialTurnLog} caption="first partial" />);
  const scroller = mounted.host.querySelector<HTMLDivElement>('.clScroller')!;
  Object.defineProperties(scroller, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
  scroller.focus();
  mounted.rerender(<Reader log={log} caption="following stream" />);
  await waitFor(() => settled === 'following stream');
  expect(scroller.scrollTop).toBeGreaterThanOrEqual(800);
  expect(mounted.host.querySelectorAll('.clTurn').length).toBe(log.turns.filter((turn) => turn.kind !== 'session').length);
  expect(mounted.host.querySelector('[data-done="false"]') !== null).toBe(true);
  expect(mounted.host.textContent).toContain('First streamed reply');
  scroller.scrollTop = 150;
  scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
  log = reduceTurnLog(log, { type: 'assistant_delta', turnId: 'test-turn', delta: ', more words while detached' }, 3);
  mounted.rerender(<Reader log={log} caption="streaming while reading history" />);
  await waitFor(() => settled === 'streaming while reading history');
  expect(scroller.scrollTop).toBe(150);
  expect(mounted.host.textContent).toContain('Reading history');
  expect(mounted.host.textContent).toContain('First streamed reply, more words while detached');
  expect(dom.document.activeElement === scroller).toBe(true);
  mounted.host.querySelector<HTMLButtonElement>('[data-action="latest"]')!.click();
  await waitFor(() => mounted.host.textContent?.includes('Following latest') === true);
  expect(scroller.scrollTop).toBeGreaterThanOrEqual(800);
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1200 });
  log = reduceTurnLog(log, { type: 'turn_completed', turnId: 'test-turn' }, 4);
  mounted.rerender(<Reader log={log} caption="following again" />);
  await waitFor(() => settled === 'following again');
  expect(scroller.scrollTop).toBeGreaterThanOrEqual(1000);
  expect(mounted.host.querySelector('[data-done="true"]') !== null).toBe(true);
});

test('Minimal Full log observes late layout with an unchanged log without dragging detached history', async () => {
  const saved = globalThis.ResizeObserver;
  const callbacks: ResizeObserverCallback[] = [];
  const observed: Element[] = [];
  let disconnected = 0;
  class ControlledResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
    observe(element: Element) { observed.push(element); }
    unobserve() {}
    disconnect() { disconnected += 1; }
  }
  globalThis.ResizeObserver = ControlledResizeObserver;
  try {
    const mounted = await dom.render(<TranscriptDrawer {...transcriptProps} presentation="minimal" />);
    const scroller = mounted.host.querySelector<HTMLDivElement>('.clScroller')!;
    expect(observed.includes(scroller)).toBe(true);
    expect(observed.includes(scroller.firstElementChild!)).toBe(true);
    Object.defineProperties(scroller, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
    const resized = () => { for (const callback of callbacks) callback([], /* SAFETY: test fixture narrows runtime value to asserted type */ {} as ResizeObserver); };
    resized();
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(800);
    scroller.scrollTop = 90;
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1400 });
    resized();
    expect(scroller.scrollTop).toBe(90);
    mounted.host.querySelector<HTMLButtonElement>('[data-action="latest"]')!.click();
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1800 });
    resized();
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(1600);
    mounted.unmount();
    expect(disconnected).toBe(1);
  } finally {
    globalThis.ResizeObserver = saved;
  }
});

test('Minimal menu CSS overrides the real legacy cascade without changing legacy menus', () => {
  const addStyle = (css: string) => {
    const style = dom.document.createElement('style');
    style.textContent = css;
    dom.document.head.appendChild(style);
    return style.sheet!;
  };
  const source = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  addStyle(source('styles.css').replace(/@import[^;]+;/g, '') + source('frames.css') + source('conversationLog.css'));
  const host = dom.document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<>
    <div data-legacy><MemoryPicker {...memoryProps} /><TranscriptDrawer {...transcriptProps} /></div>
    <div className="shell frame-minimal"><MemoryPicker {...memoryProps} presentation="minimal" /><TranscriptDrawer {...transcriptProps} presentation="minimal"
      lines={[{ speaker: 'You', text: 'Readable words', at: '14:30' }]} /></div>
  </>);
  dom.document.body.appendChild(host);
  const computed = (selector: string) => getComputedStyle(host.querySelector(selector)!);
  const legacyLook = () => ['[data-legacy] .memoryModal h2', '[data-legacy] .transcriptDrawer h2', '[data-legacy] .drawerReadBar'].map((selector) => {
    const style = computed(selector);
    return [style.fontFamily, style.color, style.backgroundColor, style.borderColor];
  });
  const before = legacyLook();
  const neutralSheet = addStyle(source('memory/minimalMemory.css') + source('minimalTranscript.css'));
  expect(legacyLook()).toEqual(before);
  for (const selector of ['.minimalMemoryOverlay h2', '.minimalMemoryOption']) {
    expect(computed(selector).fontFamily).toContain('Helvetica');
    expect(computed(selector).textTransform).not.toBe('uppercase');
  }
  const rules = Array.from(neutralSheet.cssRules).filter((rule): rule is CSSStyleRule => 'selectorText' in rule);
  expect(rules.find((rule) => rule.selectorText === '.minimalTranscriptOverlay.transcriptDrawer.conversationDrawer')?.style.getPropertyValue('--cl-sans')).toBe('inherit');
  expect(source('minimalTranscript.css')).toMatch(/\.minimalTranscriptOverlay \.drawerTitle h2\s*\{[^}]*font:\s*[^;}]*var\(--cl-sans,\s*"Helvetica Neue"/);
  expect(computed('.minimalTranscriptOverlay .clMeta').position).toBe('static');
  expect(computed('.minimalTranscriptOverlay .clScroller').getPropertyValue('overflow-anchor')).toBe('none');
});

test('Minimal menu styles are variant-scoped with native type, reduced motion and no native scroll anchoring', () => {
  const sheets = [
    ['memory/minimalMemory.css', '.minimalMemoryOverlay'],
    ['minimalTranscript.css', '.minimalTranscriptOverlay'],
  ] as const;
  for (const [file, scope] of sheets) {
    const css = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    expect(css).toContain('--minimal-paper');
    expect(css).toContain('--cl-sans');
    expect(css).toContain('prefers-reduced-motion: reduce');
    const style = dom.document.createElement('style');
    style.textContent = css;
    dom.document.head.appendChild(style);
    let rules = 0;
    const check = (list: CSSRuleList) => {
      for (const rule of Array.from(list)) {
        if ('selectorText' in rule) {
          const selector = (/* SAFETY: test fixture narrows runtime value to asserted type */ rule as CSSStyleRule).selectorText;
          expect(selector.startsWith(scope)).toBe(true);
          rules += 1;
        } else if ('cssRules' in rule) check((/* SAFETY: test fixture narrows runtime value to asserted type */ rule as CSSGroupingRule).cssRules);
      }
    };
    check(style.sheet!.cssRules);
    expect(rules).toBeGreaterThan(0);
    if (file === 'minimalTranscript.css') expect(css).toContain('overflow-anchor: none');
    style.remove();
  }
});
