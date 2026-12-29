import { useEffect, useRef } from 'react';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;

/** Hold the Screen Wake Lock only while a voice session is live,
 * so a phone does not dim, lock and suspend the page (and its capture)
 * mid-conversation. The browser drops the lock whenever the page is hidden;
 * it is asked for again on `visibilitychange → visible`. Every change is
 * traced as `wake_lock {state: held | released | unsupported | refused}`. */

export type WakeLockSentinelLike = {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener?(type: 'release', listener: () => void): void;
};
export type WakeLockLike = { request(type: 'screen'): Promise<WakeLockSentinelLike> };
export type VisibilityDocumentLike = {
  visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
};
export type WakeLockTrace = (event: 'wake_lock', data: JsonRecord) => void;

function safeMethod(target: unknown, key: string): Function | undefined {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return undefined;
  try {
    const fn = Reflect.get(target, key);
    return typeof fn === 'function' ? fn : undefined;
  } catch {
    /* REASON: Hostile property getters on host/sentinel objects fail closed without throwing. */
    return undefined;
  }
}

function safeIsReleased(sentinel: unknown): { ok: true; released: boolean } | { ok: false } {
  if (!sentinel || (typeof sentinel !== 'object' && typeof sentinel !== 'function')) return { ok: false };
  try {
    return { ok: true, released: Reflect.get(sentinel, 'released') === true };
  } catch {
    /* REASON: Hostile sentinel.released getter fails closed so unusable sentinels are released immediately. */
    return { ok: false };
  }
}

function safeReleaseSentinel(sentinel: unknown): void {
  const release = safeMethod(sentinel, 'release');
  if (!release) return;
  try {
    const result = Reflect.apply(release, sentinel, []);
    const catchFn = safeMethod(result, 'catch');
    if (catchFn) {
      Reflect.apply(catchFn, result, [() => {
        /* REASON: Releasing a superseded or revoked wake lock sentinel is best-effort. */
      }]);
    }
  } catch {
    /* REASON: Synchronous release() errors on a revoked or hostile sentinel must not abort cleanup. */
  }
}

function safeListenerOp(
  target: unknown,
  method: 'addEventListener' | 'removeEventListener',
  type: string,
  listener: () => void,
): void {
  const fn = safeMethod(target, method);
  if (!fn) return;
  try {
    Reflect.apply(fn, target, [type, listener]);
  } catch {
    /* REASON: Listener attach/detach errors on restricted documents or revoked sentinels must not crash lifecycle cleanup. */
  }
}

function attachReleaseListener(sentinel: WakeLockSentinelLike, listener: () => void): boolean {
  try {
    const addListener = Reflect.get(sentinel, 'addEventListener');
    if (typeof addListener !== 'function') return false;
    Reflect.apply(addListener, sentinel, ['release', listener]);
    return true;
  } catch {
    /* REASON: If attaching the release listener fails, caller clears and releases the sentinel to avoid leaking it. */
    return false;
  }
}

function invokeWakeLockRequest(
  wakeLock: WakeLockLike,
): { ok: true; request: unknown; thenFn: Function } | { ok: false; error: string } {
  let request: unknown;
  try {
    const requestFn = Reflect.get(wakeLock, 'request');
    if (typeof requestFn !== 'function') {
      throw new TypeError('WakeLock.request is not callable');
    }
    request = Reflect.apply(requestFn, wakeLock, ['screen']);
  } catch (error) {
    return { ok: false, error: errorName(error) };
  }
  const thenFn = safeMethod(request, 'then');
  if (!thenFn) return { ok: false, error: 'TypeError' };
  return { ok: true, request, thenFn };
}

export class SessionWakeLock {
  private active = false;
  private disposed = false;
  private sentinel: WakeLockSentinelLike | null = null;
  private releaseListener: (() => void) | null = null;
  private pending = false;
  private reacquireOnVisible = false;
  private unsupportedTraced = false;
  private readonly onVisibility = () => {
    if (this.disposed) return;
    if (!this.isDocumentVisible()) {
      this.reacquireOnVisible = false;
      return;
    }
    if (this.pending && this.active) {
      this.reacquireOnVisible = true;
      return;
    }
    this.acquire('visible');
  };

  constructor(
    private readonly wakeLock: WakeLockLike | undefined,
    private readonly doc: VisibilityDocumentLike | undefined,
    private readonly trace: WakeLockTrace,
  ) {
    safeListenerOp(doc, 'addEventListener', 'visibilitychange', this.onVisibility);
  }

  private isDocumentVisible(): boolean {
    if (!this.doc) return true;
    try {
      return Reflect.get(this.doc, 'visibilityState') === 'visible';
    } catch {
      /* REASON: Unreadable visibilityState fails closed to hidden so wake lock is never held blindly. */
      return false;
    }
  }

  setActive(active: boolean) {
    if (this.disposed || active === this.active) return;
    this.active = active;
    if (active) this.acquire('live');
    else {
      this.reacquireOnVisible = false;
      this.release('idle');
    }
  }

  get held() {
    return this.sentinel !== null;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.reacquireOnVisible = false;
    safeListenerOp(this.doc, 'removeEventListener', 'visibilitychange', this.onVisibility);
    this.release('unbind');
  }

  private emitTrace(data: JsonRecord) {
    try {
      this.trace('wake_lock', data);
    } catch {
      /* REASON: Trace callback errors must not corrupt wake lock state or leak sentinels. */
    }
  }

  private canAcquire(): boolean {
    return this.active && !this.disposed && !this.sentinel && !this.pending;
  }

  private isLiveAndVisible(visible: boolean): boolean {
    return visible && this.active && !this.disposed;
  }

  private shouldRetryVisible(retryVisible: boolean): boolean {
    return retryVisible && this.isLiveAndVisible(this.isDocumentVisible());
  }

