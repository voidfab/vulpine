// A shown panel held while a hand
// is on it. The Glyph's corner card and Vigil's render panel each leave on one timer at their frame's ttl; before this
// the timer ran on while the pointer was on the card (and the Glyph's card left at a click on it), so reaching into a
// panel could take it away. The rule is DOM-free so both frontends read it the same way.

import { isPlainObj, ownField } from './format';

/** How long after a hand leaves the panel one whose time ran out while it was held still stays. */
export const PANEL_HOLD_GRACE_MS = 8_000;

/** Whether the pointer (or the keys' focus) is on the panel, and when it last left (ms, the caller's clock). */
export interface PanelHold {
  readonly held: boolean;
  readonly releasedAtMs: number | null;
}

export const NO_PANEL_HOLD: PanelHold = { held: false, releasedAtMs: null };

function cleanFiniteMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value === 0 ? 0 : value;
}

function readHold(was: unknown): { held: boolean; releasedAtMs: number | null; clean: boolean } {
  if (!isPlainObj(was)) return { held: false, releasedAtMs: null, clean: false };
  const rawHeld = ownField(was, 'held');
  const rawReleased = ownField(was, 'releasedAtMs');
  const held = rawHeld === true;
  const releasedAtMs = cleanFiniteMs(rawReleased);
  const clean =
    typeof rawHeld === 'boolean' &&
    (rawReleased === null || (typeof rawReleased === 'number' && Object.is(rawReleased, releasedAtMs)));
  return { held, releasedAtMs, clean };
}

/** The hand arrives: held (a second arrival changes nothing). */
export function holdPanel(was: PanelHold): PanelHold {
  const state = readHold(was);
  if (state.held && state.clean) return was;
  return { held: true, releasedAtMs: state.releasedAtMs };
}

/** The hand leaves at `nowMs`: let go, the grace counted from now (a leave while not held changes nothing). */
export function releasePanel(was: PanelHold, nowMs: number): PanelHold {
  const state = readHold(was);
  if (!state.held) return state.clean ? was : { held: false, releasedAtMs: state.releasedAtMs };
  const now = cleanFiniteMs(nowMs);
  return { held: false, releasedAtMs: now ?? state.releasedAtMs };
}

function graceDelay(nowMs: number, releasedAtMs: number | null): number {
  if (releasedAtMs === null || !Number.isFinite(releasedAtMs)) return 0;
  if (nowMs <= releasedAtMs) return PANEL_HOLD_GRACE_MS;
  const elapsed = nowMs - releasedAtMs;
  return elapsed >= PANEL_HOLD_GRACE_MS ? 0 : PANEL_HOLD_GRACE_MS - elapsed;
}

/**
 * How long the expiry timer waits from `nowMs`, or null for no timer: none with nothing to expire, none while held;
 * once let go, the panel leaves at its own time or [`PANEL_HOLD_GRACE_MS`] after the release, whichever is later.
 */
export function panelTimerDelay(expiry: number | null, nowMs: number, hold: PanelHold): number | null {
  const state = readHold(hold);
  if (typeof expiry !== 'number' || state.held || typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return null;
  if (!Number.isFinite(expiry)) return expiry > 0 ? null : graceDelay(nowMs, state.releasedAtMs);
  const delay = Math.max(0, expiry - nowMs, graceDelay(nowMs, state.releasedAtMs));
  return Number.isFinite(delay) ? delay : null;
}
