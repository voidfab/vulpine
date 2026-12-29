/**
 * The Live2D portrait's frame loop, which runs only while something moves. `step` draws one
 * frame and says whether another is wanted (the idle motion playing, a fade running, the mouth still travelling);
 * when it says no, no animation frame stays requested until `wake()` (a new pick, a new level, a resize). Pure but
 * for the clock it is handed, so a test counts the frames a fake clock was asked for.
 */

/** The animation-frame clock (window.requestAnimationFrame in the page, a fake in a test). */
export type FrameClock = {
  request(callback: (nowMs: number) => void): number;
  cancel(handle: number): void;
};

export type RestLoop = {
  /** Ask for a frame (no-op while one is pending). */
  wake(): void;
  /** Cancel the pending frame and refuse later wakes (the portrait unmounted). */
  stop(): void;
  /** Whether a frame is pending now. */
  running(): boolean;
  /** Frames drawn so far (the Diagnostics line and the tests read it). */
  frames(): number;
};

export function createRestLoop(clock: FrameClock, step: (dtMs: number, nowMs: number) => boolean): RestLoop {
  let handle: number | null = null;
  let last: number | null = null;
  let drawn = 0;
  let stopped = false;
  const frame = (nowMs: number) => {
    handle = null;
    if (stopped) return;
    if (!Number.isFinite(nowMs)) {
      last = null;
      return;
    }
    const dt = last === null ? 0 : Math.max(0, nowMs - last);
    last = nowMs;
    drawn += 1;
    if (step(dt, nowMs) && !stopped) {
      if (handle === null) handle = clock.request(frame);
    } else if (handle === null) {
      // at rest the clock restarts from the next wake, so the first step after a rest is not one long jump
      last = null;
    }
  };
  return {
    wake() {
      if (stopped || handle !== null) return;
      handle = clock.request(frame);
    },
    stop() {
      stopped = true;
      if (handle !== null) clock.cancel(handle);
      handle = null;
    },
    running: () => handle !== null,
    frames: () => drawn,
  };
}
