import { afterEach, beforeEach, expect, test } from 'bun:test';
import { DoorError, type DoorRecord } from '@voidfab/vulpine-voice-client/reach/door';
import {
  clearLocationFragment,
  formatDoorError,
  formatElapsedMs,
  mountDoorPage,
  type DoorPageDeps,
} from '../src/door/main';
import { installDom, waitFor, type Dom } from './dom/harness';

let dom: Dom;
beforeEach(async () => { dom = await installDom(); });
afterEach(async () => { await dom.uninstall(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function installDoorMarkup(doc: Document) {
  doc.body.innerHTML = `
    <main>
      <h1 id="state">Checking this browser</h1>
      <p id="detail"></p>
      <button id="passkey" hidden>Continue</button>
      <button id="check" hidden>Check the connection</button>
      <button id="forget" hidden>Forget this gateway</button>
    </main>
  `;
  return {
    state: doc.getElementById('state')!,
    detail: doc.getElementById('detail')!,
    passkey: doc.getElementById('passkey')!,
    check: doc.getElementById('check')!,
    forget: doc.getElementById('forget')!,
  };
}

function sampleRecord(label = 'Desk Mac'): DoorRecord {
  return {
    label,
    pins: {
      gateway: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4]),
      hashes: [],
      notAfter: 0,
      signature: new Uint8Array(0),
    },
    hosts: ['127.0.0.1:4433'],
    rtcPort: null,
    passkey: null,
    relay: null,
  };
}

function makeDeps(overrides: Partial<DoorPageDeps> = {}): DoorPageDeps {
  return {
    doorSupport: () => [],
    doorRecord: async () => null,
    doorLinkAsksPasskey: () => false,
    takeDoorLink: async () => sampleRecord(),
    openVoice: async () => ({ close: () => {} }),
    forgetDoor: async () => {},
    readFragment: () => '',
    clearFragment: () => {},
    now: () => 100,
    ...overrides,
  };
}

test('formatDoorError blocks prototype keys and sanitizes untrusted refusal words; formatElapsedMs clamps non-finite deltas', () => {
  expect(formatDoorError(new DoorError('__proto__'))).toBe('The gateway refused: __proto__.');
  expect(formatDoorError(new DoorError('constructor'))).toBe('The gateway refused: constructor.');
  expect(formatDoorError(new DoorError('toString'))).toBe('The gateway refused: toString.');
  expect(formatDoorError(new DoorError('\x1b[31mbad\u202e-word\n\x00'))).toBe('The gateway refused: bad-word.');
  expect(formatDoorError(new DoorError('\x1b[31m\u202e'))).toBe('The gateway refused: unknown.');
  expect(formatDoorError(new Error('opaque'))).toBe('Something went wrong on this page.');

  expect(formatElapsedMs(10, 42.6)).toBe(33);
  expect(formatElapsedMs(50, 20)).toBe(0);
  expect(formatElapsedMs(Number.NaN, 100)).toBe(0);
  expect(formatElapsedMs(10, Number.POSITIVE_INFINITY)).toBe(0);
});

test('clearLocationFragment strips hash safely and survives replaceState SecurityError or protocol-relative paths', () => {
  const replaced: string[] = [];
  clearLocationFragment(
    { href: 'https://example.test/door.html?x=1#secret', pathname: '/door.html', search: '?x=1' },
    { replaceState: (_d, _t, url) => { replaced.push(String(url)); } },
  );
  expect(replaced).toEqual(['/door.html?x=1']);

  replaced.length = 0;
  clearLocationFragment(
    { href: 'https://example.test//evil.test?q=1#secret', pathname: '//evil.test', search: '?q=1' },
    { replaceState: (_d, _t, url) => { replaced.push(String(url)); } },
  );
  expect(replaced).toEqual(['https://example.test//evil.test?q=1']);

  expect(() => clearLocationFragment(
    { href: 'not a valid url', pathname: '/door.html', search: '' },
    { replaceState: () => { throw new Error('SecurityError'); } },
  )).not.toThrow();
});

test('door page aborts stale check calls, closes stale voices, survives throwing close(), and fences forget races', async () => {
  const els = installDoorMarkup(dom.document);
  const firstOpen = deferred<{ close: () => void }>();
  const secondOpen = deferred<{ close: () => void }>();
  const signals: AbortSignal[] = [];
  let closes = 0;
  let clock = 100;
  let openCount = 0;

  const page = mountDoorPage(dom.document, makeDeps({
    doorRecord: async () => sampleRecord('\x1b[31mDesk\u202e Mac'),
    now: () => clock,
    openVoice: async (signal) => {
      signals.push(signal);
      openCount += 1;
      return openCount === 1 ? firstOpen.promise : secondOpen.promise;
    },
  }));

  await waitFor(() => els.state.textContent === 'Paired as Desk Mac');
  expect(els.detail.textContent).toBe('Gateway deadbeef');
  expect(els.check.hidden).toBe(false);
  expect(els.forget.hidden).toBe(false);

  els.check.click();
  expect(els.state.textContent).toBe('Connecting');
  expect(signals).toHaveLength(1);
  expect(signals[0]!.aborted).toBe(false);

  clock = 125;
  els.check.click();
  expect(signals).toHaveLength(2);
  expect(signals[0]!.aborted).toBe(true);

  clock = Number.NaN;
  secondOpen.resolve({ close: () => { closes += 1; throw new Error('close failed'); } });
  await waitFor(() => els.state.textContent === 'Connected');
  expect(els.detail.textContent).toBe('The gateway answered in 0 ms.');
  expect(closes).toBe(1);

  firstOpen.resolve({ close: () => { closes += 1; } });
  await Promise.resolve();
  await Promise.resolve();
  expect(closes).toBe(2);
  expect(els.state.textContent).toBe('Connected');

  const thirdOpen = deferred<{ close: () => void }>();
  const forgetDone = deferred<void>();
  page.dispose();

  const page2 = mountDoorPage(dom.document, makeDeps({
    doorRecord: async () => sampleRecord('Desk Mac'),
    openVoice: async (signal) => {
      signals.push(signal);
      return thirdOpen.promise;
    },
    forgetDoor: () => forgetDone.promise,
  }));
  await waitFor(() => els.state.textContent === 'Paired as Desk Mac');
  els.check.click();
  expect(signals[2]!.aborted).toBe(false);
  els.forget.click();
  expect(signals[2]!.aborted).toBe(true);
  thirdOpen.reject(new DoorError('unreachable'));
  forgetDone.resolve();
  await waitFor(() => els.state.textContent === 'Not paired');
  expect(els.check.hidden).toBe(true);
  expect(els.forget.hidden).toBe(true);
  page2.dispose();
});

test('door page handles passkey retry, duplicate-click guard, terminal refusal, and dispose fencing', async () => {
  const els = installDoorMarkup(dom.document);
  let cleared = 0;
  let calls = 0;
  const firstTry = deferred<DoorRecord>();
  const secondTry = deferred<DoorRecord>();

  const page = mountDoorPage(dom.document, makeDeps({
    readFragment: () => '#invite-token',
    clearFragment: () => { cleared += 1; },
    doorLinkAsksPasskey: () => true,
    doorRecord: async () => null,
    takeDoorLink: async () => {
      calls += 1;
      return calls === 1 ? firstTry.promise : secondTry.promise;
    },
  }));

  await waitFor(() => els.state.textContent === 'Create a passkey');
  expect(cleared).toBe(1);
  expect(els.passkey.hidden).toBe(false);

  els.passkey.click();
  els.passkey.click();
  expect(calls).toBe(1);
  expect(els.passkey.hidden).toBe(true);

  firstTry.reject(new DoorError('passkey-canceled'));
  await waitFor(() => els.state.textContent === 'Create a passkey' && !els.passkey.hidden);
  expect(els.detail.textContent).toBe('The passkey was not confirmed.');

  els.passkey.click();
  expect(calls).toBe(2);
  secondTry.reject(new DoorError('expired'));
  await waitFor(() => els.state.textContent === 'Not paired');
  expect(els.passkey.hidden).toBe(true);
  expect(els.detail.textContent).toBe('This link is too old. Ask for a new one.');
  page.dispose();

  const corruptRecord = sampleRecord('Lab');
  Reflect.set(corruptRecord, 'pins', null);
  const pageCorrupt = mountDoorPage(dom.document, makeDeps({ doorRecord: async () => corruptRecord }));
  await waitFor(() => els.state.textContent === 'Paired as Lab');
  expect(els.detail.textContent).toBe('Gateway unknown');
  pageCorrupt.dispose();

  const pageUnsupported = mountDoorPage(dom.document, makeDeps({ doorSupport: () => ['toString'] }));
  await waitFor(() => els.state.textContent === 'This browser cannot connect');
  expect(els.detail.textContent).toBe('');
  pageUnsupported.dispose();
});
