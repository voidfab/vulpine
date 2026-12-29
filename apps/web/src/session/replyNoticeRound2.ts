// The Web Push browser capability matrix and Vigil coordinator.
// Keeps the fixed "A reply is waiting." notice with zero payload while adding browser-specific capability
// guidance (including iOS Safari Home-Screen standalone PWA checks), subscription rehydration, gateway reconnect
// resubscribe, room-line alert eligibility, and notification-click tap/focus resumption handoff.
import {
  clearReplyNotices,
  dropReplyNotice,
  persistReplyNotice,
  REPLY_NOTICE_TAG,
  replyNoticeLine,
  SERVICE_WORKER_PATH,
  storedReplyNotice,
  subscribeReplyNotice,
  type ReplyNoticeState,
} from './replyNotice';

export const FIXED_REPLY_NOTICE_TEXT = 'A reply is waiting.';

export type BrowserPushFamily = 'chrome_desktop' | 'firefox_desktop' | 'safari_macos' | 'ios_safari' | 'other';

export type WebPushCapabilityStatus =
  | 'supported'
  | 'insecure'
  | 'ios_install_required'
  | 'permission_blocked'
  | 'unsupported';

export type WebPushPermission = 'default' | 'granted' | 'denied' | 'unknown';

export type WebPushCapability = {
  status: WebPushCapabilityStatus;
  browser: BrowserPushFamily;
  secureContext: boolean;
  standalone: boolean;
  permission: WebPushPermission;
  replyNoticeState: Exclude<ReplyNoticeState, 'off' | 'waiting' | 'subscribing' | 'on' | 'gateway_off' | 'failed'> | null;
  message: string | null;
};

export type WebPushEnvironment = {
  isSecureContext?: unknown;
  protocol?: string | null;
  hostname?: string | null;
  userAgent?: string | null;
  maxTouchPoints?: number | null;
  standalone?: boolean | null;
  displayModeStandalone?: boolean | null;
  hasServiceWorker?: boolean;
  hasPushManager?: boolean;
  hasNotification?: boolean;
  notificationPermission?: unknown;
};

type StorageLike = Pick<globalThis.Storage, 'getItem' | 'setItem'> | null;

function safeGet(target: unknown, key: string): unknown {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return undefined;
  try {
    return Reflect.get(target, key);
  } catch {
    // REASON: Host objects in restricted browser frames or test mocks may throw on property traps.
    return undefined;
  }
}

function readOptionProp(target: unknown, key: string): { ok: true; value: unknown } | { ok: false } {
  if (target === undefined) return { ok: true, value: undefined };
  if (target === null || (typeof target !== 'object' && typeof target !== 'function')) return { ok: false };
  try {
    return { ok: true, value: Reflect.get(target, key) };
  } catch {
    // REASON: Hostile property getters or Proxy traps on notification-click options fail closed.
    return { ok: false };
  }
}

function readOwnProp(target: unknown, key: string): { ok: true; value: unknown } | { ok: false } {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return { ok: false };
  try {
    if (!Object.hasOwn(target, key)) return { ok: false };
    return { ok: true, value: Reflect.get(target, key) };
  } catch {
    // REASON: Hostile Proxy traps or property getters on untrusted message payloads fail closed.
    return { ok: false };
  }
}

function ownStringProp(target: unknown, key: string): string | null {
  const prop = readOwnProp(target, key);
  return prop.ok && typeof prop.value === 'string' ? prop.value : null;
}

function nonEmptyTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function trimmedEndpointProp(target: unknown): string | null {
  return nonEmptyTrimmedString(safeGet(target, 'endpoint'));
}