  private consumePending(): boolean {
    this.pending = false;
    const retryVisible = this.reacquireOnVisible;
    this.reacquireOnVisible = false;
    return retryVisible;
  }

  private recordRefusal(reason: 'live' | 'visible', error: string): void {
    if (this.disposed || !this.active) return;
    this.emitTrace({ state: 'refused', reason, error });
  }

  private traceUnsupportedOnce(): void {
    if (this.unsupportedTraced) return;
    this.unsupportedTraced = true;
    this.emitTrace({ state: 'unsupported' });
  }

  private handleSystemRelease(sentinel: WakeLockSentinelLike): void {
    // The browser let go (the page was hidden, or the OS revoked it).
    if (this.disposed || this.sentinel !== sentinel) return;
    this.sentinel = null;
    this.releaseListener = null;
    this.emitTrace({ state: 'released', reason: 'system' });
  }

  private bindSentinel(reason: 'live' | 'visible', sentinel: WakeLockSentinelLike, retryVisible: boolean): void {
    const onSystemRelease = () => this.handleSystemRelease(sentinel);
    this.sentinel = sentinel;
    this.releaseListener = onSystemRelease;
    if (!attachReleaseListener(sentinel, onSystemRelease)) {
      if (this.sentinel === sentinel) {
        this.sentinel = null;
        this.releaseListener = null;
      }
      safeReleaseSentinel(sentinel);
      if (this.shouldRetryVisible(retryVisible)) this.acquire('visible');
      return;
    }
    if (this.sentinel === sentinel && !this.disposed) {
      this.emitTrace({ state: 'held', reason });
    }
  }

  private handleUnusableFulfillment(sentinel: WakeLockSentinelLike, alreadyReleased: boolean, retryOnVisible: boolean): void {
    if (!alreadyReleased) safeReleaseSentinel(sentinel);
    if (retryOnVisible) this.acquire('visible');
  }

  private handleFulfilled(reason: 'live' | 'visible', sentinel: WakeLockSentinelLike): void {
    const retryVisible = this.consumePending();
    const visible = this.isDocumentVisible();
    const probe = safeIsReleased(sentinel);
    const alreadyReleased = probe.ok && probe.released;
    if (!probe.ok || alreadyReleased) {
      this.handleUnusableFulfillment(sentinel, alreadyReleased, retryVisible && this.isLiveAndVisible(visible));
      return;
    }
    if (!this.isLiveAndVisible(visible)) {
      safeReleaseSentinel(sentinel);
      return;
    }
    this.bindSentinel(reason, sentinel, retryVisible);
  }

  private handleRejected(reason: 'live' | 'visible', error: unknown): void {
    const retryVisible = this.consumePending();
    if (this.disposed || !this.active) return;
    this.emitTrace({ state: 'refused', reason, error: errorName(error) });
    if (this.shouldRetryVisible(retryVisible)) this.acquire('visible');
  }

  private acquire(reason: 'live' | 'visible') {
    if (!this.canAcquire()) return;
    if (!this.wakeLock) {
      this.traceUnsupportedOnce();
      return;
    }
    // A hidden page cannot take the lock; the visible edge asks again.
    if (!this.isDocumentVisible()) return;
    this.reacquireOnVisible = false;
    this.pending = true;
    const outcome = invokeWakeLockRequest(this.wakeLock);
    if (!outcome.ok) {
      this.pending = false;
      this.recordRefusal(reason, outcome.error);
      return;
    }
    try {
      Reflect.apply(outcome.thenFn, outcome.request, [
        (sentinel: WakeLockSentinelLike) => this.handleFulfilled(reason, sentinel),
        (error: unknown) => this.handleRejected(reason, error),
      ]);
    } catch (error) {
      this.pending = false;
      this.recordRefusal(reason, errorName(error));
    }
  }

  private release(reason: 'idle' | 'unbind') {
    const sentinel = this.sentinel;
    if (!sentinel) return;
    const listener = this.releaseListener;
    this.sentinel = null;
    this.releaseListener = null;
    if (listener) safeListenerOp(sentinel, 'removeEventListener', 'release', listener);
    safeReleaseSentinel(sentinel);
    this.emitTrace({ state: 'released', reason });
  }
}

function errorName(error: unknown): string {
  try {
    if (error instanceof Error) {
      const name = Reflect.get(error, 'name');
      if (typeof name === 'string' && name.length > 0) return name;
    }
  } catch {
    /* REASON: Hostile error objects must not throw while formatting wake lock refusal traces. */
  }
  return 'unknown';
}

function browserWakeLock(): WakeLockLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  try {
    const wakeLock = Reflect.get(navigator, 'wakeLock');
    if (!wakeLock || (typeof wakeLock !== 'object' && typeof wakeLock !== 'function')) return undefined;
    // SAFETY: Screen Wake Lock API exposes optional navigator.wakeLock on supported browsers
    return wakeLock as WakeLockLike;
  } catch {
    /* REASON: Restricted browser contexts may throw on navigator.wakeLock access; degrade to unsupported. */
    return undefined;
  }
}

/** Hold the screen awake while `active` (a bound session with the mic or playback live). */
export function useSessionWakeLock(active: boolean, trace: WakeLockTrace) {
  const lock = useRef<SessionWakeLock | null>(null);
  const traceRef = useRef(trace);
  traceRef.current = trace;
  useEffect(() => {
    const controller = new SessionWakeLock(
      browserWakeLock(),
      typeof document === 'undefined' ? undefined : document,
      (event, data) => traceRef.current(event, data),
    );
    lock.current = controller;
    return () => {
      controller.dispose();
      lock.current = null;
    };
  }, []);
  useEffect(() => {
    lock.current?.setActive(active);
  }, [active]);
}
