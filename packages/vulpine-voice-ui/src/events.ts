import { denseOwn } from './textSanitize';

export const MAX_BOUNDED_EVENTS = 80;

export type BoundedEvent = {
  id: string;
  text: string;
};

export function boundEvents<T>(events: readonly T[], cap = MAX_BOUNDED_EVENTS): T[] {
  if (!Array.isArray(events) || typeof cap !== 'number' || Number.isNaN(cap) || cap <= 0) {
    return [];
  }
  const dense = denseOwn(events);
  const limit = cap === Infinity ? dense.length : Math.floor(cap);
  if (dense.length <= limit) return dense;
  return dense.slice(dense.length - limit);
}
