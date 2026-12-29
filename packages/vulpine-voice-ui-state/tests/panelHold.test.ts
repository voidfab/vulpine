import { describe, expect, test } from 'bun:test';
import { holdPanel, NO_PANEL_HOLD, PANEL_HOLD_GRACE_MS, panelTimerDelay, releasePanel, type PanelHold } from '../src';

describe('a panel held while a hand is on it', () => {
  test('never held: the timer is the time left, never negative; nothing to expire is no timer', () => {
    expect(panelTimerDelay(5_000, 1_000, NO_PANEL_HOLD)).toBe(4_000);
    expect(panelTimerDelay(5_000, 9_000, NO_PANEL_HOLD)).toBe(0);
    expect(panelTimerDelay(null, 1_000, NO_PANEL_HOLD)).toBeNull();
  });

  test('held: no timer, even past its time', () => {
    const held = holdPanel(NO_PANEL_HOLD);
    expect(held.held).toBe(true);
    expect(panelTimerDelay(5_000, 1_000, held)).toBeNull();
    expect(panelTimerDelay(5_000, 60_000, held)).toBeNull();
  });

  test('let go after its time: it stays the grace from the release, then leaves', () => {
    const released = releasePanel(holdPanel(NO_PANEL_HOLD), 10_000);
    expect(released).toEqual({ held: false, releasedAtMs: 10_000 });
    expect(panelTimerDelay(5_000, 10_000, released)).toBe(PANEL_HOLD_GRACE_MS);
    expect(panelTimerDelay(5_000, 10_000 + PANEL_HOLD_GRACE_MS + 1, released)).toBe(0);
  });

  test('let go well before its time: its own time wins', () => {
    const released = releasePanel(holdPanel(NO_PANEL_HOLD), 1_000);
    expect(panelTimerDelay(60_000, 1_000, released)).toBe(59_000);
  });

  test('a second arrival keeps the hold; a leave while not held changes nothing', () => {
    const held = holdPanel(NO_PANEL_HOLD);
    expect(holdPanel(held)).toBe(held);
    expect(releasePanel(NO_PANEL_HOLD, 5)).toBe(NO_PANEL_HOLD);
    const again = holdPanel(releasePanel(held, 7));
    expect(again).toEqual({ held: true, releasedAtMs: 7 });
  });

  test('ignores prototype-inherited hold state, normalizes non-finite releasedAtMs, and rejects non-number expiry', () => {
    const inheritedHeld: PanelHold = Object.create({ held: true, releasedAtMs: 10_000 });
    expect(panelTimerDelay(5_000, 1_000, inheritedHeld)).toBe(4_000);
    expect(holdPanel(inheritedHeld)).toEqual({ held: true, releasedAtMs: null });
    expect(releasePanel(inheritedHeld, 2_000)).toEqual({ held: false, releasedAtMs: null });

    const inheritedGrace: PanelHold = Object.create({ held: false, releasedAtMs: 10_000 });
    expect(panelTimerDelay(5_000, 10_000, inheritedGrace)).toBe(0);

    expect(holdPanel({ held: false, releasedAtMs: Number.NaN })).toEqual({ held: true, releasedAtMs: null });
    expect(holdPanel({ held: true, releasedAtMs: Number.POSITIVE_INFINITY })).toEqual({ held: true, releasedAtMs: null });
    const negZero = releasePanel(holdPanel(NO_PANEL_HOLD), -0);
    expect(Object.is(negZero.releasedAtMs, -0)).toBe(false);
    expect(negZero.releasedAtMs).toBe(0);

    expect(Reflect.apply(panelTimerDelay, undefined, [undefined, 1_000, NO_PANEL_HOLD])).toBeNull();
  });
});
