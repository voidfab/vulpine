type CppCueKind = 'none' | 'announce' | 'laughter';
type CppPanelPhase = 'idle' | 'waiting' | 'failed';
type CppPanelShape = 'none' | 'card' | 'chart';
type CppPanelShow = 'none' | 'skeleton' | 'failed';

const CPP_MAX_WALL = 6;
const CPP_MAX_ROLLBACKS = 1;
const CPP_ANNOUNCE_DECAY = 2;
const CPP_LAUGHTER_DECAY = 1;
const CPP_GRACE = 1;
const CPP_TIMEOUT = 2;
const CPP_FAILED_HOLD = 1;
const CPP_MAX_CHUNK = 2;

let cppConnected = false;
let cppDisposed = false;
let cppWall = 2;
let cppRollbacks = 0;

let cppCueKind: CppCueKind = 'none';
let cppCueGen = 0;
let cppCueTimerArmed = false;
let cppCueTimerGen = 0;
let cppCueTimerRem = 0;

let cppPanelPhase: CppPanelPhase = 'idle';
let cppPanelShape: CppPanelShape = 'none';
let cppPanelSince = -1;
let cppPanelUntil = -1;
let cppPanelRenderedShow: CppPanelShow = 'none';
let cppPanelRenderedWall = 2;
let cppPanelTimerArmed = false;
let cppPanelTimerTarget = -1;
let cppPanelTimerRem = 0;

function cppFlip(bit: number): number {
  return bit === 0 ? 1 : 0;
}

function cppBoundedDelay(expiry: number, now: number): number {
  if (expiry < 0 || expiry <= now) return 0;
  const rem = expiry - now;
  return rem > CPP_MAX_CHUNK ? CPP_MAX_CHUNK : rem;
}

function cppReadPanelShow(now: number): CppPanelShow {
  if (cppPanelPhase === 'waiting' && cppPanelSince >= 0) {
    const timeoutAt = cppPanelSince + CPP_TIMEOUT;
    if (now >= timeoutAt) {
      return now < timeoutAt + CPP_FAILED_HOLD ? 'failed' : 'none';
    }
    return now >= cppPanelSince + CPP_GRACE ? 'skeleton' : 'none';
  }
  if (cppPanelPhase === 'failed' && cppPanelUntil >= 0) {
    return now < cppPanelUntil ? 'failed' : 'none';
  }
  return 'none';
}

function cppNextPanelChange(now: number): number {
  if (cppPanelPhase === 'waiting' && cppPanelSince >= 0) {
    const timeoutAt = cppPanelSince + CPP_TIMEOUT;
    if (now >= timeoutAt) {
      const failEnd = timeoutAt + CPP_FAILED_HOLD;
      return now < failEnd ? failEnd : -1;
    }
    const graceAt = cppPanelSince + CPP_GRACE;
    return now < graceAt ? graceAt : timeoutAt;
  }
  if (cppPanelPhase === 'failed' && cppPanelUntil >= 0) {
    return now < cppPanelUntil ? cppPanelUntil : -1;
  }
  return -1;
}

function cppClearCue(): void {
  cppCueKind = 'none';
  cppCueTimerArmed = false;
  cppCueTimerGen = 0;
  cppCueTimerRem = 0;
}

function cppClearPanelTimer(): void {
  cppPanelTimerArmed = false;
  cppPanelTimerTarget = -1;
  cppPanelTimerRem = 0;
}

function cppResetPanelState(): void {
  cppPanelPhase = 'idle';
  cppPanelShape = 'none';
  cppPanelSince = -1;
  cppPanelUntil = -1;
  cppPanelRenderedShow = 'none';
  cppPanelRenderedWall = cppWall;
  cppClearPanelTimer();
}

