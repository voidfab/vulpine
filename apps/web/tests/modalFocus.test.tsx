import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import React from 'react';
import { TranscriptDrawer } from '../src/TranscriptDrawer';
import { MemoryPicker } from '../src/memory/MemoryPicker';
import { HerdrFocusConfirmationDialog } from '../src/HerdrFocusConfirmationDialog';
import { HerdrCommandConfirmationDialog } from '../src/HerdrCommandConfirmationDialog';
import { ErrorBoundary } from '../src/ErrorBoundary';
import { useModalScope } from '../src/useModalScope';
import { installDom, waitFor, type Dom } from './dom/harness';

let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });
const noop = () => {};

function ScopedControls({ extra, onClose }: { extra: boolean; onClose: () => void }) {
  const ref = useModalScope(onClose);
  return <section ref={ref} role="dialog">
    <button disabled>Disabled</button><button hidden>Hidden</button><button style={{ display: 'none' }}>Invisible</button>
    <button data-first>First</button>{extra && <button data-last>Added later</button>}
  </section>;
}

test('a strict-mode modal skips hidden controls, discovers new controls and uses the latest close callback', async () => {
  const closes: string[] = [];
  const mounted = await dom.render(<React.StrictMode><ScopedControls extra={false} onClose={() => closes.push('old')} /></React.StrictMode>);
  const first = /* SAFETY: test double models host platform interface */ mounted.host.querySelector('[data-first]') as HTMLButtonElement;
  await waitFor(() => dom.document.activeElement === first);
  mounted.rerender(<React.StrictMode><ScopedControls extra onClose={() => closes.push('new')} /></React.StrictMode>);
  await waitFor(() => Boolean(mounted.host.querySelector('[data-last]')));
  const last = /* SAFETY: test double models host platform interface */ mounted.host.querySelector('[data-last]') as HTMLButtonElement;
  first.focus();
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
  expect(dom.document.activeElement === last).toBe(true);
  last.focus();
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  expect(dom.document.activeElement === first).toBe(true);
  const outside = dom.document.createElement('button');
  dom.document.body.appendChild(outside);
  outside.focus();
  expect(dom.document.activeElement === first).toBe(true);
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(closes).toEqual(['new']);
  mounted.unmount();
  outside.remove();
});

test('conversation dialog takes keyboard focus and restores its opener when closed', async () => {
  const opener = dom.document.createElement('button');
  opener.textContent = 'Open conversation';
  dom.document.body.appendChild(opener);
  opener.focus();
  const mounted = await dom.render(<TranscriptDrawer lines={[]} liveCaption="" onCopy={noop} onClose={noop} />);
  const dialog = /* SAFETY: test double models host platform interface */ mounted.host.querySelector('[role="dialog"]') as HTMLElement;
  await waitFor(() => dialog.contains(dom.document.activeElement), 2000, 'keyboard focus inside the opened conversation');
  const buttons = [...dialog.querySelectorAll('button')];
  buttons[buttons.length - 1]!.focus();
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  expect(dom.document.activeElement === buttons[0]).toBe(true);
  mounted.unmount();
  expect(dom.document.activeElement === opener).toBe(true);
  opener.remove();
});

test('only the topmost dialog consumes Escape and focus returns to the underlying dialog', async () => {
  let outerCloses = 0;
  let innerCloses = 0;
  const outer = await dom.render(<TranscriptDrawer lines={[]} liveCaption="" onCopy={noop} onClose={() => { outerCloses += 1; }} />);
  const outerDialog = /* SAFETY: test double models host platform interface */ outer.host.querySelector('[role="dialog"]') as HTMLElement;
  await waitFor(() => outerDialog.contains(dom.document.activeElement));
  const previous = dom.document.activeElement;
  const inner = await dom.render(<MemoryPicker characters={[]} current="" faceOf={() => ({ base: '', mouth1: '', mouth2: '' })} onCursor={noop} onSelect={noop} onClose={() => { innerCloses += 1; }} />);
  await waitFor(() => inner.host.contains(dom.document.activeElement));
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(innerCloses).toBe(1);
  expect(outerCloses).toBe(0);
  inner.unmount();
  expect(dom.document.activeElement === previous).toBe(true);
  outer.unmount();
});

for (const kind of ['focus', 'command'] as const) {
  test(`${kind} confirmation dismisses safely on Escape and restores focus`, async () => {
    const opener = dom.document.createElement('button');
    dom.document.body.appendChild(opener);
    opener.focus();
    const decisions: boolean[] = [];
    const common = { paneId: 'sample-pane', sessionId: 'sample-session', nonce: 'sample-nonce', expiresAtMs: Date.now() + 60000 };
    const mounted = await dom.render(kind === 'focus'
      ? <HerdrFocusConfirmationDialog challenge={{ ...common, action: 'herdr.pane.focus', capability: 'herdr.pane.focus' }} onDecision={(decision) => decisions.push(decision)} />
      : <HerdrCommandConfirmationDialog challenge={{ ...common, action: 'herdr.pane.command', capability: 'herdr.pane.command', ownershipId: 'sample-owner', recipe: 'working_directory' }} onDecision={(decision) => decisions.push(decision)} />);
    await waitFor(() => mounted.host.contains(dom.document.activeElement), 2000, 'focus inside confirmation');
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(decisions).toEqual([false]);
    mounted.unmount();
    expect(dom.document.activeElement === opener).toBe(true);
    opener.remove();
  });
}