function finiteTouchPoints(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

function stringProp(target: unknown, key: string): string | null {
  const value = safeGet(target, key);
  return typeof value === 'string' ? value : null;
}

function safeHas(target: unknown, key: string): boolean {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return false;
  try {
    return Reflect.has(target, key);
  } catch {
    // REASON: Hostile Proxy has-traps fail closed without throwing.
    return false;
  }
}

function isWebPushEnvironment(input: WebPushEnvironment | object | undefined): input is WebPushEnvironment {
  return Boolean(
    input &&
      (safeHas(input, 'hasServiceWorker') ||
        safeHas(input, 'hasPushManager') ||
        safeHas(input, 'protocol') ||
        safeHas(input, 'userAgent')),
  );
}

function snapshotWebPushEnvironment(env: WebPushEnvironment): WebPushEnvironment {
  const rawStandalone = safeGet(env, 'standalone');
  const rawDisplayModeStandalone = safeGet(env, 'displayModeStandalone');
  return {
    isSecureContext: safeGet(env, 'isSecureContext'),
    protocol: stringProp(env, 'protocol'),
    hostname: stringProp(env, 'hostname'),
    userAgent: stringProp(env, 'userAgent'),
    maxTouchPoints: finiteTouchPoints(safeGet(env, 'maxTouchPoints')),
    standalone: typeof rawStandalone === 'boolean' ? rawStandalone : null,
    displayModeStandalone: typeof rawDisplayModeStandalone === 'boolean' ? rawDisplayModeStandalone : null,
    hasServiceWorker: Boolean(safeGet(env, 'hasServiceWorker')),
    hasPushManager: Boolean(safeGet(env, 'hasPushManager')),
    hasNotification: Boolean(safeGet(env, 'hasNotification')),
    notificationPermission: safeGet(env, 'notificationPermission'),
  };
}

function isStorageLike(value: unknown): value is Pick<globalThis.Storage, 'getItem' | 'setItem'> {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof safeGet(value, 'getItem') === 'function' &&
      typeof safeGet(value, 'setItem') === 'function',
  );
}

const LOCALHOST_SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.localhost$/;

function isLocalhostHost(hostname: string | null | undefined): boolean {
  if (!hostname) return false;
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1' || LOCALHOST_SUBDOMAIN_RE.test(lower);
}

function resolveSecureContext(env: WebPushEnvironment): boolean {
  const isSecureContext = env.isSecureContext;
  const protocol = typeof env.protocol === 'string' ? env.protocol.toLowerCase() : null;
  const hostname = typeof env.hostname === 'string' ? env.hostname : null;
  if (isSecureContext === false) return false;
  if (protocol !== null) {
    return protocol === 'https:' || (protocol === 'http:' && isLocalhostHost(hostname));
  }
  return isSecureContext === true;
}

function isIosUserAgent(ua: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
}

function isSafariMacOsUserAgent(ua: string): boolean {
  return /Safari\//i.test(ua) && /Macintosh|Mac OS X/i.test(ua) && !/(Chrome|Chromium|Edg|OPR|Firefox)\//i.test(ua);
}

