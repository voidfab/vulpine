import { expect, test } from 'bun:test';
import { createElement } from 'react';

import { SessionWakeLock, useSessionWakeLock, type WakeLockSentinelLike, type WakeLockTrace } from '../src/session/useSessionWakeLock';
import { installDom, waitFor } from './dom/harness';
import { mountLiveVigilSession, observeVigilPlayers } from './dom/sessionHarness';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;


const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

class FakeSentinel implements WakeLockSentinelLike {
  released = false;
  private listeners: Array<() => void> = [];
  async release() { this.released = true; }
  addEventListener(_type: 'release', listener: () => void) { this.listeners.push(listener); }
  removeEventListener(_type: 'release', listener: () => void) { this.listeners = this.listeners.filter((row) => row !== listener); }
  systemRelease() { this.released = true; for (const listener of Array.from(this.listeners)) listener(); }
}

function harness(options: { supported?: boolean; refuse?: boolean } = {}) {
  const sentinels: FakeSentinel[] = [];
  const traces: Array<JsonRecord> = [];
  let visibilityListener: (() => void) | undefined;
  const doc = {
    visibilityState: 'visible',
    addEventListener(_type: 'visibilitychange', listener: () => void) { visibilityListener = listener; },
    removeEventListener() { visibilityListener = undefined; },
  };
  const wakeLock = options.supported === false ? undefined : {
    request: async (type: 'screen') => {
      expect(type).toBe('screen');
      if (options.refuse) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      const sentinel = new FakeSentinel();
      sentinels.push(sentinel);
      return sentinel;
    },
  };
  const lock = new SessionWakeLock(wakeLock, doc, (event, data) => {
    expect(event).toBe('wake_lock');
    traces.push(data);
  });
  return {
    lock, sentinels, traces, doc,
    show: () => { doc.visibilityState = 'visible'; visibilityListener?.(); },
    hide: () => { doc.visibilityState = 'hidden'; visibilityListener?.(); },
    hasVisibilityListener: () => visibilityListener !== undefined,
  };
}

test('acquires on live and releases on idle', async () => {
  const h = harness();
  expect(h.sentinels).toHaveLength(0);
  h.lock.setActive(true);
  await flush();
  expect(h.lock.held).toBe(true);
  expect(h.traces).toEqual([{ state: 'held', reason: 'live' }]);
  h.lock.setActive(false);
  expect(h.lock.held).toBe(false);
  expect(h.sentinels[0]!.released).toBe(true);
  expect(h.traces.at(-1)).toEqual({ state: 'released', reason: 'idle' });
});

test('re-acquires on visible after the browser drops the lock on hide', async () => {
  const h = harness();
  h.lock.setActive(true);
  await flush();
  h.hide();
  h.sentinels[0]!.systemRelease();
  expect(h.lock.held).toBe(false);
  expect(h.traces.at(-1)).toEqual({ state: 'released', reason: 'system' });
  h.show();
  await flush();
  expect(h.sentinels).toHaveLength(2);
  expect(h.lock.held).toBe(true);
  expect(h.traces.at(-1)).toEqual({ state: 'held', reason: 'visible' });
});

test('a visible page with no live session takes no lock', async () => {
  const h = harness();
  h.show();
  await flush();
  expect(h.sentinels).toHaveLength(0);
  h.lock.setActive(true);
  await flush();
  h.lock.setActive(false);
  h.show();
  await flush();
  expect(h.sentinels).toHaveLength(1);
});

test('a hidden page waits for the visible edge before asking', async () => {
  const h = harness();
  h.doc.visibilityState = 'hidden';
  h.lock.setActive(true);
  await flush();
  expect(h.sentinels).toHaveLength(0);
  h.show();
  await flush();
  expect(h.traces).toEqual([{ state: 'held', reason: 'visible' }]);
});

test('going idle while the request is in flight releases the lock it returns', async () => {
  const h = harness();
  h.lock.setActive(true);
  h.lock.setActive(false);
  await flush();
  expect(h.lock.held).toBe(false);
  expect(h.sentinels[0]!.released).toBe(true);
  expect(h.traces).toEqual([]);
});

test('traces unsupported once when the browser has no wake lock', async () => {
  const h = harness({ supported: false });
  h.lock.setActive(true);
  h.lock.setActive(false);
  h.lock.setActive(true);
  await flush();
  expect(h.lock.held).toBe(false);
  expect(h.traces).toEqual([{ state: 'unsupported' }]);
});

test('a refused request is traced, not thrown', async () => {
  const h = harness({ refuse: true });
  h.lock.setActive(true);
  await flush();
  expect(h.lock.held).toBe(false);
  expect(h.traces).toEqual([{ state: 'refused', reason: 'live', error: 'NotAllowedError' }]);
});

test('unbind releases the lock and stops listening for visibility', async () => {
  const h = harness();
  h.lock.setActive(true);
  await flush();
  h.lock.dispose();
  expect(h.sentinels[0]!.released).toBe(true);
  expect(h.traces.at(-1)).toEqual({ state: 'released', reason: 'unbind' });
  expect(h.hasVisibilityListener()).toBe(false);
});

