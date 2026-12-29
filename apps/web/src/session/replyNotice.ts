// Session → Notify. A reply cut off because this
// page's link went (the tab slept, the laptop closed) is kept by the gateway for 30 s; with this on, the gateway
// sends the browser one push with no body, the service worker (public/sw.js) shows a line, and the page asks the
// reply back when it returns. Off by default: it needs the browser's leave to notify.
import { subscribeWebPush, unsubscribeWebPush, webPushMissing } from '@voidfab/vulpine-voice-client';

/** Where the choice is kept in this browser. */
export const REPLY_NOTICE_KEY = 'vigil.replyNotice.v1';
/** The notification's tag (public/sw.js shows it under this). */
export const REPLY_NOTICE_TAG = 'vigil-reply';
/** The worker's path: the site root, so its scope is the whole page. */
export const SERVICE_WORKER_PATH = '/sw.js';

export type ReplyNoticeState =
  | 'off' | 'waiting' | 'subscribing' | 'on'
  /** The gateway sent no key: its Web Push is off. */
  | 'gateway_off'
  | 'blocked' | 'unsupported' | 'insecure' | 'failed';

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'> | null;

/** The remembered choice: on only when it was turned on here. */
export function storedReplyNotice(storage: Storage): boolean {
  try {
    return storage?.getItem(REPLY_NOTICE_KEY) === '1';
  } catch {
    // REASON: denied site data in restricted/private contexts degrades cleanly to reply notice off.
    return false;
  }
}

/** Remember the choice. Null when kept; else why not (a private window: the choice lasts this page). */
export function persistReplyNotice(storage: Storage, on: boolean): string | null {
  try {
    storage?.setItem(REPLY_NOTICE_KEY, on ? '1' : '0');
    return null;
  } catch (error) {
    return error instanceof Error ? error.name : 'refused';
  }
}

/** What the page says under the switch: only what the user must know to act; null when there is nothing to say. */
export function replyNoticeLine(state: ReplyNoticeState): string | null {
  switch (state) {
    case 'gateway_off': return 'This gateway has Web Push off ([reach.wake] web_push).';
    case 'blocked': return 'Notifications are blocked for this page in the browser\'s settings.';
    case 'insecure': return 'Needs https, or this page opened on localhost.';
    case 'unsupported': return 'This browser has no Web Push.';
    case 'failed': return 'The browser could not subscribe.';
    default: return null;
  }
}

/** Inside the press that turns it on: null when the browser lets this page notify, else why not. */
export async function allowReplyNotice(scope: typeof globalThis = globalThis): Promise<ReplyNoticeState | null> {
  const missing = webPushMissing(scope);
  if (missing === 'insecure') return 'insecure';
  if (missing !== null) return 'unsupported';
  try {
    return (await scope.Notification.requestPermission()) === 'granted' ? null : 'blocked';
  } catch {
    // REASON: restricted Notification.requestPermission() contexts degrade cleanly to blocked.
    return 'blocked';
  }
}

/** Subscribe under the gateway's key: the endpoint to register, or why the browser refused. */
export async function subscribeReplyNotice(key: string): Promise<{ endpoint: string } | { refused: string }> {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return { refused: 'unsupported' };
  try {
    const registration = await navigator.serviceWorker.register(SERVICE_WORKER_PATH);
    await navigator.serviceWorker.ready;
    return { endpoint: await subscribeWebPush(registration, key) };
  } catch (error) {
    return { refused: error instanceof Error ? error.name : 'refused' };
  }
}

/** The page is back and has asked the reply back: the notice has done its work. Returns how many were closed. */
export async function clearReplyNotices(): Promise<number> {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return 0;
  try {
    const registration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_PATH);
    const shown = (await registration?.getNotifications({ tag: REPLY_NOTICE_TAG })) ?? [];
    for (const notice of shown) notice.close();
    return shown.length;
  } catch {
    // REASON: restricted serviceWorker access degrades cleanly to zero cleared notices.
    return 0;
  }
}

/** Turned off: drop this browser's subscription. True when there was one. */
export async function dropReplyNotice(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return false;
  try {
    const registration = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_PATH);
    return registration ? await unsubscribeWebPush(registration) : false;
  } catch {
    // REASON: restricted serviceWorker access degrades cleanly to no dropped subscription.
    return false;
  }
}
