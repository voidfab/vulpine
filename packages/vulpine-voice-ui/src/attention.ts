import { denseOwn } from './textSanitize';

export type SessionAttention =
  | 'idle'
  | 'working'
  | 'done'
  | 'error'
  | 'approveQuestion'
  | 'needsInput'
  | 'listening'
  | 'speaking';

export const SESSION_ATTENTION_PRIORITY: Readonly<Record<SessionAttention, number>> = Object.freeze({
  error: 7,
  approveQuestion: 6,
  needsInput: 5,
  speaking: 4,
  listening: 3,
  working: 2,
  done: 1,
  idle: 0,
});

export function needsAttention(state: SessionAttention): boolean {
  return state === 'approveQuestion';
}

function isSessionAttention(value: unknown): value is SessionAttention {
  return typeof value === 'string' && Object.hasOwn(SESSION_ATTENTION_PRIORITY, value);
}

export function mergeSessionAttention(
  states: readonly SessionAttention[],
): SessionAttention {
  if (!states || typeof states !== 'object') return 'idle';
  const iterable = Array.isArray(states)
    ? denseOwn(states)
    : typeof states[Symbol.iterator] === 'function'
      ? states
      : null;
  if (!iterable) return 'idle';
  let winner: SessionAttention = 'idle';
  for (const state of iterable) {
    if (
      isSessionAttention(state) &&
      SESSION_ATTENTION_PRIORITY[state] > SESSION_ATTENTION_PRIORITY[winner]
    ) {
      winner = state;
    }
  }
  return winner;
}