test('the Vigil session holds the lock only while bound and the mic or playback is live', async () => {
  const sentinels: FakeSentinel[] = [];
  const players = observeVigilPlayers();
  const live = await mountLiveVigilSession({
    handshake: false,
    beforeMount: () => {
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: async (type: 'screen') => {
            expect(type).toBe('screen');
            const sentinel = new FakeSentinel();
            sentinels.push(sentinel);
            return sentinel;
          },
        },
      });
    },
  });
  try {
    await flush();
    expect(sentinels).toHaveLength(0);

    live.gateway.latest()!.openAndHandshake();
    await waitFor(
      () => live.session().connected && live.session().sessionId !== '',
      1500,
      'bound Vigil session',
    );
    await flush();
    expect(sentinels).toHaveLength(0);

    live.gateway.latest()!.receive({ type: 'audio_reset', reason: 'probe_player' });
    await waitFor(() => players.latest() !== null, 1500, 'captured Vigil player');
    const player = players.latest()!;

    player.onPlaying?.();
    await waitFor(() => sentinels.length === 1, 1500, 'wake lock acquired on playbackLive');
    expect(sentinels[0]!.released).toBe(false);
    await waitFor(
      () => live.session().diagnostics.some((d) => d.event === 'wake_lock' && d.data?.state === 'held'),
      1500,
      'wake_lock held trace',
    );

    player.onStopped?.();
    await waitFor(() => sentinels[0]!.released, 1500, 'wake lock released when playback stops');
    await waitFor(
      () => live.session().diagnostics.some((d) => d.event === 'wake_lock' && d.data?.state === 'released'),
      1500,
      'wake_lock released trace',
    );

    player.onPlaying?.();
    await waitFor(() => sentinels.length === 2, 1500, 'second wake lock acquired');
    expect(sentinels[1]!.released).toBe(false);
    live.gateway.latest()!.drop(1006, 'lost');
    await waitFor(() => sentinels[1]!.released, 1500, 'wake lock released on disconnect');
  } finally {
    await live.cleanup();
    players.restore();
  }
});

test('tla-ts regressions: hidden/released resolution, visible-edge retry, idle refusal suppression, and re-entrant/throwing dispose', async () => {
  type Deferred = {
    resolve: (s: WakeLockSentinelLike) => void;
    reject: (e: unknown) => void;
  };
  const pending: Deferred[] = [];
  const traces: JsonRecord[] = [];
  let visibilityListener: (() => void) | undefined;
  let onTraceHook: ((data: JsonRecord) => void) | undefined;
  const doc = {
    visibilityState: 'visible',
    addEventListener(_type: 'visibilitychange', listener: () => void) { visibilityListener = listener; },
    removeEventListener() { visibilityListener = undefined; },
  };
  const lock = new SessionWakeLock(
    {
      request: () =>
        new Promise<WakeLockSentinelLike>((resolve, reject) => {
          pending.push({ resolve, reject });
        }),
    },
    doc,
    (_event, data) => {
      traces.push(data);
      onTraceHook?.(data);
    },
  );
  const show = () => { doc.visibilityState = 'visible'; visibilityListener?.(); };
  const hide = () => { doc.visibilityState = 'hidden'; visibilityListener?.(); };

  lock.setActive(true);
  expect(pending).toHaveLength(1);
  hide();
  const hiddenSentinel = new FakeSentinel();
  pending.shift()!.resolve(hiddenSentinel);
  await flush();
  expect(lock.held).toBe(false);
  expect(hiddenSentinel.released).toBe(true);
  expect(traces).toEqual([]);

  show();
  expect(pending).toHaveLength(1);
  hide();
  show();
  expect(pending).toHaveLength(1);
  pending.shift()!.reject(Object.assign(new Error('aborted on hide'), { name: 'NotAllowedError' }));
  await flush();
  expect(pending).toHaveLength(1);
  expect(traces.at(-1)).toEqual({ state: 'refused', reason: 'visible', error: 'NotAllowedError' });

  const deadSentinel = new FakeSentinel();
  deadSentinel.released = true;
  show();
  pending.shift()!.resolve(deadSentinel);
  await flush();
  expect(lock.held).toBe(false);
  expect(pending).toHaveLength(1);

  let releasedOnListenerError = false;
  const brokenSentinel: WakeLockSentinelLike = {
    released: false,
    release: async () => { releasedOnListenerError = true; },
    addEventListener: () => { throw new Error('broken listener'); },
  };
  pending.shift()!.resolve(brokenSentinel);
  await flush();
  expect(releasedOnListenerError).toBe(true);
  expect(lock.held).toBe(false);

  hide();
  show();
  expect(pending).toHaveLength(1);
  const tracesBeforeIdle = traces.length;
  lock.setActive(false);
  pending.shift()!.reject(Object.assign(new Error('late deny'), { name: 'NotAllowedError' }));
  await flush();
  expect(traces.length).toBe(tracesBeforeIdle);

  lock.setActive(true);
  const liveSentinel = new FakeSentinel();
  pending.shift()!.resolve(liveSentinel);
  await flush();
  expect(lock.held).toBe(true);
  onTraceHook = (data) => {
    if (data.reason === 'unbind') {
      lock.setActive(true);
      show();
      throw new Error('trace callback crash');
    }
  };
  expect(() => lock.dispose()).not.toThrow();
  expect(lock.held).toBe(false);
  expect(liveSentinel.released).toBe(true);
  expect(pending).toHaveLength(0);
  expect(visibilityListener).toBeUndefined();
});

