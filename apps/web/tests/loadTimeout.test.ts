import { describe, expect, test } from 'bun:test';

import { LOAD_TIMEOUT_CAP, loadTrackedTimeout, readLoad } from './loadTimeout';


describe('a load-tracked test timeout', () => {
  test('an idle or lightly loaded host keeps the base', () => {
    expect(loadTrackedTimeout(10_000, { load1: 0.5, cores: 8 })).toBe(10_000);
    expect(loadTrackedTimeout(10_000, { load1: 8, cores: 8 })).toBe(10_000);
  });

  test('the base scales with the 1-minute load per core', () => {
    expect(loadTrackedTimeout(10_000, { load1: 16, cores: 8 })).toBe(20_000);
    expect(loadTrackedTimeout(5_000, { load1: 30, cores: 8 })).toBe(18_750);
  });

  test('capped: load 159 on 8 cores waits at most the cap times the base', () => {
    expect(loadTrackedTimeout(10_000, { load1: 159, cores: 8 })).toBe(10_000 * LOAD_TIMEOUT_CAP);
    expect(loadTrackedTimeout(10_000, { load1: 159, cores: 8 }, 4)).toBe(40_000);
  });

  test('an unreadable load or core count falls back to the base', () => {
    expect(loadTrackedTimeout(10_000, { load1: Number.NaN, cores: 8 })).toBe(10_000);
    expect(loadTrackedTimeout(10_000, { load1: 40, cores: 0 })).toBe(10_000);
  });

  test('the reading comes from this host', () => {
    const reading = readLoad();
    expect(reading.cores).toBeGreaterThan(0);
    expect(reading.load1).toBeGreaterThanOrEqual(0);
  });
});
