import { describe, expect, test } from 'bun:test';

import { createBusyHold } from '../src/index';

describe('createBusyHold', () => {
  test('stays inactive until a session is held', () => {
    const busy = createBusyHold();
    expect(busy.active()).toBe(false);
    expect(busy.size()).toBe(0);
  });

  test('releasing one session does not extinguish another', () => {
    const busy = createBusyHold();
    busy.hold('session-a');
    busy.hold('session-b');
    expect(busy.active()).toBe(true);
    expect(busy.size()).toBe(2);

    busy.release('session-a');
    expect(busy.active()).toBe(true);
    expect(busy.size()).toBe(1);
    expect(busy.ids()).toEqual(['session-b']);

    busy.release('session-b');
    expect(busy.active()).toBe(false);
    expect(busy.size()).toBe(0);
  });

  test('duplicate hold is idempotent; unknown release is a no-op', () => {
    const busy = createBusyHold();
    busy.hold('session-a');
    busy.hold('session-a');
    expect(busy.size()).toBe(1);
    busy.release('missing');
    expect(busy.active()).toBe(true);
    busy.release('session-a');
    expect(busy.active()).toBe(false);
  });
});