test('isolates hostile getters and non-thenable returns on WakeLock host, document, sentinel, and errors', async () => {
  const traces: JsonRecord[] = [];

  let throwVisibility = false;
  const hostileDoc = {
    get visibilityState() {
      if (throwVisibility) throw new Error('visibility boom');
      return 'visible';
    },
    get addEventListener() {
      throw new Error('add listener boom');
    },
    get removeEventListener() {
      throw new Error('remove listener boom');
    },
  };
  let resolveSentinel: ((s: WakeLockSentinelLike) => void) | null = null;
  const lock1 = new SessionWakeLock(
    {
      request: () => new Promise<WakeLockSentinelLike>((resolve) => { resolveSentinel = resolve; }),
    },
    hostileDoc as never,
    (_event, data) => traces.push(data),
  );
  lock1.setActive(true);
  throwVisibility = true;
  const leakedCandidate = new FakeSentinel();
  resolveSentinel!(leakedCandidate);
  await flush();
  expect(lock1.held).toBe(false);
  expect(leakedCandidate.released).toBe(true);
  expect(() => lock1.dispose()).not.toThrow();

  let requestCalls = 0;
  const lock2 = new SessionWakeLock(
    {
      request: (() => {
        requestCalls += 1;
        if (requestCalls === 1) return undefined;
        const hostileErr = new Error('refused');
        Object.defineProperty(hostileErr, 'name', { get() { throw new Error('name boom'); } });
        return Promise.reject(hostileErr);
      }) as never,
    },
    undefined,
    (_event, data) => traces.push(data),
  );
  lock2.setActive(true);
  expect(traces.at(-1)).toEqual({ state: 'refused', reason: 'live', error: 'TypeError' });
  lock2.setActive(false);
  lock2.setActive(true);
  await flush();
  expect(requestCalls).toBe(2);
  expect(traces.at(-1)).toEqual({ state: 'refused', reason: 'live', error: 'unknown' });
  lock2.dispose();

  let releasedCalled = 0;
  const hostileSentinel: WakeLockSentinelLike = {
    get released(): boolean {
      throw new Error('released getter boom');
    },
    release() {
      releasedCalled += 1;
      throw new Error('sync release boom');
    },
    addEventListener() {},
  };
  const lock3 = new SessionWakeLock(
    { request: async () => hostileSentinel },
    undefined,
    (_event, data) => traces.push(data),
  );
  lock3.setActive(true);
  await flush();
  expect(lock3.held).toBe(false);
  expect(releasedCalled).toBe(1);
  lock3.dispose();
});

test('useSessionWakeLock delivers events to swapped trace callback and releases in-flight request on unmount', async () => {
  const dom = await installDom();
  const origWakeLock = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
  const pending: Array<(s: WakeLockSentinelLike) => void> = [];
  const sentinels: FakeSentinel[] = [];
  const traceA: JsonRecord[] = [];
  const traceB: JsonRecord[] = [];
  try {
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: () => new Promise<WakeLockSentinelLike>((resolve) => pending.push(resolve)),
      },
    });
    let renders = 0;
    function Harness({ active, trace }: { active: boolean; trace: WakeLockTrace }) {
      renders += 1;
      useSessionWakeLock(active, trace);
      return null;
    }
    const mounted = await dom.render(
      createElement(Harness, { active: true, trace: (_e, data) => traceA.push(data) }),
    );
    await waitFor(() => pending.length === 1);
    mounted.rerender(
      createElement(Harness, { active: true, trace: (_e, data) => traceB.push(data) }),
    );
    await waitFor(() => renders >= 2, 500, 'swapped trace render');
    const live = new FakeSentinel();
    sentinels.push(live);
    pending.shift()!(live);
    await flush();
    expect(traceA).toEqual([]);
    expect(traceB).toEqual([{ state: 'held', reason: 'live' }]);
    mounted.unmount();
    expect(live.released).toBe(true);
    expect(traceB.at(-1)).toEqual({ state: 'released', reason: 'unbind' });

    const lateTrace: JsonRecord[] = [];
    const second = await dom.render(
      createElement(Harness, { active: true, trace: (_e, data) => lateTrace.push(data) }),
    );
    await waitFor(() => pending.length === 1);
    second.unmount();
    const lateSentinel = new FakeSentinel();
    pending.shift()!(lateSentinel);
    await flush();
    expect(lateSentinel.released).toBe(true);
    expect(lateTrace).toEqual([]);
  } finally {
    if (origWakeLock) Object.defineProperty(navigator, 'wakeLock', origWakeLock);
    else Reflect.deleteProperty(navigator, 'wakeLock');
    await dom.uninstall();
  }
});