test('an overlay error remains keyboard accessible and Escape closes its recovery notice', async () => {
  const errorLog = spyOn(console, 'error').mockImplementation(noop);
  const opener = dom.document.createElement('button');
  dom.document.body.appendChild(opener);
  opener.focus();
  function Broken(): React.ReactNode { throw new Error('sample render failure'); }
  function Recovery() {
    const [open, setOpen] = React.useState(true);
    return open ? <ErrorBoundary name="Sample" overlay onClose={() => setOpen(false)}><Broken /></ErrorBoundary> : null;
  }
  try {
    const mounted = await dom.render(<Recovery />);
    await waitFor(() => Boolean(mounted.host.querySelector('[role="alert"]')));
    await waitFor(() => mounted.host.contains(dom.document.activeElement), 2000, 'focus in the recovery notice');
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await waitFor(() => !mounted.host.querySelector('[role="alert"]'));
    expect(dom.document.activeElement === opener).toBe(true);
    mounted.unmount();
  } finally {
    errorLog.mockRestore();
    opener.remove();
  }
});

test('a rejected lazy overlay restores the original opener after its loading dialog is replaced', async () => {
  const errorLog = spyOn(console, 'error').mockImplementation(noop);
  const opener = dom.document.createElement('button');
  dom.document.body.appendChild(opener);
  opener.focus();
  let rejectImport: (error: Error) => void = noop;
  const Deferred = React.lazy(() => new Promise<never>((_resolve, reject) => { rejectImport = reject; }));
  function Loading() {
    const ref = useModalScope(noop);
    return <section ref={ref} role="dialog" aria-label="Loading"><button>close loading</button></section>;
  }
  try {
    const mounted = await dom.render(<ErrorBoundary name="Deferred" overlay onClose={noop}><React.Suspense fallback={<Loading />}><Deferred /></React.Suspense></ErrorBoundary>);
    await waitFor(() => dom.document.activeElement?.textContent === 'close loading');
    rejectImport(new Error('synthetic import failure'));
    await waitFor(() => Boolean(mounted.host.querySelector('[role="alert"]')));
    await waitFor(() => mounted.host.querySelector('[role="alert"]')!.contains(dom.document.activeElement));
    mounted.unmount();
    expect(dom.document.activeElement === opener).toBe(true);
  } finally {
    errorLog.mockRestore();
    opener.remove();
  }
});

test('useModalScope prunes detached scopes, ignores modified keys, handles property-only inert and rolls back on setup/focus throws', async () => {
  const opener = dom.document.createElement('button');
  dom.document.body.appendChild(opener);
  opener.focus();
  let outerCloses = 0;
  const outer = await dom.render(<ScopedControls extra onClose={() => { outerCloses += 1; }} />);
  const outerFirst = /* SAFETY: test double models host platform interface */ outer.host.querySelector('[data-first]') as HTMLButtonElement;
  const outerLast = /* SAFETY: test double models host platform interface */ outer.host.querySelector('[data-last]') as HTMLButtonElement;
  await waitFor(() => dom.document.activeElement === outerFirst);

  const ctrlTab = new dom.window.KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true, cancelable: true });
  dom.window.dispatchEvent(ctrlTab);
  expect(ctrlTab.defaultPrevented).toBe(false);
  const altEsc = new dom.window.KeyboardEvent('keydown', { key: 'Escape', altKey: true, bubbles: true, cancelable: true });
  dom.window.dispatchEvent(altEsc);
  expect(altEsc.defaultPrevented).toBe(false);
  expect(outerCloses).toBe(0);

  let innerCloses = 0;
  const inner = await dom.render(<ScopedControls extra={false} onClose={() => { innerCloses += 1; }} />);
  const innerDialog = /* SAFETY: test double models host platform interface */ inner.host.querySelector('[role="dialog"]') as HTMLElement;
  await waitFor(() => innerDialog.contains(dom.document.activeElement));
  inner.host.remove();
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(outerCloses).toBe(1);
  expect(innerCloses).toBe(0);
  inner.unmount();

  outerFirst.focus();
  outerFirst.disabled = true;
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  expect(dom.document.activeElement === outerLast).toBe(true);
  outerFirst.disabled = false;

  Object.defineProperty(opener, 'inert', { value: true, configurable: true });
  outer.unmount();
  expect(dom.document.activeElement === opener).toBe(false);
  Object.defineProperty(opener, 'inert', { value: false, configurable: true });

  const errorLog = spyOn(console, 'error').mockImplementation(noop);
  const realAdd = dom.window.addEventListener.bind(dom.window);
  let failNext = true;
  Object.defineProperty(dom.window, 'addEventListener', {
    configurable: true,
    writable: true,
    value: (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (failNext && type === 'keydown') {
        failNext = false;
        throw new Error('synthetic listener failure');
      }
      return realAdd(type, listener, options);
    },
  });
  let recoveredCloses = 0;
  try {
    const broken = await dom.render(<ErrorBoundary name="ScopeSetup" overlay onClose={noop}><ScopedControls extra={false} onClose={noop} /></ErrorBoundary>);
    await waitFor(() => Boolean(broken.host.querySelector('[role="alert"]')));
    broken.unmount();
    const after = await dom.render(<ScopedControls extra={false} onClose={() => { recoveredCloses += 1; }} />);
    await waitFor(() => after.host.contains(dom.document.activeElement));
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(recoveredCloses).toBe(1);
    after.unmount();
  } finally {
    Object.defineProperty(dom.window, 'addEventListener', { configurable: true, writable: true, value: realAdd });
    errorLog.mockRestore();
    opener.remove();
  }
});
