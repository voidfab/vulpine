import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReplyNoticeSection } from '../src/operations/sections/SessionOptions';
import {
  allowReplyNotice, clearReplyNotices, dropReplyNotice, persistReplyNotice, REPLY_NOTICE_KEY, REPLY_NOTICE_TAG, replyNoticeLine, SERVICE_WORKER_PATH, storedReplyNotice, subscribeReplyNotice,
  type ReplyNoticeState,
} from '../src/session/replyNotice';
import { waitFor } from './dom/harness';
import { mountLiveVigilSession } from './dom/sessionHarness';

describe('Session → Notify', () => {
  test('off until it is turned on in this browser, and a refused store is said, not thrown', () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
    expect(storedReplyNotice(null)).toBe(false);
    expect(storedReplyNotice(storage)).toBe(false);
    expect(persistReplyNotice(storage, true)).toBeNull();
    expect(kept.get(REPLY_NOTICE_KEY)).toBe('1');
    expect(storedReplyNotice(storage)).toBe(true);
    expect(persistReplyNotice(storage, false)).toBeNull();
    expect(storedReplyNotice(storage)).toBe(false);
    const full = { getItem: () => null, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    expect(persistReplyNotice(full, true)).toBe('QuotaExceededError');
  });

  test('the line says why it is not on, and nothing while it works or is off', () => {
    const quiet: ReplyNoticeState[] = ['off', 'waiting', 'subscribing', 'on'];
    for (const state of quiet) expect(replyNoticeLine(state)).toBeNull();
    expect(replyNoticeLine('gateway_off')).toContain('[reach.wake] web_push');
    expect(replyNoticeLine('blocked')).toContain('blocked');
    expect(replyNoticeLine('insecure')).toContain('https');
    for (const state of ['unsupported', 'failed'] as const) expect(replyNoticeLine(state)).not.toBeNull();
  });

  test('the switch draws unchecked with no line, and checked with the reason under it', () => {
    const noop = async () => {};
    const off = renderToStaticMarkup(<ReplyNoticeSection session={{ replyNotice: { on: false, state: 'off' }, setReplyNotice: noop }} />);
    expect(off).toContain('Notify when a reply is waiting');
    expect(off).not.toContain('checked');
    expect(off).not.toContain('data-line="reply-notice"');
    const refused = renderToStaticMarkup(<ReplyNoticeSection session={{ replyNotice: { on: true, state: 'gateway_off' }, setReplyNotice: noop }} />);
    expect(refused).toContain('checked');
    expect(refused).toContain('data-line="reply-notice"');
  });

  test('a page with no secure context or no Push API is refused before the browser is asked', async () => {
    let asked = 0;
    const Notification = Object.assign(function Notification() {}, { requestPermission: async () => { asked += 1; return 'granted'; } });
    const page = { isSecureContext: true, navigator: { serviceWorker: {} }, PushManager() {}, Notification };
    const as = (scope: object) => allowReplyNotice(Object.assign(Object.create(null), scope));
    expect(await as({ ...page, isSecureContext: false })).toBe('insecure');
    expect(await as({ ...page, PushManager: undefined })).toBe('unsupported');
    expect(asked).toBe(0);
    expect(await as(page)).toBeNull();
    const denied = Object.assign(function Notification() {}, { requestPermission: async () => 'denied' });
    expect(await as({ ...page, Notification: denied })).toBe('blocked');
  });

  test('the service worker shows one fixed notice under the page\'s tag, and handles no request', async () => {
    const listeners = new Map<string, (event?: unknown) => void>();
    const shown: Array<{ title: string; options: { body: string; tag: string; icon: string } }> = [];
    const opened: string[] = [];
    let focused = 0;
    let closed = 0;
    let cachesRead = 0;
    let matchPages: Array<{ url: string; focus: () => Promise<string> }> = [];
    const savedSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
    const savedCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
    const mockSelf = {
      location: { origin: 'https://vigil.example.test' },
      addEventListener: (type: string, fn: (event?: unknown) => void) => { listeners.set(type, fn); },
      skipWaiting: () => Promise.resolve(),
      clients: {
        claim: () => Promise.resolve(),
        matchAll: async () => matchPages,
        openWindow: async (url: string) => { opened.push(url); return url; },
      },
      registration: {
        showNotification: async (title: string, options: { body: string; tag: string; icon: string }) => {
          shown.push({ title, options });
        },
      },
    };
    Object.defineProperty(globalThis, 'self', { configurable: true, value: mockSelf });
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      get() {
        cachesRead += 1;
        throw new Error('service worker must not touch caches');
      },
    });
    try {
      await import(`../public${SERVICE_WORKER_PATH}?sw-test=${Date.now()}`);
      expect([...listeners.keys()].sort()).toEqual(['activate', 'install', 'notificationclick', 'push']);
      expect(listeners.has('fetch')).toBe(false);

      const waitPromises: Array<Promise<unknown>> = [];
      listeners.get('push')!({
        get data() {
          throw new Error('service worker must not read event.data');
        },
        waitUntil: (p: Promise<unknown>) => { waitPromises.push(p); },
      });
      await Promise.all(waitPromises);
      expect(shown).toEqual([{
        title: 'Vigil',
        options: { body: 'A reply is waiting.', tag: REPLY_NOTICE_TAG, icon: '/vigil-icon.svg' },
      }]);

      waitPromises.length = 0;
      matchPages = [{ url: 'https://vigil.example.test/chat', focus: async () => { focused += 1; return 'focused'; } }];
      listeners.get('notificationclick')!({
        notification: { close: () => { closed += 1; } },
        waitUntil: (p: Promise<unknown>) => { waitPromises.push(p); },
      });
      await Promise.all(waitPromises);
      expect(closed).toBe(1);
      expect(focused).toBe(1);
      expect(opened).toEqual([]);

      waitPromises.length = 0;
      matchPages = [{ url: 'https://other.example.test/', focus: async () => { focused += 1; return 'focused'; } }];
      listeners.get('notificationclick')!({
        notification: { close: () => { closed += 1; } },
        waitUntil: (p: Promise<unknown>) => { waitPromises.push(p); },
      });
      await Promise.all(waitPromises);
      expect(closed).toBe(2);
      expect(focused).toBe(1);
      expect(opened).toEqual(['/']);
      expect(cachesRead).toBe(0);
    } finally {
      if (savedSelf) Object.defineProperty(globalThis, 'self', savedSelf);
      else Reflect.deleteProperty(globalThis, 'self');
      if (savedCaches) Object.defineProperty(globalThis, 'caches', savedCaches);
      else Reflect.deleteProperty(globalThis, 'caches');
    }
  });

  test('the Client Core asks for the key and for cut-off replies only while Notify is on', async () => {
    const readHelloFeatures = (frame: object | undefined): string[] => {
      const caps: unknown = frame ? Reflect.get(frame, 'capabilities') : undefined;
      const features: unknown = caps && typeof caps === 'object' ? Reflect.get(caps, 'features') : undefined;
      return Array.isArray(features)
        ? features.filter((item): item is string => typeof item === 'string')
        : [];
    };

    const offLive = await mountLiveVigilSession({
      features: ['presence', 'chips', 'get_state', 'web_push', 'resume_playback', 'playback_received'],
    });
    try {
      await waitFor(() => offLive.gateway.sentOf('hello').length >= 1, 1500, 'default hello');
      const offFeatures = readHelloFeatures(offLive.gateway.sentOf('hello')[0]);
      expect(offFeatures).not.toContain('web_push');
      expect(offFeatures).not.toContain('resume_playback');
      expect(offFeatures).not.toContain('playback_received');
    } finally {
      await offLive.cleanup();
    }

    const onLive = await mountLiveVigilSession({
      features: ['presence', 'chips', 'get_state', 'web_push', 'resume_playback', 'playback_received'],
      beforeMount: (dom) => {
        dom.window.localStorage.setItem(REPLY_NOTICE_KEY, '1');
      },
    });
    try {
      await waitFor(() => onLive.gateway.sentOf('hello').length >= 1, 1500, 'notify-on hello');
      const onFeatures = readHelloFeatures(onLive.gateway.sentOf('hello')[0]);
      expect(onFeatures).toContain('web_push');
      expect(onFeatures).toContain('resume_playback');
      expect(onFeatures).toContain('playback_received');
    } finally {
      await onLive.cleanup();
    }
  });

  test('missing or restricted serviceWorker/Notification degrades cleanly without throwing', async () => {
    const throwing = Object.assign(function Notification() {}, {
      requestPermission: async () => { throw new Error('SecurityError'); },
    });
    const scope = Object.assign(Object.create(null), {
      isSecureContext: true,
      navigator: { serviceWorker: {} },
      PushManager() {},
      Notification: throwing,
    });
    expect(await allowReplyNotice(scope)).toBe('blocked');
    expect(await clearReplyNotices()).toBe(0);
    expect(await dropReplyNotice()).toBe(false);
    expect(await subscribeReplyNotice('k')).toEqual({ refused: 'unsupported' });
  });
});
