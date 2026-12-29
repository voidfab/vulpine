type WneReadingMode = 'none' | 'active' | 'finished';
type WneToolMode = 'idle' | 'running' | 'success' | 'err_codeless' | 'err_coded';
type WneLastEvent = 'other' | 'disconnected' | 'disposed';

const WNE_SUCCESS_TICKS = 1;
const WNE_HOLD_TICKS = 2;
const WNE_MAX_CHUNK_TICKS = 2;
const WNE_ROLLBACK_STEP = 2;

let wneConnected = true;
let wneDisposed = false;
let wneWireDoorTtl = 0;
let wneReadEndedTtl = 0;
let wneReadingMode: WneReadingMode = 'none';
let wneReadingTtl = 0;
let wneToolMode: WneToolMode = 'idle';
let wneToolTtl = 0;
let wnePersistent = false;
let wneTimerArmed = false;
let wneTimerTarget = 0;
let wneTimerDelay = 0;
let wneLastEvent: WneLastEvent = 'other';

function wneIsHoldingToolError(): boolean {
  return (wneToolMode === 'err_codeless' || wneToolMode === 'err_coded') && wneToolTtl > 0;
}

function wneFinishedReadingTtl(): number {
  return wneReadingMode === 'finished' ? wneReadingTtl : 0;
}

function wneNextExpiryDelta(): number {
  let earliest = -1;
  const consider = (ttl: number): void => {
    if (ttl > 0 && (earliest < 0 || ttl < earliest)) earliest = ttl;
  };
  consider(wneReadEndedTtl);
  if (wneReadEndedTtl === 0) consider(wneFinishedReadingTtl());
  if (wneToolMode === 'success' || wneToolMode === 'err_codeless' || wneToolMode === 'err_coded') {
    consider(wneToolTtl);
  }
  return earliest;
}

function wneBoundedDelay(remaining: number): number {
  return remaining > WNE_MAX_CHUNK_TICKS ? WNE_MAX_CHUNK_TICKS : remaining;
}

function wneClearTimer(): void {
  wneTimerArmed = false;
  wneTimerTarget = 0;
  wneTimerDelay = 0;
}

function wneSyncTimer(): void {
  if (wneDisposed || !wneConnected) {
    wneClearTimer();
    return;
  }
  const next = wneNextExpiryDelta();
  if (next <= 0) {
    wneClearTimer();
    return;
  }
  if (wneTimerArmed && wneTimerTarget === next) return;
  wneTimerArmed = true;
  wneTimerTarget = next;
  wneTimerDelay = wneBoundedDelay(next);
}

function wneVisibleDiffersAt(dt: number): boolean {
  const readNow = wneReadEndedTtl > 0;
  const fTtl = wneFinishedReadingTtl();
  const posNow = !readNow && (wneReadingMode === 'active' || fTtl > 0);
  const doorNow = wneToolMode === 'err_coded' && wneToolTtl > 0;
  const toolToneNow = wneToolMode === 'running' || (wneToolMode !== 'idle' && wneToolTtl > 0);

  const readThen = wneReadEndedTtl > dt;
  const posThen = !readThen && (wneReadingMode === 'active' || fTtl > dt);
  const doorThen = wneToolMode === 'err_coded' && wneToolTtl > dt;
  const toolToneThen = wneToolMode === 'running' || (wneToolMode !== 'idle' && wneToolTtl > dt);

  return readThen !== readNow || posThen !== posNow || doorThen !== doorNow || toolToneThen !== toolToneNow;
}

function wneEarliestVisibleLapseDelta(): number {
  if (wneVisibleDiffersAt(1)) return 1;
  if (wneVisibleDiffersAt(2)) return 2;
  if (wneVisibleDiffersAt(3)) return 3;
  if (wneVisibleDiffersAt(4)) return 4;
  return -1;
}

