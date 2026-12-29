
type Slot = 0 | 1 | 2;
type SlotState = 'free' | 'pending' | 'live';

let visible = true;
let active = false;
let disposed = false;
let listenerAttached = true;

let heldSlot: Slot = 0;
let pending = false;
let pendingSlot: Slot = 0;
let reacquireOnVisible = false;
let nextSlot: 1 | 2 = 1;

let s1: SlotState = 'free';
let s2: SlotState = 'free';
let s1Listener = false;
let s2Listener = false;

let seenVisibleWhilePending = false;
let doubleRequestObserved = false;
let postDisposeMutationObserved = false;
let hiddenHoldObserved = false;
let traceWhileIdleObserved = false;
let lostVisibleEdgeObserved = false;
let staleClobberObserved = false;

const readSentinelSlot = (slot: 1 | 2): SlotState => (slot === 1 ? s1 : s2);

const writeSentinelSlot = (slot: 1 | 2, state: SlotState) => {
  if (slot === 1) {
    s1 = state;
    return;
  }
  s2 = state;
};

const setSlotListener = (slot: 1 | 2, attached: boolean) => {
  if (slot === 1) s1Listener = attached;
  else s2Listener = attached;
};

const hasSlotListener = (slot: 1 | 2): boolean => (slot === 1 ? s1Listener : s2Listener);

const reserveWakeSlot = (): Slot => {
  const chosen: 1 | 2 = nextSlot;
  const alternate: 1 | 2 = chosen === 1 ? 2 : 1;
  if (readSentinelSlot(chosen) === 'free') {
    nextSlot = alternate;
    return chosen;
  }
  if (readSentinelSlot(alternate) === 'free') {
    nextSlot = chosen;
    return alternate;
  }
  return 0;
};

const emitTrace = (kind: 'held' | 'released' | 'refused', duringDispose: boolean) => {
  if (disposed && !duringDispose) {
    postDisposeMutationObserved = true;
  }
  if ((kind === 'held' || kind === 'refused') && !active) {
    traceWhileIdleObserved = true;
  }
};

const acquire = () => {
  if (!active || disposed || heldSlot !== 0 || pending) return;
  if (!visible) return;
  if (pendingSlot !== 0) {
    doubleRequestObserved = true;
    return;
  }
  const slot = reserveWakeSlot();
  if (slot === 0) return;
  reacquireOnVisible = false;
  seenVisibleWhilePending = false;
  pending = true;
  pendingSlot = slot;
  writeSentinelSlot(slot, 'pending');
};

const release = (duringDispose: boolean, reenterOnTrace: boolean, hasRemoveListener: boolean) => {
  const slot = heldSlot;
  if (slot === 0) return;
  heldSlot = 0;
  if (hasRemoveListener) {
    setSlotListener(slot, false);
  }
  writeSentinelSlot(slot, 'free');
  emitTrace('released', duringDispose);
  if (reenterOnTrace && visible) {
    if (pending && active && !disposed) {
      reacquireOnVisible = true;
      seenVisibleWhilePending = true;
    } else {
      acquire();
    }
  }
};

export const setActive = (next: boolean, hasRemoveListener: boolean) => {
  if (disposed || next === active) return;
  active = next;
  if (next) {
    acquire();
  } else {
    reacquireOnVisible = false;
    seenVisibleWhilePending = false;
    release(false, false, hasRemoveListener);
  }
};

export const visibilityChange = (nextVisible: boolean) => {
  if (visible === nextVisible) return;
  visible = nextVisible;
  if (!listenerAttached || disposed) return;
  if (!nextVisible) {
    reacquireOnVisible = false;
    seenVisibleWhilePending = false;
    return;
  }
  if (pending && active) {
    reacquireOnVisible = true;
    seenVisibleWhilePending = true;
    return;
  }
  acquire();
};

const retryAndAuditVisibleEdge = (allowRetry: boolean) => {
  const canAcquire = active && !disposed && visible;
  if (allowRetry && canAcquire) acquire();
  if (seenVisibleWhilePending && canAcquire && !pending && heldSlot === 0) {
    lostVisibleEdgeObserved = true;
  }
};

