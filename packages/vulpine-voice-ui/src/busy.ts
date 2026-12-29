export type BusyHold = {
  hold(id: string): void;
  release(id: string): void;
  active(): boolean;
  size(): number;
  ids(): string[];
};

const MAX_BUSY_HOLDS = 256;

export function createBusyHold(): BusyHold {
  const held = new Set<string>();
  return {
    hold(id) {
      if (typeof id !== 'string' || id.trim() === '') return;
      if (!held.has(id) && held.size >= MAX_BUSY_HOLDS) return;
      held.add(id);
    },
    release(id) {
      if (typeof id !== 'string') return;
      held.delete(id);
    },
    active() {
      return held.size > 0;
    },
    size() {
      return held.size;
    },
    ids() {
      return [...held];
    },
  };
}
