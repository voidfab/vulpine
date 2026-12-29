const MAX_RELATIVE_TIMEOUT_MS = 2_147_483_647;

export type RelativeTimeoutClock = Readonly<{
  schedule: (fn: () => void, ms: number) => () => void;
}>;

export type RelativeTimeoutController = Readonly<{
  active: () => boolean;
  arm: (delayMs: number, onFire: () => void) => void;
  clear: () => void;
  dispose: () => void;
}>;

export function scheduleDefaultTimeout(fn: () => void, ms: number): () => void {
  if (typeof fn !== 'function' || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return () => {};
  const setTimer: unknown = Reflect.get(globalThis, 'setTimeout');
  const clearTimer: unknown = Reflect.get(globalThis, 'clearTimeout');
  if (typeof setTimer !== 'function') return () => {};
  const safeMs = Math.min(MAX_RELATIVE_TIMEOUT_MS, ms === 0 ? 0 : ms);
  let active = true;
  const id: unknown = Reflect.apply(setTimer, globalThis, [
    () => {
      if (!active) return;
      active = false;
      fn();
    },
    safeMs,
  ]);
  return () => {
    if (!active) return;
    active = false;
    if (typeof clearTimer === 'function') Reflect.apply(clearTimer, globalThis, [id]);
  };
}

const DEFAULT_RELATIVE_TIMEOUT_CLOCK: RelativeTimeoutClock = {
  schedule: scheduleDefaultTimeout,
};

export function createRelativeTimeoutController(
  clock: RelativeTimeoutClock = DEFAULT_RELATIVE_TIMEOUT_CLOCK,
): RelativeTimeoutController {
  let cancelTimer: (() => void) | null = null;
  let seq = 0;
  let disposed = false;

  const clearTimer = () => {
    const cancel = cancelTimer;
    cancelTimer = null;
    cancel?.();
  };

  const clear = () => {
    seq = seq >= Number.MAX_SAFE_INTEGER ? 1 : seq + 1;
    clearTimer();
  };

  return {
    active: () => !disposed && cancelTimer !== null,
    arm: (delayMs, onFire) => {
      clear();
      if (
        disposed ||
        typeof onFire !== 'function' ||
        typeof delayMs !== 'number' ||
        !Number.isFinite(delayMs) ||
        delayMs < 0 ||
        !clock ||
        typeof clock.schedule !== 'function'
      ) {
        return;
      }
      const ceiled = Math.ceil(delayMs === 0 ? 0 : delayMs);
      const safeDelayMs = Math.min(MAX_RELATIVE_TIMEOUT_MS, ceiled === 0 ? 0 : ceiled);
      const armSeq = seq;
      let fired = false;
      const cancel = clock.schedule(() => {
        fired = true;
        if (disposed || seq !== armSeq) return;
        cancelTimer = null;
        onFire();
      }, safeDelayMs);
      if (!fired && !disposed && seq === armSeq && typeof cancel === 'function') {
        cancelTimer = cancel;
      }
    },
    clear,
    dispose: () => {
      disposed = true;
      clear();
    },
  };
}