function classifyBrowserFamily(userAgent: string | null | undefined, maxTouchPoints = 0): BrowserPushFamily {
  const ua = userAgent ?? '';
  if (!ua) return 'other';
  if (isIosUserAgent(ua, maxTouchPoints)) return 'ios_safari';
  if (/Firefox\//i.test(ua) && !/Seamonkey\//i.test(ua)) return 'firefox_desktop';
  if (/(Chrome|Chromium|Edg)\//i.test(ua)) return 'chrome_desktop';
  if (isSafariMacOsUserAgent(ua)) return 'safari_macos';
  return 'other';
}

function readDisplayModeStandalone(scope: unknown): boolean | null {
  const matchMedia = safeGet(scope, 'matchMedia');
  if (typeof matchMedia !== 'function') return null;
  try {
    const result = Reflect.apply(matchMedia, scope, ['(display-mode: standalone)']);
    const matches = safeGet(result, 'matches');
    return typeof matches === 'boolean' ? matches : null;
  } catch {
    // REASON: Restricted environments may deny matchMedia queries; treat as non-standalone.
    return null;
  }
}

function hasServiceWorkerSupport(nav: unknown): boolean {
  return Boolean(nav && (typeof nav === 'object' || typeof nav === 'function') && safeGet(nav, 'serviceWorker') !== undefined);
}

function readWebPushEnvironment(scope: unknown = globalThis): WebPushEnvironment {
  const nav = safeGet(scope, 'navigator');
  const loc = safeGet(scope, 'location');
  const notification = safeGet(scope, 'Notification');
  const rawStandalone = safeGet(nav, 'standalone');
  return {
    isSecureContext: safeGet(scope, 'isSecureContext'),
    protocol: stringProp(loc, 'protocol'),
    hostname: stringProp(loc, 'hostname'),
    userAgent: stringProp(nav, 'userAgent'),
    maxTouchPoints: finiteTouchPoints(safeGet(nav, 'maxTouchPoints')),
    standalone: typeof rawStandalone === 'boolean' ? rawStandalone : null,
    displayModeStandalone: readDisplayModeStandalone(scope),
    hasServiceWorker: hasServiceWorkerSupport(nav),
    hasPushManager: typeof safeGet(scope, 'PushManager') === 'function',
    hasNotification: typeof notification === 'function',
    notificationPermission: safeGet(notification, 'permission'),
  };
}

function normalizePermission(raw: unknown): WebPushPermission {
  if (raw === 'default' || raw === 'granted' || raw === 'denied') return raw;
  return 'unknown';
}

/** Pure browser capability classifier covering Chrome, Firefox, Safari macOS, and iOS Safari standalone PWAs. */
export function classifyWebPushCapability(input?: WebPushEnvironment | object): WebPushCapability {
  const env: WebPushEnvironment = isWebPushEnvironment(input)
    ? snapshotWebPushEnvironment(input)
    : readWebPushEnvironment(input ?? globalThis);

  const browser = classifyBrowserFamily(env.userAgent, env.maxTouchPoints ?? 0);
  const secureContext = resolveSecureContext(env);
  const standalone = env.standalone === true || env.displayModeStandalone === true;
  const permission = normalizePermission(env.notificationPermission);

  if (!secureContext) {
    return {
      status: 'insecure',
      browser,
      secureContext: false,
      standalone,
      permission,
      replyNoticeState: 'insecure',
      message: replyNoticeLine('insecure') ?? 'Needs https, or this page opened on localhost.',
    };
  }

  if (browser === 'ios_safari' && !standalone) {
    return {
      status: 'ios_install_required',
      browser,
      secureContext: true,
      standalone: false,
      permission,
      replyNoticeState: 'unsupported',
      message: 'On iOS Safari, add Vigil to your Home Screen and open it from there to enable reply notices.',
    };
  }

  const hasApis = Boolean(env.hasServiceWorker && env.hasPushManager && env.hasNotification);
  if (!hasApis) {
    return {
      status: 'unsupported',
      browser,
      secureContext: true,
      standalone,
      permission,
      replyNoticeState: 'unsupported',
      message:
        browser === 'safari_macos'
          ? 'Safari on macOS requires Push API and Service Worker support enabled for this origin.'
          : (replyNoticeLine('unsupported') ?? 'This browser has no Web Push.'),
    };
  }

  if (permission === 'denied') {
    return {
      status: 'permission_blocked',
      browser,
      secureContext: true,
      standalone,
      permission,
      replyNoticeState: 'blocked',
      message: replyNoticeLine('blocked') ?? "Notifications are blocked for this page in the browser's settings.",
    };
  }

  return {
    status: 'supported',
    browser,
    secureContext: true,
    standalone,
    permission,
    replyNoticeState: null,
    message: null,
  };
}

export type RoomLineAlertInput = {
  replyNoticeOn: boolean;
  state: ReplyNoticeState;
  endpoint: string | null;
  linkConnected: boolean;
  pageVisible: boolean;
  subscriptionRoom?: string | null;
  lineRoom?: string | null;
  turnId?: string | null;
  pushedTurnIds?: ReadonlySet<string>;
  noticeText?: string;
  hasPayload?: boolean;
};

export type RoomLineAlertDecision = {
  eligible: boolean;
  reason: string;
  noticeText: string | null;
};

type RawRoomLineAlertFields = {
  hasPayload?: unknown;
  noticeText?: unknown;
  replyNoticeOn?: unknown;
  state?: unknown;
  endpoint?: unknown;
  linkConnected?: unknown;
  pageVisible?: unknown;
  subscriptionRoom?: unknown;
  lineRoom?: unknown;
  turnId?: unknown;
  pushedTurnIds?: unknown;
};

function optionalTrimmedRoom(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  return { ok: true, value: raw.trim() || null };
}

function checkRoomMatch(rawSubRoom: unknown, rawLineRoom: unknown): RoomLineAlertDecision | null {
  const sub = optionalTrimmedRoom(rawSubRoom);
  const line = optionalTrimmedRoom(rawLineRoom);
  if (!sub.ok || !line.ok) {
    return { eligible: false, reason: 'invalid_input', noticeText: null };
  }
  if (sub.value !== null && line.value !== null && sub.value !== line.value) {
    return { eligible: false, reason: 'room_mismatch', noticeText: null };
  }
  return null;
}

function hasSetEntry(setLike: unknown, value: string): { ok: true; present: boolean } | { ok: false } {
  const hasFn = safeGet(setLike, 'has');
  if (typeof hasFn !== 'function') return { ok: false };
  try {
    return { ok: true, present: Boolean(Reflect.apply(hasFn, setLike, [value])) };
  } catch {
    // REASON: Hostile pushedTurnIds Set traps fail closed.
    return { ok: false };
  }
}

function checkTurnNotPushed(rawTurnId: unknown, pushedTurnIds: unknown): RoomLineAlertDecision | null {
  if (rawTurnId === undefined || rawTurnId === null) return null;
  if (typeof rawTurnId !== 'string') {
    return { eligible: false, reason: 'invalid_input', noticeText: null };
  }
  if (rawTurnId.length === 0 || pushedTurnIds === undefined) return null;
  const lookup = hasSetEntry(pushedTurnIds, rawTurnId);
  if (!lookup.ok) return { eligible: false, reason: 'invalid_input', noticeText: null };
  return lookup.present ? { eligible: false, reason: 'already_pushed_for_turn', noticeText: null } : null;
}

function readOptionProps<K extends string>(input: unknown, keys: readonly K[]): Partial<Record<K, unknown>> | null {
  if (!input || (typeof input !== 'object' && typeof input !== 'function')) return null;
  const out: Partial<Record<K, unknown>> = {};
  for (const key of keys) {
    const prop = readOptionProp(input, key);
    if (!prop.ok) return null;
    out[key] = prop.value;
  }
  return out;
}

const EVALUATE_ALERT_KEYS = [
  'hasPayload', 'noticeText', 'replyNoticeOn', 'state', 'endpoint',
  'linkConnected', 'pageVisible', 'subscriptionRoom', 'lineRoom', 'turnId', 'pushedTurnIds',
] as const;

const ROOM_LINE_ALERT_KEYS = [
  'linkConnected', 'pageVisible', 'subscriptionRoom', 'lineRoom', 'turnId', 'noticeText', 'hasPayload',
] as const;

function checkNoticeContract(fields: RawRoomLineAlertFields): RoomLineAlertDecision | null {
  if (fields.hasPayload) {
    return { eligible: false, reason: 'payload_forbidden', noticeText: null };
  }
  if (fields.noticeText !== undefined && fields.noticeText !== FIXED_REPLY_NOTICE_TEXT) {
    return { eligible: false, reason: 'non_fixed_notice_forbidden', noticeText: null };
  }
  return null;
}

function checkActiveChannel(fields: RawRoomLineAlertFields): RoomLineAlertDecision | null {
  const endpoint = nonEmptyTrimmedString(fields.endpoint);
  if (fields.replyNoticeOn !== true || fields.state !== 'on' || endpoint === null) {
    return { eligible: false, reason: 'reply_notice_inactive', noticeText: null };
  }
  if (fields.linkConnected === true && fields.pageVisible === true) {
    return { eligible: false, reason: 'page_active', noticeText: null };
  }
  return null;
}

function evaluateRoomLineAlertFields(fields: RawRoomLineAlertFields): RoomLineAlertDecision {
  const contractBlock = checkNoticeContract(fields);
  if (contractBlock) return contractBlock;
  const channelBlock = checkActiveChannel(fields);
  if (channelBlock) return channelBlock;
  const roomBlock = checkRoomMatch(fields.subscriptionRoom, fields.lineRoom);
  if (roomBlock) return roomBlock;
  const turnBlock = checkTurnNotPushed(fields.turnId, fields.pushedTurnIds);
  if (turnBlock) return turnBlock;
  return { eligible: true, reason: 'detached_page_room_line', noticeText: FIXED_REPLY_NOTICE_TEXT };
}

/** Pure room-line alert eligibility gate aligned (fixed notice, zero payload). */
export function evaluateRoomLineAlert(input: RoomLineAlertInput): RoomLineAlertDecision {
  const props = readOptionProps(input, EVALUATE_ALERT_KEYS);
  if (!props) return { eligible: false, reason: 'invalid_input', noticeText: null };
  return evaluateRoomLineAlertFields(props);
}

export type ReplyNoticeSnapshot = {
  on: boolean;
  state: ReplyNoticeState;
  endpoint: string | null;
  lastKey: string | null;
  capability: WebPushCapability;
  pendingResumeTurnId: string | null;
  resumeRequestsCount: number;
};

export type ReplyNoticeSessionView = {
  on: boolean;
  state: ReplyNoticeState;
};

export type ExistingPushSubscription = {
  endpoint: string;
};

export type ReplyNoticeCoordinatorDeps = {
  storage?: StorageLike;
  environment?: WebPushEnvironment | object;
  requestPermission?: () => Promise<NotificationPermission>;
  subscribeWithKey?: (key: string) => Promise<{ endpoint: string } | { refused: string }>;
  readExistingSubscription?: () => Promise<ExistingPushSubscription | null>;
  dropSubscription?: () => Promise<boolean>;
  clearNotices?: () => Promise<number>;
  registerWebPush?: (endpoint: string | null) => boolean;
  onResumeReplies?: (request: { turnId: string | null; source: 'notification_click' | 'focus' | 'reconnect' }) => void;
  onStateChange?: (snapshot: ReplyNoticeSnapshot) => void;
};

export type ReplyNoticeCoordinator = {
  getSnapshot(): ReplyNoticeSnapshot;
  toSessionReplyNotice(): ReplyNoticeSessionView;
  rehydrate(): Promise<ReplyNoticeSnapshot>;
  setEnabled(on: boolean): Promise<ReplyNoticeSnapshot>;
  onGatewayConnected(): ReplyNoticeSnapshot;
  onWebPushKey(key: string): Promise<ReplyNoticeSnapshot>;
  onSessionStarted(): ReplyNoticeSnapshot;
  onPlaybackResumeStarted(turnId: string): Promise<ReplyNoticeSnapshot>;
  handleNotificationClick(options?: { turnId?: string | null; tag?: string | null }): Promise<ReplyNoticeSnapshot>;
  canAlertForRoomLine(input: Omit<RoomLineAlertInput, 'replyNoticeOn' | 'state' | 'endpoint' | 'pushedTurnIds'>): RoomLineAlertDecision;
  recordRoomLineAlert(turnId: string): void;
  dispose(): void;
};

async function defaultReadExistingSubscription(): Promise<ExistingPushSubscription | null> {
  try {
    const nav = safeGet(globalThis, 'navigator');
    const sw = safeGet(nav, 'serviceWorker');
    const getRegistration = safeGet(sw, 'getRegistration');
    if (!sw || typeof getRegistration !== 'function') return null;
    const registration = await Reflect.apply(getRegistration, sw, [SERVICE_WORKER_PATH]);
    const pushManager = safeGet(registration, 'pushManager');
    const getSubscription = safeGet(pushManager, 'getSubscription');
    if (!pushManager || typeof getSubscription !== 'function') return null;
    const existing = await Reflect.apply(getSubscription, pushManager, []);
    const endpoint = trimmedEndpointProp(existing);
    return endpoint ? { endpoint } : null;
  } catch {
    // REASON: Missing/restricted ServiceWorker registration during rehydration degrades to unsubscribed state.
    return null;
  }
}

async function defaultRequestPermission(): Promise<NotificationPermission> {
  const notification = safeGet(globalThis, 'Notification');
  const req = safeGet(notification, 'requestPermission');
  if (!notification || typeof req !== 'function') return 'denied';
  try {
    const result = await Reflect.apply(req, notification, []);
    if (result === 'granted' || result === 'denied' || result === 'default') return result;
    return 'denied';
  } catch {
    // REASON: Restricted Notification.requestPermission() contexts degrade cleanly to denied.
    return 'denied';
  }
}

function safeCallAsync<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return Promise.resolve(fn()).catch(() => {
      // REASON: Best-effort async host or dependency rejections must not leave unhandled rejections.
      return fallback;
    });
  } catch {
    // REASON: Synchronous throws from host or dependency callbacks degrade cleanly to fallback.
    return Promise.resolve(fallback);
  }
}