export function wneToolReceipt(ok: boolean, coded: boolean): void {
  if (!wneConnected) return;
  wneWireDoorTtl = WNE_HOLD_TICKS;
  if (!ok) {
    wneToolMode = coded ? 'err_coded' : 'err_codeless';
    wneToolTtl = WNE_HOLD_TICKS;
  } else if (!wneIsHoldingToolError()) {
    wneToolMode = 'success';
    wneToolTtl = WNE_SUCCESS_TICKS;
  }
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneBrainToolStarted(): void {
  if (!wneConnected) return;
  if (!wneIsHoldingToolError()) {
    wneToolMode = 'running';
    wneToolTtl = 0;
  }
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneBrainToolEnded(outcome: 'ok' | 'error' | 'bare'): void {
  if (!wneConnected) return;
  if (!wneIsHoldingToolError()) {
    if (outcome === 'error') {
      wneToolMode = 'err_codeless';
      wneToolTtl = WNE_HOLD_TICKS;
    } else if (outcome === 'ok') {
      wneToolMode = 'success';
      wneToolTtl = WNE_SUCCESS_TICKS;
    } else if (wneToolMode === 'running') {
      wneToolMode = 'idle';
      wneToolTtl = 0;
    }
  }
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneReadError(): void {
  if (!wneConnected) return;
  wneReadEndedTtl = WNE_HOLD_TICKS;
  wneReadingMode = 'none';
  wneReadingTtl = 0;
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneReadingProgress(mode: 'inactive' | 'active' | 'finished'): void {
  if (!wneConnected) return;
  if (mode === 'inactive') {
    wneReadingMode = 'none';
    wneReadingTtl = 0;
  } else {
    wneReadEndedTtl = 0;
    wneReadingMode = mode;
    wneReadingTtl = mode === 'finished' ? WNE_HOLD_TICKS : 0;
  }
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneTogglePersistent(): void {
  wnePersistent = !wnePersistent;
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneSessionRoll(): void {
  if (!wneConnected) return;
  wneToolMode = 'idle';
  wneToolTtl = 0;
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneTick(): void {
  if (wneWireDoorTtl > 0) wneWireDoorTtl -= 1;
  if (wneReadEndedTtl > 0) wneReadEndedTtl -= 1;
  if (wneReadingMode === 'finished' && wneReadingTtl > 0) {
    wneReadingTtl -= 1;
    if (wneReadingTtl === 0) wneReadingMode = 'none';
  }
  if (wneToolTtl > 0) {
    wneToolTtl -= 1;
    if (wneToolTtl === 0) wneToolMode = 'idle';
  }
  if (wneTimerArmed) {
    if (wneTimerTarget > 0) wneTimerTarget -= 1;
    if (wneTimerDelay > 0) wneTimerDelay -= 1;
    if (wneTimerDelay === 0) {
      wneClearTimer();
      wneSyncTimer();
    }
  }
  wneLastEvent = 'other';
}

export function wneClockRollback(): void {
  if (!wneConnected || wneDisposed) return;
  const maxActive = Math.max(wneWireDoorTtl, wneReadEndedTtl, wneReadingTtl, wneToolTtl);
  if (maxActive === 0 || maxActive > WNE_HOLD_TICKS) return;
  if (wneWireDoorTtl > 0) wneWireDoorTtl += WNE_ROLLBACK_STEP;
  if (wneReadEndedTtl > 0) wneReadEndedTtl += WNE_ROLLBACK_STEP;
  if (wneReadingMode === 'finished' && wneReadingTtl > 0) wneReadingTtl += WNE_ROLLBACK_STEP;
  if (wneToolTtl > 0) wneToolTtl += WNE_ROLLBACK_STEP;
  if (wneTimerArmed) wneTimerTarget += WNE_ROLLBACK_STEP;
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneDisconnect(): void {
  wneConnected = false;
  wneWireDoorTtl = 0;
  wneReadEndedTtl = 0;
  wneReadingMode = 'none';
  wneReadingTtl = 0;
  wneToolMode = 'idle';
  wneToolTtl = 0;
  wneLastEvent = 'disconnected';
  wneSyncTimer();
}

export function wneReconnect(): void {
  if (wneConnected) return;
  wneConnected = true;
  wneLastEvent = 'other';
  wneSyncTimer();
}

export function wneDispose(): void {
  wneDisposed = true;
  wneLastEvent = 'disposed';
  wneClearTimer();
}

export function wneReset(): void {
  wneConnected = true;
  wneDisposed = false;
  wneWireDoorTtl = 0;
  wneReadEndedTtl = 0;
  wneReadingMode = 'none';
  wneReadingTtl = 0;
  wneToolMode = 'idle';
  wneToolTtl = 0;
  wnePersistent = false;
  wneClearTimer();
  wneLastEvent = 'other';
}

export function wneInvExpiryMatchesVisibleLapse(): boolean {
  return wneNextExpiryDelta() === wneEarliestVisibleLapseDelta();
}

export function wneInvNoSpuriousWireDoorExpiry(): boolean {
  if (
    wneReadEndedTtl === 0 &&
    wneFinishedReadingTtl() === 0 &&
    (wneToolMode === 'idle' || wneToolMode === 'running')
  ) {
    return wneNextExpiryDelta() === -1 && !wneTimerArmed;
  }
  return true;
}

export function wneInvTimerMatchesConnectedExpiry(): boolean {
  const next = wneNextExpiryDelta();
  if (!wneConnected || wneDisposed || next <= 0) {
    return !wneTimerArmed && wneTimerTarget === 0 && wneTimerDelay === 0;
  }
  return (
    wneTimerArmed &&
    wneTimerTarget === next &&
    wneTimerDelay >= 1 &&
    wneTimerDelay <= WNE_MAX_CHUNK_TICKS &&
    wneTimerDelay <= next
  );
}

export function wneInvDisposedNeverArmed(): boolean {
  return !wneDisposed || (!wneTimerArmed && wneTimerTarget === 0 && wneTimerDelay === 0);
}

export function wneInvReadAndPositionExclusive(): boolean {
  return !(wneReadEndedTtl > 0 && wneReadingMode !== 'none');
}

export function wneInvCleanAfterDisconnect(): boolean {
  if (wneLastEvent !== 'disconnected') return true;
  return (
    !wneConnected &&
    wneWireDoorTtl === 0 &&
    wneReadEndedTtl === 0 &&
    wneReadingMode === 'none' &&
    wneReadingTtl === 0 &&
    wneToolMode === 'idle' &&
    wneToolTtl === 0 &&
    !wneTimerArmed
  );
}
