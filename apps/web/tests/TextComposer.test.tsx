import React from 'react';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { TextComposer } from '../src/TextComposer';
import { installDom, waitFor, type Dom, type Mounted } from './dom/harness';

let dom: Dom | undefined;
afterEach(async () => { await dom?.uninstall(); dom = undefined; });
async function mount(onSend: (text: string) => boolean, connected = true, readOnly = false) {
  dom = await installDom();
  const mounted = await dom.render(<TextComposer onSend={onSend} connected={connected} readOnly={readOnly} />);
  const textarea = mounted.host.querySelector('textarea')!;
  const form = mounted.host.querySelector('form')!;
  const send = mounted.host.querySelector('button')!;
  return { mounted, textarea, form, send };
}
async function type(textarea: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(dom!.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text);
  flushSync(() => textarea.dispatchEvent(new Event('input', { bubbles: true })));
  await waitFor(() => textarea.value === text);
}
function submit(form: HTMLFormElement) { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }
function key(textarea: HTMLTextAreaElement, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  textarea.dispatchEvent(event);
  return event;
}
function rerender(mounted: Mounted, onSend: (text: string) => boolean, connected: boolean, readOnly = false) {
  mounted.rerender(<TextComposer onSend={onSend} connected={connected} readOnly={readOnly} />);
}

describe('typed fallback composer', () => {
  test('has an accessible editable multiline draft and sends trimmed custom words exactly once, then clears', async () => {
    const sent: string[] = [];
    const { textarea, form, send, mounted } = await mount((text) => { sent.push(text); return true; });
    expect(mounted.host.querySelector(`label[for="${textarea.id}"]`)?.textContent).toBe('Message');
    expect(textarea.getAttribute('aria-describedby')).toBeTruthy();
    expect(send.disabled).toBe(true);
    await type(textarea, '  a custom\nrequest  ');
    expect(send.disabled).toBe(false);
    submit(form);
    submit(form);
    await waitFor(() => textarea.value === '');
    expect(sent).toEqual(['a custom\nrequest']);
  });

  test('refusal retains the exact draft and explains that it was not sent', async () => {
    const { textarea, form, mounted } = await mount(() => false);
    await type(textarea, '  keep these words  ');
    submit(form);
    await waitFor(() => mounted.host.textContent!.includes('Not sent'));
    expect(textarea.value).toBe('  keep these words  ');
    expect(mounted.host.querySelector('[role="status"]')?.textContent).toContain('draft');
  });

  test('offline drafts stay editable and reconnect does not auto-replay; only a deliberate retry sends', async () => {
    const sent: string[] = [];
    const onSend = (text: string) => { sent.push(text); return true; };
    const { textarea, form, send, mounted } = await mount(onSend, false);
    expect(textarea.disabled).toBe(false);
    await type(textarea, 'offline draft');
    submit(form);
    expect(send.disabled).toBe(true);
    expect(sent).toEqual([]);
    rerender(mounted, onSend, true);
    await waitFor(() => !send.disabled);
    expect(textarea.value).toBe('offline draft');
    expect(sent).toEqual([]);
    submit(form);
    await waitFor(() => textarea.value === '');
    expect(sent).toEqual(['offline draft']);
  });

  test('a disconnect while drafting keeps words; readonly observing cannot submit', async () => {
    const sent: string[] = [];
    const onSend = (text: string) => { sent.push(text); return true; };
    const { textarea, form, send, mounted } = await mount(onSend);
    await type(textarea, 'unsent draft');
    rerender(mounted, onSend, false);
    await waitFor(() => send.disabled);
    expect(textarea.value).toBe('unsent draft');
    rerender(mounted, onSend, true, true);
    await waitFor(() => textarea.readOnly);
    submit(form);
    key(textarea, { key: 'Enter' });
    expect(sent).toEqual([]);
    expect(textarea.value).toBe('unsent draft');
    expect(send.disabled).toBe(true);
    expect(mounted.host.textContent).toContain('Observing');
  });

  test('Enter sends, Shift+Enter keeps a new line, and IME composition (including WebKit 229) never sends', async () => {
    const sent: string[] = [];
    const { textarea } = await mount((text) => { sent.push(text); return true; });
    await type(textarea, '日本語');
    expect(key(textarea, { key: 'Enter', shiftKey: true }).defaultPrevented).toBe(false);
    expect(key(textarea, { key: 'Enter', isComposing: true }).defaultPrevented).toBe(false);
    expect(key(textarea, { key: 'Enter', keyCode: 229 }).defaultPrevented).toBe(false);
    textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    key(textarea, { key: 'Enter' });
    expect(sent).toEqual([]);
    textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    expect(key(textarea, { key: 'Enter' }).defaultPrevented).toBe(true);
    await waitFor(() => textarea.value === '');
    expect(sent).toEqual(['日本語']);
  });
});