function isValidClickTag(tag: unknown): boolean {
  return tag === undefined || tag === null || tag === '' || tag === REPLY_NOTICE_TAG;
}

function parseNotificationClickOptions(
  options: unknown,
): { ok: true; turnId: string | null | undefined } | { ok: false } {
  const tagProp = readOptionProp(options, 'tag');
  const turnIdProp = readOptionProp(options, 'turnId');
  if (!tagProp.ok || !turnIdProp.ok || !isValidClickTag(tagProp.value)) return { ok: false };
  const rawTurnId = turnIdProp.value;
  if (rawTurnId !== undefined && rawTurnId !== null && typeof rawTurnId !== 'string') {
    return { ok: false };
  }
  return { ok: true, turnId: rawTurnId };
}

function parseSwReplyNoticeClick(event: MessageEvent): { tag: string | null; turnId: string | null } | null {
  const data = safeGet(event, 'data');
  const typeProp = readOwnProp(data, 'type');
  if (!typeProp.ok || typeProp.value !== 'reply_notice_click') return null;
  return { tag: ownStringProp(data, 'tag'), turnId: ownStringProp(data, 'turnId') };
}

function dispatchSwClick(coordinator: ReplyNoticeCoordinator, click: { tag: string | null; turnId: string | null }): void {
  void safeCallAsync(() => coordinator.handleNotificationClick(click), undefined);
}