function cppSyncPanelAt(renderedWall: number): void {
  if (cppDisposed) {
    cppClearPanelTimer();
    return;
  }
  const renderedNext = cppNextPanelChange(renderedWall);
  if (renderedNext >= 0 && cppBoundedDelay(renderedNext, cppWall) === 0) {
    cppPanelRenderedWall = cppWall;
    cppPanelRenderedShow = cppReadPanelShow(cppWall);
  }
  const next = cppNextPanelChange(cppWall);
  const delay = cppBoundedDelay(next, cppWall);
  if (next < 0 || delay === 0) {
    cppClearPanelTimer();
    return;
  }
  if (cppPanelTimerArmed && cppPanelTimerTarget === next) {
    return;
  }
  cppPanelTimerArmed = true;
  cppPanelTimerTarget = next;
  cppPanelTimerRem = delay;
}

function cppRenderAndSyncPanel(): void {
  cppPanelRenderedWall = cppWall;
  cppPanelRenderedShow = cppReadPanelShow(cppWall);
  cppSyncPanelAt(cppPanelRenderedWall);
}

function cppSettleWaiting(): void {
  if (cppPanelPhase === 'waiting' && cppPanelSince >= 0 && cppWall >= cppPanelSince + CPP_TIMEOUT) {
    cppPanelPhase = 'failed';
    cppPanelUntil = cppPanelSince + CPP_TIMEOUT + CPP_FAILED_HOLD;
    cppPanelSince = -1;
  }
}

export function cppConnectReady(): void {
  if (cppDisposed) return;
  cppConnected = true;
  cppClearCue();
}

export function cppCueEvent(kind: 'announce' | 'laughter'): void {
  if (cppDisposed || !cppConnected) return;
  cppCueKind = kind;
  cppCueGen = cppFlip(cppCueGen);
  cppCueTimerArmed = true;
  cppCueTimerGen = cppCueGen;
  cppCueTimerRem = kind === 'announce' ? CPP_ANNOUNCE_DECAY : CPP_LAUGHTER_DECAY;
}

export function cppBrainToolStarted(withShape: boolean, shape: 'card' | 'chart'): void {
  if (cppDisposed || !cppConnected) return;
  cppSettleWaiting();
  if (withShape) {
    cppPanelPhase = 'waiting';
    cppPanelShape = shape;
    cppPanelSince = cppWall;
    cppPanelUntil = -1;
  }
  cppRenderAndSyncPanel();
}

export function cppBrainToolEnded(): void {
  if (cppDisposed || !cppConnected) return;
  cppSettleWaiting();
  if (cppPanelPhase === 'waiting') {
    cppResetPanelState();
    return;
  }
  cppRenderAndSyncPanel();
}

export function cppTurnCompleted(): void {
  if (cppDisposed || !cppConnected) return;
  cppSettleWaiting();
  if (cppPanelPhase === 'waiting') {
    cppResetPanelState();
    return;
  }
  cppRenderAndSyncPanel();
}

export function cppRenderArrived(): void {
  if (cppDisposed || !cppConnected) return;
  cppResetPanelState();
}

export function cppSessionRoll(): void {
  if (cppDisposed || !cppConnected) return;
  cppClearCue();
  cppResetPanelState();
}

export function cppDisconnect(): void {
  if (cppDisposed) return;
  cppConnected = false;
  cppClearCue();
  cppResetPanelState();
}

export function cppRebind(): void {
  if (cppDisposed) return;
  cppConnected = false;
  cppClearCue();
  cppResetPanelState();
}

export function cppWallTick(): void {
  if (cppDisposed) return;
  if (cppWall < CPP_MAX_WALL) cppWall += 1;
  if (cppCueTimerArmed && cppCueTimerRem > 0) cppCueTimerRem -= 1;
  if (cppPanelTimerArmed && cppPanelTimerRem > 0) cppPanelTimerRem -= 1;
}

export function cppWallClockRollback(): void {
  if (cppDisposed || cppRollbacks >= CPP_MAX_ROLLBACKS || cppWall === 0) return;
  cppRollbacks += 1;
  cppWall = 0;
  cppRenderAndSyncPanel();
}

export function cppSystemSleep(): void {
  if (cppDisposed) return;
  cppWall = CPP_MAX_WALL;
  if (cppCueTimerArmed) cppCueTimerRem = 0;
  if (cppPanelTimerArmed) cppPanelTimerRem = 0;
}

