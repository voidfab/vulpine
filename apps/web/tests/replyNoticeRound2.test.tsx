import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReplyNoticeSection } from '../src/operations/sections/SessionOptions';
import { REPLY_NOTICE_KEY, REPLY_NOTICE_TAG, SERVICE_WORKER_PATH, type ReplyNoticeState } from '../src/session/replyNotice';
import {
  classifyWebPushCapability,
  createReplyNoticeCoordinator,
  createReplyNoticeLifecycleController,
  evaluateRoomLineAlert,
  FIXED_REPLY_NOTICE_TEXT,
  type ReplyNoticeCoordinator,
  type ReplyNoticeSnapshot,
  type WebPushEnvironment,
} from '../src/session/replyNoticeRound2';
import { createVigilSessionActions } from '../src/session/vigilSessionActions';
import { dispatchVigilBridgeEvent } from '../src/session/vigilSessionEvents';
import { waitFor } from './dom/harness';
import {
  applyStateAction,
  createVigilActionsContext,
  createVigilBridgeEventContext,
  createVigilClientDouble,
  mountLiveVigilSession,
} from './dom/sessionHarness';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    dump: () => Object.fromEntries(data.entries()),
  };
}

const DESKTOP_APIS = {
  isSecureContext: true,
  protocol: 'https:',
  hostname: 'vigil.example',
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  notificationPermission: 'default',
} satisfies Partial<WebPushEnvironment>;