function safeDisposeCoordinator(
  coordinator: ReplyNoticeCoordinator,
  coordinatorRef: { current: ReplyNoticeCoordinator | null },
): void {
  try {
    coordinator.dispose();
  } catch {
    // REASON: Coordinator dispose failure must not prevent clearing coordinatorRef.
  }
  if (coordinatorRef.current === coordinator) coordinatorRef.current = null;
}

export type ServiceWorkerMessageSource = Readonly<{
  addEventListener?: (type: 'message', listener: (event: MessageEvent) => void) => void;
  removeEventListener?: (type: 'message', listener: (event: MessageEvent) => void) => void;
}>;

export type ReplyNoticeLifecycleController = Readonly<{
  start: () => void;
  rebind: () => void;
  dispose: () => void;
}>;

export function createReplyNoticeLifecycleController(
  ensureCoordinator: () => ReplyNoticeCoordinator,
  coordinatorRef: { current: ReplyNoticeCoordinator | null },
  serviceWorker: ServiceWorkerMessageSource | undefined =
    typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined,
): ReplyNoticeLifecycleController {
  let disposed = false;
  let lifecycleEpoch = 0;
  let activeCoordinator: ReplyNoticeCoordinator | null = null;
  let activeListener: ((event: MessageEvent) => void) | null = null;

  const detach = () => {
    lifecycleEpoch += 1;
    const prevListener = activeListener;
    const prevCoordinator = activeCoordinator;
    activeListener = null;
    activeCoordinator = null;
    if (prevListener) {
      try {
        serviceWorker?.removeEventListener?.('message', prevListener);
      } catch {
        // REASON: throwing removeEventListener on teardown must not leak the coordinator
      }
    }
    if (prevCoordinator) safeDisposeCoordinator(prevCoordinator, coordinatorRef);
  };

  const isAttached = (epoch: number, coordinator: ReplyNoticeCoordinator): boolean =>
    !disposed && epoch === lifecycleEpoch && activeCoordinator === coordinator && coordinatorRef.current === coordinator;

  const attach = () => {
    if (disposed) return;
    detach();
    const epoch = lifecycleEpoch;
    const coordinator = ensureCoordinator();
    if (disposed || epoch !== lifecycleEpoch) {
      safeDisposeCoordinator(coordinator, coordinatorRef);
      return;
    }
    activeCoordinator = coordinator;
    const onSwMessage = (event: MessageEvent) => {
      if (!isAttached(epoch, coordinator)) return;
      const click = parseSwReplyNoticeClick(event);
      if (click) dispatchSwClick(coordinator, click);
    };
    activeListener = onSwMessage;
    try {
      serviceWorker?.addEventListener?.('message', onSwMessage);
    } catch {
      // REASON: restricted ServiceWorker container must not abort reply-notice rehydration
      activeListener = null;
    }
    void safeCallAsync(() => coordinator.rehydrate(), undefined);
  };

  return {
    start: () => {
      if (disposed || activeCoordinator !== null) return;
      attach();
    },
    rebind: () => {
      if (disposed) return;
      attach();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      detach();
    },
  };
}

