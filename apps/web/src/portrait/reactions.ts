import type { RigInput } from '@voidfab/vulpine-voice-client/presentation';

const GAZE9_DIRECTIONS = [
  'up-left', 'up', 'up-right',
  'left', 'center', 'right',
  'down-left', 'down', 'down-right',
] as const;

export type Gaze9Direction = (typeof GAZE9_DIRECTIONS)[number];

export type Gaze9Cell = { row: 0 | 1 | 2; col: 0 | 1 | 2; name: Gaze9Direction };

const REACTION_NAMES = [
  'blink', 'heart', 'sparkle', 'surprised', 'wink', 'bashful', 'sleepy', 'dizzy', 'delighted',
] as const;

export type ReactionName = (typeof REACTION_NAMES)[number];

export type ReactionSlotState = {
  reaction: ReactionName | null;
  priority: number;
  until: number;
  held: boolean;
};

export const EMPTY_REACTION_SLOT: ReactionSlotState = {
  reaction: null,
  priority: 0,
  until: 0,
  held: false,
};

const REACTION_CLEAR_MS = 560;

function axisBucket(value: number, deadzone: number): 0 | 1 | 2 {
  if (!Number.isFinite(value) || Math.abs(value) < deadzone) return 1;
  return value < 0 ? 0 : 2;
}

export function gaze9Cell(gaze: { x: number; y: number } | null | undefined, deadzone = 0.22): Gaze9Cell {
  const dz = Number.isFinite(deadzone) && deadzone >= 0 ? Math.min(1, deadzone) : 0.22;
  const col = axisBucket(gaze?.x ?? 0, dz);
  // IdleLife gaze.y is positive upward; row 0 is the top row.
  const row = axisBucket(-(gaze?.y ?? 0), dz);
  const name = GAZE9_DIRECTIONS[row * 3 + col] ?? 'center';
  return { row, col, name };
}

function isReactionActive(slot: ReactionSlotState, nowMs: number): boolean {
  if (!slot.reaction) return false;
  if (slot.held) return true;
  return Number.isFinite(nowMs) && Number.isFinite(slot.until) && nowMs < slot.until;
}

export function showReaction(
  slot: ReactionSlotState,
  reaction: ReactionName,
  ms: number,
  priority: number,
  nowMs: number,
  holdFrom?: boolean,
): ReactionSlotState {
  if (!Number.isFinite(nowMs) || !Number.isFinite(priority)) return slot;
  const active = isReactionActive(slot, nowMs);
  if (active && priority < slot.priority) return slot;
  const duration = Number.isFinite(ms) && ms > 0 ? ms : REACTION_CLEAR_MS;
  return {
    reaction,
    priority,
    until: holdFrom ? Number.POSITIVE_INFINITY : nowMs + duration,
    held: Boolean(holdFrom),
  };
}

export function readReaction(slot: ReactionSlotState, nowMs: number): ReactionName | null {
  return isReactionActive(slot, nowMs) ? slot.reaction : null;
}

export function clearHeldReaction(slot: ReactionSlotState, nowMs: number): ReactionSlotState {
  if (!slot.held) return slot;
  if (!Number.isFinite(nowMs)) return EMPTY_REACTION_SLOT;
  return { ...slot, held: false, until: nowMs + REACTION_CLEAR_MS };
}

export type StatusReaction = { reaction: ReactionName; priority: number; ms: number; hold?: boolean };

export function reactionForStatus(input: RigInput): StatusReaction | null {
  if (input.activity === 'approval_wait') return { reaction: 'surprised', priority: 4, ms: 3000, hold: true };
  if (input.outcome === 'error') return { reaction: 'dizzy', priority: 3, ms: 3000 };
  if (input.outcome === 'success') return { reaction: 'delighted', priority: 2, ms: 1600 };
  if (input.phase === 'asleep') return { reaction: 'sleepy', priority: 1, ms: 3200 };
  if (input.phase === 'thinking') return { reaction: 'sparkle', priority: 1, ms: 1500 };
  return null;
}