describe('Web Push round 2 capability matrix', () => {
  test('classifies Chrome desktop, Firefox desktop, and Safari macOS on secure contexts', () => {
    const chrome = classifyWebPushCapability({
      ...DESKTOP_APIS,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    expect(chrome.browser).toBe('chrome_desktop');
    expect(chrome.status).toBe('supported');
    expect(chrome.replyNoticeState).toBeNull();

    const firefox = classifyWebPushCapability({
      ...DESKTOP_APIS,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
    });
    expect(firefox.browser).toBe('firefox_desktop');
    expect(firefox.status).toBe('supported');

    const safari = classifyWebPushCapability({
      ...DESKTOP_APIS,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    });
    expect(safari.browser).toBe('safari_macos');
    expect(safari.status).toBe('supported');
  });

  test('requires Home-Screen standalone PWA on iOS Safari and iPadOS Safari', () => {
    const iosTab = classifyWebPushCapability({
      ...DESKTOP_APIS,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      standalone: false,
      displayModeStandalone: false,
      hasPushManager: false,
      hasNotification: false,
    });
    expect(iosTab.browser).toBe('ios_safari');
    expect(iosTab.status).toBe('ios_install_required');
    expect(iosTab.replyNoticeState).toBe('unsupported');
    expect(iosTab.message).toContain('Home Screen');

    const iosStandalone = classifyWebPushCapability({
      ...DESKTOP_APIS,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      standalone: true,
    });
    expect(iosStandalone.browser).toBe('ios_safari');
    expect(iosStandalone.standalone).toBe(true);
    expect(iosStandalone.status).toBe('supported');

    const ipadDesktopUaStandalone = classifyWebPushCapability({
      ...DESKTOP_APIS,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      maxTouchPoints: 5,
      displayModeStandalone: true,
    });
    expect(ipadDesktopUaStandalone.browser).toBe('ios_safari');
    expect(ipadDesktopUaStandalone.status).toBe('supported');
  });

  test('distinguishes insecure HTTP origins from localhost and never throws on missing globals', () => {
    const httpRemote = classifyWebPushCapability({
      ...DESKTOP_APIS,
      isSecureContext: false,
      protocol: 'http:',
      hostname: '203.0.113.40',
      userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
    });
    expect(httpRemote.status).toBe('insecure');
    expect(httpRemote.replyNoticeState).toBe('insecure');
    expect(httpRemote.message).toContain('https');

    const httpLocalhost = classifyWebPushCapability({
      ...DESKTOP_APIS,
      isSecureContext: true,
      protocol: 'http:',
      hostname: 'localhost',
      userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
    });
    expect(httpLocalhost.status).toBe('supported');

    const blocked = classifyWebPushCapability({
      ...DESKTOP_APIS,
      userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
      notificationPermission: 'denied',
    });
    expect(blocked.status).toBe('permission_blocked');
    expect(blocked.replyNoticeState).toBe('blocked');

    const hostileScope = {
      isSecureContext: true,
      get matchMedia() {
        throw new Error('blocked');
      },
    };
    const empty = classifyWebPushCapability(hostileScope);
    expect(empty.status).toBe('unsupported');
  });
});

describe('Web Push round 2 coordinator & room-line policy', () => {
  test('rehydrates stored preference and re-registers subscription across gateway reconnect', async () => {
    const storage = memoryStorage({ [REPLY_NOTICE_KEY]: '1' });
    const registered: Array<string | null> = [];
    const seen: ReplyNoticeSnapshot[] = [];

    const coordinator = createReplyNoticeCoordinator({
      storage,
      environment: {
        ...DESKTOP_APIS,
        userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
        notificationPermission: 'granted',
      },
      readExistingSubscription: async () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/existing' }),
      subscribeWithKey: async () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/fresh' }),
      registerWebPush: (endpoint) => {
        registered.push(endpoint);
        return registered.length > 1;
      },
      onStateChange: (snap) => seen.push(snap),
    });

    const rehydrated = await coordinator.rehydrate();
    expect(rehydrated.on).toBe(true);
    expect(rehydrated.endpoint).toBe('https://fcm.googleapis.com/fcm/send/existing');
    expect(rehydrated.state).toBe('waiting');

    const reconnected = coordinator.onGatewayConnected();
    expect(reconnected.state).toBe('on');
    expect(registered).toEqual([
      'https://fcm.googleapis.com/fcm/send/existing',
      'https://fcm.googleapis.com/fcm/send/existing',
    ]);

    const subscribed = await coordinator.onWebPushKey('B'.repeat(87));
    expect(subscribed.state).toBe('on');
    expect(subscribed.endpoint).toBe('https://fcm.googleapis.com/fcm/send/fresh');
    expect(seen.length).toBeGreaterThan(0);

    let dropped = 0;
    const offCoordinator = createReplyNoticeCoordinator({
      storage,
      environment: { ...DESKTOP_APIS, userAgent: 'Mozilla/5.0 Chrome/131.0.0.0', notificationPermission: 'granted' },
      registerWebPush: (endpoint) => {
        registered.push(endpoint);
        return true;
      },
      dropSubscription: async () => {
        dropped += 1;
        return true;
      },
    });
    const turnedOff = await offCoordinator.setEnabled(false);
    expect(turnedOff.on).toBe(false);
    expect(turnedOff.state).toBe('off');
    expect(dropped).toBe(1);
    expect(storage.dump()[REPLY_NOTICE_KEY]).toBe('0');
    expect(registered.at(-1)).toBeNull();
  });

  test('marks gateway_off when session starts without web_push_key and resets on reconnect', () => {
    const storage = memoryStorage({ [REPLY_NOTICE_KEY]: '1' });
    const coordinator = createReplyNoticeCoordinator({
      storage,
      environment: { ...DESKTOP_APIS, userAgent: 'Mozilla/5.0 Firefox/133.0' },
    });

    expect(coordinator.onSessionStarted().state).toBe('gateway_off');
    expect(coordinator.onGatewayConnected().state).toBe('waiting');
  });

  test('enforces room-line alert eligibility with zero payload and fixed notice', () => {
    expect(FIXED_REPLY_NOTICE_TEXT).toBe('A reply is waiting.');

    expect(
      evaluateRoomLineAlert({
        replyNoticeOn: true,
        state: 'on',
        endpoint: 'https://push.apple.com/1',
        linkConnected: false,
        pageVisible: false,
        subscriptionRoom: 'kitchen',
        lineRoom: 'kitchen',
        turnId: 'turn-1',
      }),
    ).toEqual({
      eligible: true,
      reason: 'detached_page_room_line',
      noticeText: 'A reply is waiting.',
    });

    expect(
      evaluateRoomLineAlert({
        replyNoticeOn: true,
        state: 'on',
        endpoint: 'https://push.apple.com/1',
        linkConnected: true,
        pageVisible: true,
      }).reason,
    ).toBe('page_active');

    expect(
      evaluateRoomLineAlert({
        replyNoticeOn: true,
        state: 'on',
        endpoint: 'https://push.apple.com/1',
        linkConnected: false,
        pageVisible: false,
        hasPayload: true,
      }).reason,
    ).toBe('payload_forbidden');

    expect(
      evaluateRoomLineAlert({
        replyNoticeOn: true,
        state: 'on',
        endpoint: 'https://push.apple.com/1',
        linkConnected: false,
        pageVisible: false,
        noticeText: 'Spoken words leaked',
      }).reason,
    ).toBe('non_fixed_notice_forbidden');
  });

  test('handles notification-click tap/focus resumption and clears waiting notices', async () => {
    const storage = memoryStorage({ [REPLY_NOTICE_KEY]: '1' });
    let cleared = 0;
    const resumed: Array<{ turnId: string | null; source: string }> = [];

    const coordinator = createReplyNoticeCoordinator({
      storage,
      environment: { ...DESKTOP_APIS, userAgent: 'Mozilla/5.0 Chrome/131.0.0.0', notificationPermission: 'granted' },
      clearNotices: async () => {
        cleared += 1;
        return 1;
      },
      onResumeReplies: (req) => resumed.push(req),
    });

    await coordinator.handleNotificationClick({ tag: 'other-tag', turnId: 'turn-ignore' });
    expect(resumed).toEqual([]);

    const clicked = await coordinator.handleNotificationClick({ tag: REPLY_NOTICE_TAG, turnId: 'turn-42' });
    expect(cleared).toBe(1);
    expect(clicked.pendingResumeTurnId).toBe('turn-42');
    expect(clicked.resumeRequestsCount).toBe(1);
    expect(resumed).toEqual([{ turnId: 'turn-42', source: 'notification_click' }]);

    await coordinator.onPlaybackResumeStarted('turn-42');
    expect(cleared).toBe(2);
  });

  test('executes sw.js behaviorally (fixed notice, zero payload, focus/openWindow) and wires live useVigilSession, lifecycle controller, and setReplyNotice', async () => {
    const workerSource = await Bun.file(new URL(`../public${SERVICE_WORKER_PATH}`, import.meta.url)).text();
    const listeners = new Map<string, (event: unknown) => void>();
    const shown: Array<{ title: string; options: unknown }> = [];
    const opened: string[] = [];
    let skipped = 0;
    let claimed = 0;
    let focused = 0;
    let matchClients: Array<{ url: string; focus: () => Promise<void> }> = [];
    const fakeWorkerGlobal = {
      location: { origin: 'https://vigil.example' },
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.set(type, fn);
      },
      skipWaiting: () => {
        skipped += 1;
        return Promise.resolve();
      },
      registration: {
        showNotification: (title: string, options: unknown) => {
          shown.push({ title, options });
          return Promise.resolve();
        },
      },
      clients: {
        claim: () => {
          claimed += 1;
          return Promise.resolve();
        },
        matchAll: async () => matchClients,
        openWindow: async (url: string) => {
          opened.push(url);
        },
      },
    };
    const runWorker = new Function('self', workerSource);
    runWorker(fakeWorkerGlobal);

    const waitPromises: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => { waitPromises.push(p); };
    listeners.get('install')!({});
    listeners.get('activate')!({ waitUntil });
    listeners.get('push')!({
      get data() {
        throw new Error('sw.js must never read event.data');
      },
      waitUntil,
    });
    let closedCount = 0;
    matchClients = [{ url: 'https://vigil.example/room', focus: async () => { focused += 1; } }];
    listeners.get('notificationclick')!({
      notification: { close: () => { closedCount += 1; } },
      waitUntil,
    });
    await Promise.all(waitPromises.splice(0));
    matchClients = [];
    listeners.get('notificationclick')!({
      notification: { close: () => { closedCount += 1; } },
      waitUntil,
    });
    await Promise.all(waitPromises.splice(0));

    expect(skipped).toBe(1);
    expect(claimed).toBe(1);
    expect(shown).toEqual([
      {
        title: 'Vigil',
        options: { body: FIXED_REPLY_NOTICE_TEXT, tag: REPLY_NOTICE_TAG, icon: '/vigil-icon.svg' },
      },
    ]);
    expect(closedCount).toBe(2);
    expect(focused).toBe(1);
    expect(opened).toEqual(['/']);

    const live = await mountLiveVigilSession({
      features: ['presence', 'chips', 'get_state', 'web_push', 'resume_playback', 'playback_received'],
      beforeMount: (dom) => {
        dom.window.localStorage.setItem(REPLY_NOTICE_KEY, '1');
      },
    });
    try {
      const firstHello = live.gateway.sentOf('hello')[0]!;
      const firstCaps = Reflect.get(firstHello, 'capabilities');
      const firstFeatures = typeof firstCaps === 'object' && firstCaps !== null ? Reflect.get(firstCaps, 'features') : undefined;
      expect(Array.isArray(firstFeatures) && firstFeatures.includes('web_push')).toBe(true);
      expect(Array.isArray(firstFeatures) && firstFeatures.includes('resume_playback')).toBe(true);
      expect(Array.isArray(firstFeatures) && firstFeatures.includes('playback_received')).toBe(true);
      expect(live.session().replyNotice.on).toBe(true);

      await live.session().setReplyNotice(false);
      await waitFor(() => live.gateway.sockets.length === 2, 1500, 'rebind socket after disabling replyNotice');
      live.gateway.latest()!.openAndHandshake();
      await waitFor(() => live.gateway.sentOf('hello').length >= 2, 1500, 'second hello after disabling replyNotice');
      const secondHello = live.gateway.sentOf('hello')[1]!;
      const secondCaps = Reflect.get(secondHello, 'capabilities');
      const secondFeatures = typeof secondCaps === 'object' && secondCaps !== null ? Reflect.get(secondCaps, 'features') : undefined;
      expect(Array.isArray(secondFeatures) && secondFeatures.includes('web_push')).toBe(false);
      expect(live.session().replyNotice).toEqual({ on: false, state: 'off' });
      expect(live.dom.window.localStorage.getItem(REPLY_NOTICE_KEY)).toBe('0');
    } finally {
      await live.cleanup();
    }

    const storage = memoryStorage({ [REPLY_NOTICE_KEY]: '1' });
    const registered: Array<string | null> = [];
    const resumed: Array<{ turnId: string | null; source: string }> = [];
    let cleared = 0;
    let replyNoticeOn = true;
    let replyNoticeState: ReplyNoticeState = 'waiting';
    let subscribedKey = '';

    const coordinator = createReplyNoticeCoordinator({
      storage,
      environment: { ...DESKTOP_APIS, userAgent: 'Mozilla/5.0 Chrome/131.0.0.0', notificationPermission: 'granted' },
      registerWebPush: (endpoint) => {
        registered.push(endpoint);
        return true;
      },
      subscribeWithKey: async (key) => {
        subscribedKey = key;
        return { endpoint: 'https://fcm.googleapis.com/fcm/send/ui' };
      },
      clearNotices: async () => {
        cleared += 1;
        return 1;
      },
      onResumeReplies: (req) => resumed.push(req),
      onStateChange: (snapshot) => {
        replyNoticeState = snapshot.state;
      },
    });

    const coordinatorRef: { current: ReplyNoticeCoordinator | null } = { current: null };
    let swListener: ((event: { data?: unknown }) => void) | null = null;
    const lifecycle = createReplyNoticeLifecycleController(
      () => (coordinatorRef.current ??= coordinator),
      coordinatorRef,
      {
        addEventListener: (_type, listener) => { swListener = listener; },
        removeEventListener: () => { swListener = null; },
      },
    );
    lifecycle.start();
    await Promise.resolve();
    expect(coordinatorRef.current).toBe(coordinator);
    expect(swListener).not.toBeNull();

    const eventCtx = createVigilBridgeEventContext({
      client: createVigilClientDouble(),
      ensureReplyNoticeCoordinator: () => coordinator,
    });

    await dispatchVigilBridgeEvent({ type: 'ready', character: 'operator', characters: [], model: 'm1' }, eventCtx);
    expect(replyNoticeState).toBe('waiting');

    await dispatchVigilBridgeEvent({ type: 'session', sessionId: 'sess-1', sessionName: 'Main', model: 'm1' }, eventCtx);
    expect(replyNoticeState).toBe('gateway_off');

    const key = 'C'.repeat(87);
    await dispatchVigilBridgeEvent({ type: 'web_push_key', key }, eventCtx);
    await Promise.resolve();
    expect(subscribedKey).toBe(key);
    expect(replyNoticeState).toBe('on');
    expect(registered).toEqual(['https://fcm.googleapis.com/fcm/send/ui']);

    await dispatchVigilBridgeEvent({ type: 'playback_resume', state: 'started', turnId: 'turn-resume-1' }, eventCtx);
    await Promise.resolve();
    expect(eventCtx.activeTurnId.current).toBe('turn-resume-1');
    expect(cleared).toBe(1);

    swListener!({ data: { type: 'reply_notice_click', tag: REPLY_NOTICE_TAG, turnId: 'turn-sw-1' } });
    await waitFor(() => resumed.length === 1, 500, 'sw notification click resumes');
    expect(resumed).toEqual([{ turnId: 'turn-sw-1', source: 'notification_click' }]);

    const view: { on: boolean; state: ReplyNoticeState } = coordinator.toSessionReplyNotice();
    const html = renderToStaticMarkup(<ReplyNoticeSection session={{ replyNotice: view, setReplyNotice: async () => {} }} />);
    expect(html).toContain('checked');
    expect(html).not.toContain('data-line="reply-notice"');

    const actions = createVigilSessionActions(
      createVigilActionsContext({
        get replyNoticeOn() { return replyNoticeOn; },
        ensureReplyNoticeCoordinator: () => coordinator,
        setReplyNoticeOn: applyStateAction(() => replyNoticeOn, (v) => { replyNoticeOn = v; }),
        setReplyNoticeState: applyStateAction(() => replyNoticeState, (v) => { replyNoticeState = v; }),
      }),
    );
    await actions.setReplyNotice(false);
    expect(replyNoticeOn).toBe(false);
    expect(replyNoticeState).toBe('off');
    lifecycle.dispose();
  });

  test('setEnabled(false) sets state off synchronously before dropSubscription resolves and fences capability revocation races', async () => {
    const storage = memoryStorage({ [REPLY_NOTICE_KEY]: '1' });
    let permission: 'granted' | 'denied' = 'granted';
    let resolveDrop: ((value: boolean) => void) | null = null;
    let resolveSubscribe: ((value: { endpoint: string }) => void) | null = null;
    const env: WebPushEnvironment = {
      ...DESKTOP_APIS,
      userAgent: 'Mozilla/5.0 Chrome/131.0.0.0',
      get notificationPermission() {
        return permission;
      },
    };

    const coordinator = createReplyNoticeCoordinator({
      storage,
      environment: env,
      registerWebPush: () => true,
      subscribeWithKey: () =>
        new Promise((resolve) => {
          resolveSubscribe = resolve;
        }),
      dropSubscription: () =>
        new Promise((resolve) => {
          resolveDrop = resolve;
        }),
    });

    const pendingSub = coordinator.onWebPushKey('K'.repeat(87));
    expect(coordinator.getSnapshot().state).toBe('subscribing');
    permission = 'denied';
    const afterReconnect = coordinator.onGatewayConnected();
    expect(afterReconnect.state).toBe('blocked');
    expect(afterReconnect.endpoint).toBeNull();
    resolveSubscribe!({ endpoint: 'https://fcm.googleapis.com/fcm/send/stale' });
    const settledSub = await pendingSub;
    expect(settledSub.state).toBe('blocked');
    expect(settledSub.endpoint).toBeNull();

    permission = 'granted';
    const pendingOff = coordinator.setEnabled(false);
    const midOff = coordinator.getSnapshot();
    expect(midOff.on).toBe(false);
    expect(midOff.state).toBe('off');
    expect(midOff.endpoint).toBeNull();
    coordinator.dispose();
    resolveDrop!(true);
    const afterOff = await pendingOff;
    expect(afterOff.on).toBe(false);
    expect(afterOff.state).toBe('off');
  });

  test('handleNotificationClick isolates hostile/flipping options getters, malformed inputs, throwing resume listener, and post-dispose calls', async () => {
    const storage = memoryStorage({ [REPLY_NOTICE_KEY]: '1' });
    const resumed: Array<{ turnId: string | null; source: string }> = [];
    let resumeShouldThrow = false;
    const coordinator = createReplyNoticeCoordinator({
      storage,
      environment: { ...DESKTOP_APIS, userAgent: 'Mozilla/5.0 Chrome/131.0.0.0', notificationPermission: 'granted' },
      clearNotices: async () => 1,
      onResumeReplies: (req) => {
        resumed.push(req);
        if (resumeShouldThrow) throw new Error('resume callback failed');
      },
    });

    const hostileOptions: unknown[] = [
      null,
      42,
      'bad',
      { get tag() { throw new Error('poisoned tag'); } },
      { tag: REPLY_NOTICE_TAG, get turnId() { throw new Error('poisoned turnId'); } },
      { tag: 123, turnId: 'turn-bad' },
      { tag: REPLY_NOTICE_TAG, turnId: 456 },
    ];
    for (const bad of hostileOptions) {
      const snap = await coordinator.handleNotificationClick(
        bad as Parameters<typeof coordinator.handleNotificationClick>[0],
      );
      expect(snap.resumeRequestsCount).toBe(0);
      expect(snap.pendingResumeTurnId).toBeNull();
    }
    expect(resumed).toEqual([]);

    let tagReads = 0;
    resumeShouldThrow = true;
    const clicked = await coordinator.handleNotificationClick({
      get tag(): string {
        tagReads += 1;
        if (tagReads > 1) throw new Error('TOCTOU tag read');
        return REPLY_NOTICE_TAG;
      },
      turnId: 'turn-99',
    });
    expect(tagReads).toBe(1);
    expect(clicked.resumeRequestsCount).toBe(1);
    expect(clicked.pendingResumeTurnId).toBe('turn-99');
    expect(resumed).toEqual([{ turnId: 'turn-99', source: 'notification_click' }]);

    coordinator.dispose();
    const afterDispose = await coordinator.handleNotificationClick({ tag: REPLY_NOTICE_TAG, turnId: 'turn-post' });
    expect(afterDispose.resumeRequestsCount).toBe(1);
    expect(afterDispose.pendingResumeTurnId).toBe('turn-99');
    expect(resumed).toHaveLength(1);
  });

  test('isolates hostile property getters and Proxy traps on WebPushEnvironment and RoomLineAlertInput', () => {
    let secureReads = 0;
    const hostileEnv: WebPushEnvironment = {
      protocol: 'https:',
      hostname: 'vigil.example',
      get isSecureContext() {
        secureReads += 1;
        if (secureReads > 1) throw new Error('TOCTOU isSecureContext');
        return true;
      },
      get userAgent() {
        throw new Error('poisoned ua');
      },
      get maxTouchPoints() {
        throw new Error('poisoned touch');
      },
      get standalone() {
        throw new Error('poisoned standalone');
      },
      get displayModeStandalone() {
        throw new Error('poisoned displayMode');
      },
      get hasServiceWorker() {
        throw new Error('poisoned sw');
      },
      hasPushManager: true,
      hasNotification: true,
      get notificationPermission() {
        throw new Error('poisoned perm');
      },
    };
    const cap = classifyWebPushCapability(hostileEnv);
    expect(secureReads).toBe(1);
    expect(cap.status).toBe('unsupported');
    expect(cap.browser).toBe('other');

    const hostileProxy = new Proxy(
      {},
      {
        has() {
          throw new Error('poisoned has trap');
        },
        get() {
          throw new Error('poisoned get trap');
        },
      },
    );
    expect(classifyWebPushCapability(hostileProxy).status).toBe('insecure');

    const throwingInputs: unknown[] = [
      null,
      undefined,
      'bad',
      { get hasPayload() { throw new Error('poisoned hasPayload'); } },
      { get noticeText() { throw new Error('poisoned noticeText'); } },
      { replyNoticeOn: true, state: 'on', endpoint: 'https://push.apple.com/1', linkConnected: false, pageVisible: false, get subscriptionRoom() { throw new Error('poisoned room'); } },
      { replyNoticeOn: true, state: 'on', endpoint: 'https://push.apple.com/1', linkConnected: false, pageVisible: false, turnId: 't1', pushedTurnIds: { has() { throw new Error('poisoned set'); } } },
    ];
    for (const bad of throwingInputs) {
      expect(evaluateRoomLineAlert(bad as Parameters<typeof evaluateRoomLineAlert>[0])).toEqual({
        eligible: false,
        reason: 'invalid_input',
        noticeText: null,
      });
    }

    let noticeReads = 0;
    let turnReads = 0;
    const singleReadDecision = evaluateRoomLineAlert({
      replyNoticeOn: true,
      state: 'on',
      endpoint: 'https://push.apple.com/1',
      linkConnected: false,
      pageVisible: false,
      get noticeText() {
        noticeReads += 1;
        if (noticeReads > 1) throw new Error('TOCTOU noticeText');
        return FIXED_REPLY_NOTICE_TEXT;
      },
      get turnId() {
        turnReads += 1;
        if (turnReads > 1) throw new Error('TOCTOU turnId');
        return 'turn-once';
      },
      pushedTurnIds: new Set<string>(),
    });
    expect(noticeReads).toBe(1);
    expect(turnReads).toBe(1);
    expect(singleReadDecision.eligible).toBe(true);

    const coordinator = createReplyNoticeCoordinator({
      storage: memoryStorage({ [REPLY_NOTICE_KEY]: '1' }),
      environment: { ...DESKTOP_APIS, userAgent: 'Mozilla/5.0 Chrome/131.0.0.0', notificationPermission: 'granted' },
    });
    const hostileRoomAlert = {
      linkConnected: false,
      pageVisible: false,
      get turnId() {
        throw new Error('poisoned coordinator turnId');
      },
    };
    expect(
      coordinator.canAlertForRoomLine(
        hostileRoomAlert as Parameters<typeof coordinator.canAlertForRoomLine>[0],
      ),
    ).toEqual({
      eligible: false,
      reason: 'invalid_input',
      noticeText: null,
    });
  });

  test('fails closed on throwing deps, whitespace endpoints, malformed keys, prototype SW payloads, and stale resume races', async () => {
    const storage = memoryStorage({ [REPLY_NOTICE_KEY]: '1' });
    const env = { ...DESKTOP_APIS, userAgent: 'Mozilla/5.0 Chrome/131.0.0.0', notificationPermission: 'default' as const };

    const permCoord = createReplyNoticeCoordinator({
      storage: memoryStorage(),
      environment: env,
      requestPermission: () => {
        throw new Error('gesture required');
      },
      dropSubscription: () => {
        throw new Error('sync drop failure');
      },
      clearNotices: () => {
        throw new Error('sync clear failure');
      },
    });
    expect((await permCoord.setEnabled(true)).state).toBe('blocked');
    expect((await permCoord.setEnabled(false)).state).toBe('off');
    expect((await permCoord.onPlaybackResumeStarted('t-1')).state).toBe('off');

    let subMode: 'blank' | 'throw' | 'ok' = 'blank';
    let regThrows = false;
    const keyCoord = createReplyNoticeCoordinator({
      storage,
      environment: { ...env, notificationPermission: 'granted' },
      readExistingSubscription: async () => ({ endpoint: '   \t  ' }),
      subscribeWithKey: async () => {
        if (subMode === 'blank') return { endpoint: '   ' };
        if (subMode === 'throw') throw new Error('push service down');
        return { endpoint: 'https://fcm.googleapis.com/fcm/send/ok' };
      },
      registerWebPush: () => {
        if (regThrows) throw new Error('socket closed');
        return true;
      },
    });
    const rehydrated = await keyCoord.rehydrate();
    expect(rehydrated.endpoint).toBeNull();
    expect(rehydrated.state).toBe('waiting');

    const blankKeySnap = await keyCoord.onWebPushKey('   ');
    expect(blankKeySnap.lastKey).toBeNull();
    expect(blankKeySnap.state).toBe('failed');

    const blankEndpointSnap = await keyCoord.onWebPushKey('K'.repeat(87));
    expect(blankEndpointSnap.endpoint).toBeNull();
    expect(blankEndpointSnap.state).toBe('failed');

    subMode = 'throw';
    const throwSubSnap = await keyCoord.onWebPushKey('L'.repeat(87));
    expect(throwSubSnap.endpoint).toBeNull();
    expect(throwSubSnap.state).toBe('failed');

    subMode = 'ok';
    regThrows = true;
    const throwRegSnap = await keyCoord.onWebPushKey('M'.repeat(87));
    expect(throwRegSnap.state).toBe('failed');
    expect(keyCoord.onGatewayConnected().state).toBe('waiting');

    let resolveClear: ((n: number) => void) | null = null;
    const emittedStates: ReplyNoticeState[] = [];
    const raceCoord = createReplyNoticeCoordinator({
      storage: memoryStorage({ [REPLY_NOTICE_KEY]: '1' }),
      environment: { ...env, notificationPermission: 'granted' },
      clearNotices: () => new Promise((resolve) => { resolveClear = resolve; }),
      dropSubscription: async () => true,
      onStateChange: (snap) => emittedStates.push(snap.state),
    });
    const malformedTurnIds: readonly unknown[] = [123, 456];
    raceCoord.recordRoomLineAlert(malformedTurnIds[0] as string);
    const pendingResume = raceCoord.onPlaybackResumeStarted(malformedTurnIds[1] as string);
    expect(raceCoord.getSnapshot().pendingResumeTurnId).toBeNull();
    await raceCoord.setEnabled(false);
    const countAfterOff = emittedStates.length;
    resolveClear!(1);
    await pendingResume;
    expect(emittedStates.length).toBe(countAfterOff);

    raceCoord.dispose();
    const prevKey = raceCoord.getSnapshot().lastKey;
    await raceCoord.onWebPushKey('Z'.repeat(87));
    expect(raceCoord.getSnapshot().lastKey).toBe(prevKey);

    let swListener: ((event: MessageEvent) => void) | null = null;
    let clicked = 0;
    const ref: { current: ReplyNoticeCoordinator | null } = { current: null };
    const swCoord = createReplyNoticeCoordinator({
      storage: memoryStorage({ [REPLY_NOTICE_KEY]: '1' }),
      environment: { ...env, notificationPermission: 'granted' },
      onResumeReplies: () => { clicked += 1; },
    });
    const lc = createReplyNoticeLifecycleController(
      () => (ref.current ??= swCoord),
      ref,
      {
        addEventListener: (_t, fn) => { swListener = fn; },
        removeEventListener: () => { swListener = null; },
      },
    );
    lc.start();
    const protoData = Object.create({ type: 'reply_notice_click', tag: REPLY_NOTICE_TAG, turnId: 'proto-turn' });
    swListener!({ data: protoData } as MessageEvent);
    await Promise.resolve();
    expect(clicked).toBe(0);
    lc.dispose();
  });
});