export function createReplyNoticeCoordinator(deps: ReplyNoticeCoordinatorDeps = {}): ReplyNoticeCoordinator {
  const fallbackStorage = safeGet(globalThis, 'localStorage');
  const storage: StorageLike = deps.storage !== undefined ? deps.storage : (isStorageLike(fallbackStorage) ? fallbackStorage : null);
  const readCapability = () => classifyWebPushCapability(deps.environment);
  const initialOn = storedReplyNotice(storage);

  let capability = readCapability();
  let on = initialOn;
  let state: ReplyNoticeState = initialOn ? 'waiting' : 'off';
  let endpoint: string | null = null;
  let lastKey: string | null = null;
  let pendingResumeTurnId: string | null = null;
  let resumeRequestsCount = 0;
  let generation = 0;
  let disposed = false;
  const pushedTurnIds = new Set<string>();

  const snapshot = (): ReplyNoticeSnapshot => ({
    on,
    state,
    endpoint,
    lastKey,
    capability,
    pendingResumeTurnId,
    resumeRequestsCount,
  });

  const emit = (): ReplyNoticeSnapshot => {
    const current = snapshot();
    if (!disposed) {
      try {
        deps.onStateChange?.(current);
      } catch {
        // REASON: Subscriber callback errors must not abort reply-notice state settlement.
      }
    }
    return current;
  };

  const isStale = (activeGen: number, requireOn = false): boolean =>
    disposed || activeGen !== generation || (requireOn && !on);

  const applyCapabilityGate = (bumpGeneration = false): ReplyNoticeSnapshot | null => {
    capability = readCapability();
    if (capability.replyNoticeState === null) return null;
    if (bumpGeneration) generation += 1;
    endpoint = null;
    state = capability.replyNoticeState;
    return emit();
  };

  const tryRegisterWebPush = (nextEndpoint: string | null, fallbackWhenAbsent: boolean): boolean => {
    if (!deps.registerWebPush) return fallbackWhenAbsent;
    try {
      return Boolean(deps.registerWebPush(nextEndpoint));
    } catch {
      // REASON: Transport registration failures degrade to waiting/failed without throwing.
      return false;
    }
  };

  const settleRehydratedEndpoint = (existing: ExistingPushSubscription | null): ReplyNoticeSnapshot => {
    const existingEndpoint = trimmedEndpointProp(existing);
    if (existingEndpoint) {
      endpoint = existingEndpoint;
      const registered = tryRegisterWebPush(existingEndpoint, false);
      state = registered ? 'on' : state === 'gateway_off' ? 'gateway_off' : 'waiting';
    } else {
      endpoint = null;
      if (state !== 'gateway_off') state = 'waiting';
    }
    return emit();
  };

  const settleSubscribedEndpoint = (answer: unknown): ReplyNoticeSnapshot => {
    const nextEndpoint = safeHas(answer, 'endpoint') ? trimmedEndpointProp(answer) : null;
    if (nextEndpoint) {
      endpoint = nextEndpoint;
      state = tryRegisterWebPush(nextEndpoint, true) ? 'on' : 'failed';
    } else {
      endpoint = null;
      state = 'failed';
    }
    return emit();
  };

  const isAlreadySettled = (wantOn: boolean): boolean =>
    wantOn === on && ((on && state === 'on') || (!on && state === 'off'));

  const resolveNextPermission = (): Promise<NotificationPermission> =>
    capability.permission === 'granted'
      ? Promise.resolve('granted')
      : safeCallAsync(() => (deps.requestPermission ?? defaultRequestPermission)(), 'denied');

  const disableNotice = async (activeGen: number): Promise<ReplyNoticeSnapshot> => {
    on = false;
    endpoint = null;
    pendingResumeTurnId = null;
    state = 'off';
    persistReplyNotice(storage, false);
    tryRegisterWebPush(null, false);
    const offSnapshot = emit();
    await safeCallAsync(() => (deps.dropSubscription ?? dropReplyNotice)(), false);
    return isStale(activeGen) ? snapshot() : offSnapshot;
  };

  const subscribeWithKey = async (key: string): Promise<ReplyNoticeSnapshot> => {
    if (disposed) return snapshot();
    const validKey = nonEmptyTrimmedString(key);
    if (validKey === null) {
      if (!on) return snapshot();
      generation += 1;
      endpoint = null;
      state = 'failed';
      return emit();
    }
    lastKey = key;
    if (!on) return snapshot();

    const activeGen = ++generation;
    const blocked = applyCapabilityGate();
    if (blocked) return blocked;

    endpoint = null;
    state = 'subscribing';
    emit();

    const answer = await safeCallAsync<{ endpoint: string } | { refused: string }>(
      () => (deps.subscribeWithKey ?? subscribeReplyNotice)(key),
      { refused: 'failed' },
    );
    if (isStale(activeGen, true)) return snapshot();
    const rechecked = applyCapabilityGate();
    if (rechecked) return rechecked;
    return settleSubscribedEndpoint(answer);
  };

  const enableNotice = async (activeGen: number): Promise<ReplyNoticeSnapshot> => {
    const blocked = applyCapabilityGate();
    if (blocked) return blocked;
    const permission = await resolveNextPermission();
    if (isStale(activeGen)) return snapshot();
    capability = readCapability();
    if (permission !== 'granted') {
      state = 'blocked';
      return emit();
    }
    persistReplyNotice(storage, true);
    on = true;
    state = 'waiting';
    return lastKey ? subscribeWithKey(lastKey) : emit();
  };

  return {
    getSnapshot: snapshot,

    toSessionReplyNotice(): ReplyNoticeSessionView {
      return { on, state };
    },

    async rehydrate(): Promise<ReplyNoticeSnapshot> {
      if (disposed) return snapshot();
      const activeGen = ++generation;
      on = storedReplyNotice(storage);
      if (!on) {
        capability = readCapability();
        endpoint = null;
        state = 'off';
        return emit();
      }
      const blocked = applyCapabilityGate();
      if (blocked) return blocked;
      const existing = await safeCallAsync(() => (deps.readExistingSubscription ?? defaultReadExistingSubscription)(), null);
      if (isStale(activeGen, true)) return snapshot();
      const rechecked = applyCapabilityGate();
      if (rechecked) return rechecked;
      return settleRehydratedEndpoint(existing);
    },

    async setEnabled(nextOn: boolean): Promise<ReplyNoticeSnapshot> {
      if (disposed) return snapshot();
      const wantOn = nextOn === true;
      if (isAlreadySettled(wantOn)) return snapshot();
      const activeGen = ++generation;
      return wantOn ? enableNotice(activeGen) : disableNotice(activeGen);
    },

    onGatewayConnected(): ReplyNoticeSnapshot {
      if (disposed || !on) return snapshot();
      const blocked = applyCapabilityGate(true);
      if (blocked) return blocked;
      if (state === 'subscribing') return snapshot();
      if (state === 'gateway_off' || state === 'failed') state = 'waiting';
      if (endpoint && tryRegisterWebPush(endpoint, false)) state = 'on';
      return emit();
    },

    onWebPushKey: subscribeWithKey,

    onSessionStarted(): ReplyNoticeSnapshot {
      if (disposed) return snapshot();
      if (on && state === 'waiting') {
        state = 'gateway_off';
        return emit();
      }
      return snapshot();
    },

    async onPlaybackResumeStarted(turnId: string): Promise<ReplyNoticeSnapshot> {
      if (disposed) return snapshot();
      const activeGen = generation;
      if (on && typeof turnId === 'string' && turnId.length > 0) {
        pendingResumeTurnId = turnId;
      }
      await safeCallAsync(() => (deps.clearNotices ?? clearReplyNotices)(), 0);
      return isStale(activeGen) ? snapshot() : emit();
    },

    async handleNotificationClick(options?: { turnId?: string | null; tag?: string | null }): Promise<ReplyNoticeSnapshot> {
      if (disposed) return snapshot();
      const parsed = parseNotificationClickOptions(options);
      if (!parsed.ok) return snapshot();
      pendingResumeTurnId = parsed.turnId ?? pendingResumeTurnId ?? null;
      resumeRequestsCount += 1;
      await safeCallAsync(() => (deps.clearNotices ?? clearReplyNotices)(), 0);
      if (disposed) return snapshot();
      try {
        deps.onResumeReplies?.({ turnId: pendingResumeTurnId, source: 'notification_click' });
      } catch {
        // REASON: Resume listener errors must not abort notification-click state settlement.
      }
      return emit();
    },

    canAlertForRoomLine(input): RoomLineAlertDecision {
      const props = readOptionProps(input, ROOM_LINE_ALERT_KEYS);
      if (!props) return { eligible: false, reason: 'invalid_input', noticeText: null };
      return evaluateRoomLineAlertFields({
        ...props,
        replyNoticeOn: on,
        state,
        endpoint,
        pushedTurnIds,
      });
    },

    recordRoomLineAlert(turnId: string): void {
      if (typeof turnId !== 'string' || !turnId || pushedTurnIds.has(turnId)) return;
      if (pushedTurnIds.size >= 512) {
        const oldest = pushedTurnIds.values().next().value;
        if (oldest !== undefined) pushedTurnIds.delete(oldest);
      }
      pushedTurnIds.add(turnId);
    },

    dispose(): void {
      disposed = true;
      generation += 1;
    },
  };
}