const settleFailedRequest = (slot: 1 | 2, retryVisible: boolean, refused: boolean) => {
  writeSentinelSlot(slot, 'free');
  if (refused) {
    if (disposed || !active) {
      seenVisibleWhilePending = false;
      return;
    }
    emitTrace('refused', false);
  }
  retryAndAuditVisibleEdge(retryVisible);
};

export const settleRequest = (outcome: 'live' | 'already_released' | 'add_listener_throws' | 'refused') => {
  if (!pending || pendingSlot === 0) return;
  const slot = pendingSlot;
  pending = false;
  pendingSlot = 0;
  const retryVisible = reacquireOnVisible;
  reacquireOnVisible = false;

  if (outcome === 'refused' || outcome === 'add_listener_throws') {
    settleFailedRequest(slot, retryVisible, outcome === 'refused');
    return;
  }

  const alreadyReleased = outcome === 'already_released';
  if (!active || disposed || !visible || alreadyReleased) {
    writeSentinelSlot(slot, 'free');
    retryAndAuditVisibleEdge(alreadyReleased && retryVisible);
    return;
  }

  writeSentinelSlot(slot, 'live');
  heldSlot = slot;
  setSlotListener(slot, true);
  seenVisibleWhilePending = false;
  emitTrace('held', false);
};

export const systemRelease = (slot: 1 | 2) => {
  if (readSentinelSlot(slot) !== 'live') return;
  writeSentinelSlot(slot, 'free');
  if (!hasSlotListener(slot)) return;
  if (disposed || heldSlot !== slot) return;
  heldSlot = 0;
  setSlotListener(slot, false);
  emitTrace('released', false);
};

export const staleReleaseEvent = (slot: 1 | 2) => {
  if (!hasSlotListener(slot) || readSentinelSlot(slot) === 'live') return;
  const prevHeld = heldSlot;
  if (disposed || heldSlot !== slot) {
    if (heldSlot !== prevHeld) {
      staleClobberObserved = true;
    }
    return;
  }
  heldSlot = 0;
  setSlotListener(slot, false);
  emitTrace('released', false);
};

export const dispose = (reenterOnTrace: boolean, hasRemoveListener: boolean) => {
  if (disposed) return;
  disposed = true;
  active = false;
  reacquireOnVisible = false;
  seenVisibleWhilePending = false;
  listenerAttached = false;
  release(true, reenterOnTrace, hasRemoveListener);
};

export const lateVisibilityCallback = () => {
  if (disposed) return;
  if (!visible) {
    reacquireOnVisible = false;
    seenVisibleWhilePending = false;
    return;
  }
  if (pending && active) {
    reacquireOnVisible = true;
    seenVisibleWhilePending = true;
    return;
  }
  acquire();
};

export const noUnreleasedSentinelLeak = () =>
  (s1 !== 'live' || heldSlot === 1) &&
  (s2 !== 'live' || heldSlot === 2) &&
  (heldSlot !== 1 || s1 === 'live') &&
  (heldSlot !== 2 || s2 === 'live') &&
  (!disposed || (s1 !== 'live' && s2 !== 'live' && heldSlot === 0));

export const noDoubleRequestWhilePending = () =>
  !doubleRequestObserved &&
  !(s1 === 'pending' && s2 === 'pending') &&
  pending === (pendingSlot !== 0) &&
  (pendingSlot === 0 || (pendingSlot === 1 ? s1 === 'pending' : s2 === 'pending'));

export const noMutationOrTraceAfterDispose = () =>
  !postDisposeMutationObserved &&
  (!disposed || (!active && heldSlot === 0 && !listenerAttached && !reacquireOnVisible));

export const noHiddenOrIdleHold = () =>
  !hiddenHoldObserved &&
  (heldSlot === 0 || (active && !disposed));

export const noRefusedTraceWhenIdle = () => !traceWhileIdleObserved;

export const noLostVisibleEdge = () => !lostVisibleEdgeObserved;

export const noStaleReleaseClobber = () => !staleClobberObserved;