export function cppRenderGapSlip(): void {
  if (cppDisposed || !cppConnected || cppWall >= CPP_MAX_WALL) return;
  const renderedAt = cppWall;
  cppPanelRenderedWall = renderedAt;
  cppPanelRenderedShow = cppReadPanelShow(renderedAt);
  cppWall += 1;
  if (cppCueTimerArmed && cppCueTimerRem > 0) cppCueTimerRem -= 1;
  if (cppPanelTimerArmed && cppPanelTimerRem > 0) cppPanelTimerRem -= 1;
  cppSyncPanelAt(renderedAt);
}

export function cppFireCueTimer(): void {
  if (cppDisposed || !cppCueTimerArmed || cppCueTimerRem > 0) return;
  const firedGen = cppCueTimerGen;
  cppCueTimerArmed = false;
  cppCueTimerGen = 0;
  cppCueTimerRem = 0;
  if (cppCueKind !== 'none' && firedGen === cppCueGen) {
    cppClearCue();
  }
}

export function cppFirePanelTimer(): void {
  if (cppDisposed || !cppPanelTimerArmed || cppPanelTimerRem > 0) return;
  cppClearPanelTimer();
  cppRenderAndSyncPanel();
}

export function cppDispose(): void {
  cppDisposed = true;
  cppConnected = false;
  cppClearCue();
  cppResetPanelState();
}

export function cppReset(): void {
  cppConnected = false;
  cppDisposed = false;
  cppWall = 2;
  cppRollbacks = 0;
  cppCueKind = 'none';
  cppCueGen = 0;
  cppCueTimerArmed = false;
  cppCueTimerGen = 0;
  cppCueTimerRem = 0;
  cppPanelPhase = 'idle';
  cppPanelShape = 'none';
  cppPanelSince = -1;
  cppPanelUntil = -1;
  cppPanelRenderedShow = 'none';
  cppPanelRenderedWall = 2;
  cppPanelTimerArmed = false;
  cppPanelTimerTarget = -1;
  cppPanelTimerRem = 0;
}

export function cppInvCueDecayTimerValid(): boolean {
  if (cppCueKind === 'none') {
    return !cppCueTimerArmed && cppCueTimerRem === 0;
  }
  const maxRem = cppCueKind === 'announce' ? CPP_ANNOUNCE_DECAY : CPP_LAUGHTER_DECAY;
  return (
    !cppDisposed &&
    cppConnected &&
    cppCueTimerArmed &&
    cppCueTimerGen === cppCueGen &&
    cppCueTimerRem >= 0 &&
    cppCueTimerRem <= maxRem
  );
}

export function cppInvPanelPendingTimerMatchesNextChange(): boolean {
  if (cppDisposed) {
    return !cppPanelTimerArmed && cppPanelTimerRem === 0 && cppPanelPhase === 'idle';
  }
  const next = cppNextPanelChange(cppWall);
  if (next >= 0) {
    return cppPanelTimerArmed;
  }
  if (cppPanelRenderedShow !== 'none') {
    return cppPanelTimerArmed;
  }
  return true;
}

export function cppInvPanelTimerBounded(): boolean {
  if (!cppPanelTimerArmed) {
    return cppPanelTimerRem === 0 && cppPanelTimerTarget === -1;
  }
  return cppPanelTimerRem >= 0 && cppPanelTimerRem <= CPP_MAX_CHUNK;
}

export function cppInvCleanOnDisconnectAndDispose(): boolean {
  if (cppConnected && !cppDisposed) return true;
  return (
    cppCueKind === 'none' &&
    !cppCueTimerArmed &&
    cppPanelPhase === 'idle' &&
    cppPanelRenderedShow === 'none' &&
    !cppPanelTimerArmed
  );
}

export function cppInvRenderedShowConsistentWhenAtRest(): boolean {
  if (cppPanelTimerArmed) return true;
  return cppPanelRenderedShow === cppReadPanelShow(cppWall) && cppNextPanelChange(cppWall) === -1;
}
