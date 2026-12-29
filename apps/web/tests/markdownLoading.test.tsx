import { afterEach, beforeEach, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownRenderer } from '../src/MarkdownRenderer';
import { createMarkdownText, MarkdownText, transcriptToVerbatimText } from '../src/transcriptText';
import { installDom, waitFor, type Dom } from './dom/harness';

let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });

const channelMarker = '<' + '|channel|' + '>';
type RendererModule = { MarkdownRenderer: React.ComponentType<{ text: string }> };
function heldFormatter() {
  let resolve!: (module: RendererModule) => void;
  let reject!: (reason: Error) => void;
  let calls = 0;
  const pending = new Promise<RendererModule>((yes, no) => { resolve = yes; reject = no; });
  const Text = createMarkdownText(() => { calls += 1; return pending; });
  return { Text, resolve, reject, calls: () => calls };
}
const rich: RendererModule = { MarkdownRenderer: ({ text }) => <em data-rich>{text}</em> };

test('the first render keeps current words readable before rich formatting is available', () => {
  const html = renderToStaticMarkup(<MarkdownText text={'**hello**\nworld'} />);
  expect(html).toContain('data-markdown-format="plain"');
  expect(html).toContain('**hello**\nworld');
  expect(html).not.toContain('<strong>');
});

test('empty text settles without requesting a formatter, then starts once when words arrive', async () => {
  const held = heldFormatter();
  let settled = false;
  function Empty() {
    React.useEffect(() => { settled = true; }, []);
    return <held.Text text={'  \r\n  '} />;
  }
  const mounted = await dom.render(<Empty />);
  await waitFor(() => settled);
  expect(held.calls()).toBe(0);
  expect(mounted.host.textContent).toBe('');
  mounted.rerender(<held.Text text="first words" />);
  await waitFor(() => held.calls() === 1);
  expect(mounted.host.textContent).toBe('first words');
  held.resolve(rich);
  await waitFor(() => Boolean(mounted.host.querySelector('[data-rich]')));
});

test('pending messages share one load and formatting receives the latest streamed words', async () => {
  const held = heldFormatter();
  const messages = (text: string) => <><held.Text text={text} /><held.Text text="second" /></>;
  const mounted = await dom.render(messages('first'));
  await waitFor(() => held.calls() === 1);
  expect(mounted.host.querySelectorAll('[data-markdown-format="plain"]').length).toBe(2);
  mounted.rerender(messages('**latest words**'));
  await waitFor(() => mounted.host.textContent?.includes('latest words') === true);
  held.resolve(rich);
  await waitFor(() => mounted.host.querySelectorAll('[data-rich]').length === 2);
  expect(mounted.host.textContent).toBe('**latest words**second');
  expect(mounted.host.textContent).not.toContain('first');
  expect(held.calls()).toBe(1);
});

test('failed formatting keeps safe current words and does not retry on every token or mount', async () => {
  const held = heldFormatter();
  const mounted = await dom.render(<held.Text text="first words" />);
  await waitFor(() => held.calls() === 1);
  held.reject(new Error('local formatter unavailable'));
  await waitFor(() => Boolean(mounted.host.querySelector('[data-markdown-state="failed"]')));
  mounted.rerender(<><held.Text text={'<script>not executed</script>\nnew words'} /><held.Text text="another message" /></>);
  await waitFor(() => mounted.host.textContent?.includes('new words') === true);
  expect(mounted.host.querySelector('script')).toBeNull();
  expect(mounted.host.querySelectorAll('[data-markdown-state="failed"]').length).toBe(2);
  expect(mounted.host.querySelector('span')?.title).toContain('local formatter unavailable');
  expect(held.calls()).toBe(1);
});

test('a load can finish after unmount and warm a reopened message without rendering the retired words', async () => {
  const held = heldFormatter();
  const seen: string[] = [];
  const retired = await dom.render(<held.Text text="retired words" />);
  await waitFor(() => held.calls() === 1);
  retired.unmount();
  held.resolve({ MarkdownRenderer: ({ text }) => { seen.push(text); return <em data-rich>{text}</em>; } });
  const reopened = await dom.render(<held.Text text="current words" />);
  await waitFor(() => Boolean(reopened.host.querySelector('[data-rich]')));
  expect(retired.host.textContent).toBe('');
  expect(reopened.host.textContent).toBe('current words');
  expect(seen).not.toContain('retired words');
  expect(held.calls()).toBe(1);
});

test('the real loaded renderer preserves GFM and never creates navigation, remote images or raw HTML', async () => {
  const Text = createMarkdownText(async () => ({ MarkdownRenderer }));
  const text = `${channelMarker}thought${channelMarker}\r\n**green**\r\n\r\n| a | b |\r\n| - | - |\r\n| 1 | 2 |\r\n\r\n- [x] done\r\n\r\n~~old~~\r\n\r\n[label](https://example.com/no-navigation) ![alt words](https://example.com/no-image.png)\r\n\r\n<script>globalThis.__markdownInjected=true</script>`;
  const mounted = await dom.render(<Text text={text} />);
  await waitFor(() => Boolean(mounted.host.querySelector('strong')));
  expect(mounted.host.querySelector('strong')?.textContent).toBe('green');
  expect(mounted.host.querySelectorAll('table td').length).toBe(2);
  expect(mounted.host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  expect(mounted.host.querySelector('del')?.textContent).toBe('old');
  expect(mounted.host.textContent).toContain('label');
  expect(mounted.host.textContent).toContain('alt words');
  expect(mounted.host.textContent).not.toContain(channelMarker);
  for (const selector of ['a', 'img', 'script']) expect(mounted.host.querySelector(selector)).toBeNull();
  expect('__markdownInjected' in globalThis).toBe(false);
});

test('copying remains verbatim and independent of display normalization or formatter readiness', () => {
  const raw = `**raw**\r\n${channelMarker}thought`;
  expect(transcriptToVerbatimText([{ speaker: 'You', text: raw, at: '14:30' }])).toBe(`YOU\n${raw}`);
});

test('MarkdownRenderer boundary sanitizes ANSI, bidi, zero-width, and control characters while preserving GFM and emoji ZWJ', () => {
  const emojiZwj = '\u{1F469}\u200d\u{1F4BB} \u{1F3F3}\ufe0f\u200d\u{1F308}';
  const dirtyBody = `\ufeff\x1b[31m\x1b]8;;https://evil.invalid\x07\u202e**Ready** ${emojiZwj}\u200b\x07\x1b[0m\n\n![\x1b[33m\u202eFox ${emojiZwj}\u200d](https://example.invalid/fox.png)`;
  const html = renderToStaticMarkup(<MarkdownRenderer text={dirtyBody} />);
  expect(html).toContain('<strong>Ready</strong>');
  expect(html).toContain(emojiZwj);
  expect(html).toContain(`Fox ${emojiZwj}`);
  expect(html).not.toContain('evil.invalid');
  // oxlint-disable-next-line no-control-regex
  expect(html).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
  expect(html).not.toContain('<img');
});
