import { describe, expect, test } from 'bun:test';

import {
  createRelativeTimeoutController,
  type RelativeTimeoutClock,
} from '../src/index';

type TimerEntry = { id: number; at: number; delayMs: number; fn: () => void; cancelled: boolean };

function createFakeTimeoutClock(startMs = 1_000) {
  let nowMs = startMs;
  let nextId = 1;
  const entries: TimerEntry[] = [];
  const clock: RelativeTimeoutClock = {
    schedule: (fn, ms) => {
      const entry: TimerEntry = { id: nextId++, at: nowMs + ms, delayMs: ms, fn, cancelled: false };
      entries.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
  };
  const pending = () => entries.filter((entry) => !entry.cancelled);
  const advance = (ms: number) => {
    const target = nowMs + ms;
    while (true) {
      const next = entries
        .filter((entry) => !entry.cancelled && entry.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      next.cancelled = true;
      nowMs = next.at;
      next.fn();
    }
    nowMs = target;
  };
  return { clock, entries, pending, advance };
}

describe('createRelativeTimeoutController', () => {
  test('arms, supersedes, ignores stale callbacks, handles re-entrant/sync fire, bounds delays, and disposes cleanly', () => {
    const fake = createFakeTimeoutClock();
    const ctrl = createRelativeTimeoutController(fake.clock);
    const fired: string[] = [];

    expect(ctrl.active()).toBe(false);
    ctrl.arm(250.2, () => fired.push('first'));
    expect(ctrl.active()).toBe(true);
    expect(fake.pending()).toHaveLength(1);
    expect(fake.entries[0]?.delayMs).toBe(251);

    const staleFn = fake.entries[0]!.fn;
    ctrl.arm(400, () => fired.push('second'));
    expect(fake.pending()).toHaveLength(1);
    staleFn();
    expect(fired).toEqual([]);
    expect(ctrl.active()).toBe(true);

    ctrl.arm(100, () => {
      fired.push('outer');
      ctrl.arm(50, () => fired.push('inner'));
    });
    fake.advance(100);
    expect(fired).toEqual(['outer']);
    expect(ctrl.active()).toBe(true);
    fake.advance(50);
    expect(fired).toEqual(['outer', 'inner']);
    expect(ctrl.active()).toBe(false);

    ctrl.arm(100, () => fired.push('to-clear'));
    ctrl.arm(Number.NaN, () => fired.push('nan'));
    expect(ctrl.active()).toBe(false);
    expect(fake.pending()).toHaveLength(0);
    ctrl.arm(-5, () => fired.push('neg'));
    ctrl.arm(Number.POSITIVE_INFINITY, () => fired.push('inf'));
    expect(fake.pending()).toHaveLength(0);
    ctrl.arm(1e15, () => fired.push('huge'));
    expect(fake.pending()[0]?.delayMs).toBe(2_147_483_647);

    const beforeDisposeFn = fake.pending()[0]!.fn;
    ctrl.dispose();
    expect(ctrl.active()).toBe(false);
    expect(fake.pending()).toHaveLength(0);
    beforeDisposeFn();
    ctrl.arm(10, () => fired.push('after-dispose'));
    expect(ctrl.active()).toBe(false);
    expect(fake.pending()).toHaveLength(0);
    expect(fired).toEqual(['outer', 'inner']);

    let syncFired = 0;
    const syncCtrl = createRelativeTimeoutController({
      schedule: (fn) => {
        fn();
        return () => {};
      },
    });
    syncCtrl.arm(10, () => {
      syncFired += 1;
    });
    expect(syncFired).toBe(1);
    expect(syncCtrl.active()).toBe(false);
    syncCtrl.dispose();
  });
});
