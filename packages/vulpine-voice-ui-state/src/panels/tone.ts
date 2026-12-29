// What the theme colors. A change is good or bad by the card's `better`, never just up or down; a state maps to
// one of six tones. The kit never names a color: the look (panels.css) maps each tone.
import type { Better, PanelState } from './contract';
import { NOT_UNDERSTOOD, readWord } from '../words';

export type DeltaTone = 'good' | 'bad' | 'flat';
export type StateTone = 'good' | 'warn' | 'bad' | 'quiet' | 'active' | 'pending';

/** A change's tone: a rise is good when `better` is up (the default), bad when it is down; no change is flat. */
export function deltaTone(delta: number | null | undefined, better: Better | null | undefined = 'up'): DeltaTone {
  if (typeof delta !== 'number' || !Number.isFinite(delta) || delta === 0) return 'flat';
  const rising = delta > 0;
  return rising === (better !== 'down') ? 'good' : 'bad';
}

const STATE_TONES: Record<PanelState, StateTone> = {
  ok: 'good',
  done: 'good',
  warn: 'warn',
  bad: 'bad',
  failed: 'bad',
  idle: 'quiet',
  skipped: 'quiet',
  active: 'active',
  pending: 'pending',
};

/** A state's tone (an unknown state is quiet). */
export function stateTone(state: PanelState | null | undefined): StateTone {
  return typeof state === 'string' && Object.hasOwn(STATE_TONES, state) ? STATE_TONES[state] : 'quiet';
}

/** How bad a state is, for "the worst item" (higher is worse). */
const SEVERITY: Record<PanelState, number> = { failed: 6, bad: 6, warn: 5, pending: 3, active: 2, idle: 1, skipped: 1, ok: 0, done: 0 };

/** A state newer than this build ranks above pending and below a warning: it is
 * never hidden as ok, and never outranks a state the build knows is wrong. */
const NEWER_SEVERITY = 4;

/** The worst state of a list (ok when the list is empty). */
export function worstState(states: readonly PanelState[]): PanelState {
  if (!Array.isArray(states)) return 'ok';
  const rank = (state: PanelState) => readWord(SEVERITY, state, NEWER_SEVERITY);
  let worst: PanelState = 'ok';
  for (let i = 0; i < states.length; i += 1) {
    if (!Object.hasOwn(states, i)) continue;
    const state: unknown = states[i];
    if (typeof state !== 'string') continue;
    // SAFETY: unknown runtime string states rank at NEWER_SEVERITY via readWord.
    const candidate = state as PanelState;
    if (rank(candidate) > rank(worst)) worst = candidate;
  }
  return worst;
}

/** A state in words, for a screen reader and the text projections. */
export const STATE_WORDS: Readonly<Record<PanelState, string>> = {
  ok: 'ok',
  warn: 'warning',
  bad: 'bad',
  idle: 'idle',
  active: 'active',
  pending: 'pending',
  done: 'done',
  failed: 'failed',
  skipped: 'skipped',
};

/** A state in words; a state newer than this build reads "not understood by this build", never "undefined" and
 * never the raw word. */
export function stateWord(state: PanelState): string {
  return readWord(STATE_WORDS, state, NOT_UNDERSTOOD);
}
