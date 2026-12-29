import { describe, expect, test } from 'bun:test';

import {
  effectiveLinkClockMs,
  initialLinkClockAnchor,
  reconcileLinkClockAnchor,
  type LinkClockAnchor,
} from '../src/index';

describe('linkClock monotonic anchor', () => {
  test('initialLinkClockAnchor clamps non-finite monotonic clocks to 0', () => {
    expect(initialLinkClockAnchor(1234)).toEqual({
      attempt: 0,
      delayMs: 0,
      scheduledAtMs: null,
      baseMs: null,
      monoMs: 1234,
    });
    expect(initialLinkClockAnchor(Number.NaN).monoMs).toBe(0);
    expect(initialLinkClockAnchor(Number.POSITIVE_INFINITY).monoMs).toBe(0);
  });

  test('effectiveLinkClockMs stays monotonic across wall rollback and jumps immediately on sleep', () => {
    const scheduledAt = 1_700_000_000_000;
    const monoAnchor = 10_000;
    expect(effectiveLinkClockMs(scheduledAt, monoAnchor, scheduledAt - 3_600_000, monoAnchor + 2_000)).toBe(scheduledAt + 2_000);
    expect(effectiveLinkClockMs(scheduledAt, monoAnchor, scheduledAt + 120_000, monoAnchor + 1_000)).toBe(scheduledAt + 120_000);
    expect(effectiveLinkClockMs(scheduledAt, monoAnchor, scheduledAt - 5_000, monoAnchor - 500)).toBe(scheduledAt);
    expect(effectiveLinkClockMs(scheduledAt, null, scheduledAt - 5_000, monoAnchor)).toBe(scheduledAt);
    expect(effectiveLinkClockMs(scheduledAt, monoAnchor, Number.NaN, monoAnchor + 1_000)).toBe(scheduledAt + 1_000);
    expect(effectiveLinkClockMs(null, monoAnchor, scheduledAt, monoAnchor)).toBe(scheduledAt);
    expect(effectiveLinkClockMs(null, monoAnchor, Number.NaN, monoAnchor)).toBe(0);
    expect(effectiveLinkClockMs(Number.MAX_VALUE, 0, scheduledAt, Number.MAX_VALUE)).toBe(Number.MAX_VALUE);
  });

  test('reconcileLinkClockAnchor ratchets on sleep, resists rollback, preserves reference stability, and re-anchors on new attempts', () => {
    const t0 = 1_700_000_000_000;
    let anchor: LinkClockAnchor = initialLinkClockAnchor(10_000);
    const attempt1 = { attempt: 1, delayMs: 8_000, scheduledAtMs: t0 };

    anchor = reconcileLinkClockAnchor(anchor, attempt1, t0, 10_000);
    expect(anchor).toEqual({ attempt: 1, delayMs: 8_000, scheduledAtMs: t0, baseMs: t0, monoMs: 10_000 });

    expect(reconcileLinkClockAnchor(anchor, attempt1, t0, 10_000)).toBe(anchor);
    const stepped = reconcileLinkClockAnchor(anchor, attempt1, t0, 11_000);
    expect(stepped).toEqual({ attempt: 1, delayMs: 8_000, scheduledAtMs: t0, baseMs: t0 + 1_000, monoMs: 11_000 });
    expect(reconcileLinkClockAnchor(stepped, attempt1, t0, 500)).toBe(stepped);
    expect(effectiveLinkClockMs(stepped.baseMs, stepped.monoMs, t0, 500)).toBe(t0 + 1_000);

    const ratcheted = reconcileLinkClockAnchor(anchor, attempt1, t0 + 120_000, 11_000);
    expect(ratcheted).toEqual({ attempt: 1, delayMs: 8_000, scheduledAtMs: t0, baseMs: t0 + 120_000, monoMs: 11_000 });

    expect(reconcileLinkClockAnchor(ratcheted, attempt1, t0 - 3_600_000, 11_000)).toBe(ratcheted);
    expect(effectiveLinkClockMs(ratcheted.baseMs, ratcheted.monoMs, t0 - 3_600_000, 11_000)).toBe(t0 + 120_000);
    expect(effectiveLinkClockMs(ratcheted.baseMs, ratcheted.monoMs, t0 - 3_600_000, 13_000)).toBe(t0 + 122_000);

    const attempt2 = { attempt: 2, delayMs: 8_000, scheduledAtMs: t0 };
    const reanchored = reconcileLinkClockAnchor(ratcheted, attempt2, t0, 50_000);
    expect(reanchored).toEqual({ attempt: 2, delayMs: 8_000, scheduledAtMs: t0, baseMs: t0, monoMs: 50_000 });

    const linked = { attempt: 0, delayMs: 0, scheduledAtMs: null };
    const cleared = reconcileLinkClockAnchor(reanchored, linked, t0 + 5_000, 55_000);
    expect(cleared).toEqual({ attempt: 0, delayMs: 0, scheduledAtMs: null, baseMs: null, monoMs: 55_000 });
    expect(reconcileLinkClockAnchor(cleared, linked, t0 + 6_000, 55_000)).toBe(cleared);
    expect(reconcileLinkClockAnchor(cleared, linked, t0 + 6_000, Number.NaN).monoMs).toBe(0);
  });
});
