
type MgsfGen = 0 | 1;
type MgsfSession = 1 | 2;
type MgsfOptSession = 0 | 1 | 2;
type MgsfStartMode = 'auto' | 'ptt' | 'retry' | 'retry_auto';
type MgsfMicFault = 'none' | 'blocked' | 'missing' | 'gone';
type MgsfPermission = 'allowed' | 'denied';
type MgsfRefreshState = 'idle' | 'fresh' | 'fresh_gone' | 'stale';

let mgsfConnected = true;
let mgsfAutoMic = true;
let mgsfSession: MgsfSession = 1;
let mgsfListening = false;
let mgsfPttActive = false;

let mgsfCaptureGen: MgsfGen = 0;
let mgsfInFlight = false;
let mgsfStartGen: MgsfGen = 0;
let mgsfStartMode: MgsfStartMode = 'auto';
let mgsfPendingSuccessor = false;
let mgsfCancelEpoch: MgsfGen = 0;
let mgsfMicrotaskPending = false;
let mgsfMicrotaskEpoch: MgsfGen = 0;

let mgsfMicFault: MgsfMicFault = 'none';
let mgsfSttFault = false;
let mgsfSttFaultSession: MgsfOptSession = 0;
let mgsfPermission: MgsfPermission = 'allowed';

let mgsfSelectedPinned = false;
let mgsfPinnedPresent = true;
let mgsfStaleStreamerPending = false;
let mgsfRefreshState: MgsfRefreshState = 'idle';

let mgsfStaleCaptureObserved = false;
let mgsfIllegalRetryObserved = false;
let mgsfStaleRecoveryObserved = false;
let mgsfStaleStreamerMutationObserved = false;

function mgsfNextGen(_g: MgsfGen): MgsfGen {
  return 1;
}

function mgsfCanBump(): boolean {
  return mgsfCaptureGen < 1 && mgsfCancelEpoch < 1;
}

function mgsfNeedsFence(): boolean {
  return mgsfInFlight || mgsfMicrotaskPending || mgsfRefreshState === 'fresh' || mgsfRefreshState === 'fresh_gone';
}

function mgsfGateBlocked(): boolean {
  return !mgsfConnected || mgsfMicFault !== 'none' || mgsfSttFault;
}

function mgsfGateRetry(): boolean {
  return mgsfConnected && !mgsfSttFault && mgsfMicFault !== 'none';
}

function mgsfStopCaptureForGate(): void {
  mgsfPendingSuccessor = false;
  if (mgsfNeedsFence()) {
    mgsfCancelEpoch = mgsfNextGen(mgsfCancelEpoch);
    mgsfCaptureGen = mgsfNextGen(mgsfCaptureGen);
    if (mgsfRefreshState === 'fresh' || mgsfRefreshState === 'fresh_gone') {
      mgsfRefreshState = 'stale';
    }
  }
  mgsfListening = false;
  mgsfPttActive = false;
}

function mgsfTryBegin(mode: MgsfStartMode): void {
  if (mgsfInFlight) return;
  if (mode === 'ptt' && mgsfPttActive) return;
  if (mode !== 'ptt' && mgsfListening) return;
  if (mode === 'ptt' && mgsfListening) {
    mgsfPttActive = true;
    return;
  }
  mgsfInFlight = true;
  mgsfStartGen = mgsfCaptureGen;
  mgsfStartMode = mode;
}

function mgsfQueueOrStartAuto(): void {
  if (!mgsfConnected || !mgsfAutoMic || mgsfListening) return;
  if (mgsfSttFault || mgsfMicFault !== 'none') return;
  if (mgsfInFlight) {
    mgsfPendingSuccessor = true;
    return;
  }
  mgsfTryBegin('auto');
}

export function mgsfRequestAutoStart(): void {
  mgsfQueueOrStartAuto();
}

export function mgsfStartPtt(): void {
  if (mgsfGateBlocked()) return;
  mgsfTryBegin('ptt');
}

export function mgsfStartRetry(): void {
  if (!mgsfGateRetry() || mgsfListening || mgsfInFlight) return;
  if (mgsfSttFault) {
    mgsfIllegalRetryObserved = true;
    return;
  }
  if (mgsfConnected && mgsfAutoMic) {
    mgsfTryBegin('retry_auto');
    return;
  }
  mgsfTryBegin('retry');
}

export function mgsfSettleStart(outcome: 'started' | 'denied' | 'device_fault' | 'false_start'): void {
  if (!mgsfInFlight) return;
  const startGen = mgsfStartGen;
  const mode = mgsfStartMode;
  mgsfInFlight = false;
  mgsfStartGen = 0;
  mgsfStartMode = 'auto';
  const hadSuccessor = mgsfPendingSuccessor;
  mgsfPendingSuccessor = false;

  if (startGen === mgsfCaptureGen) {
    if (outcome === 'denied') {
      mgsfMicFault = 'blocked';
      mgsfListening = false;
      mgsfPttActive = false;
    } else if (outcome === 'device_fault') {
      const deviceFault: MgsfMicFault = mgsfSelectedPinned ? 'gone' : 'missing';
      mgsfMicFault = mgsfPermission === 'denied' ? 'blocked' : deviceFault;
      mgsfListening = false;
      mgsfPttActive = false;
    } else if (outcome === 'false_start') {
      mgsfListening = false;
      mgsfPttActive = false;
    } else if (mode === 'retry' || mode === 'retry_auto') {
      if (mgsfSttFault || !mgsfConnected) {
        mgsfStaleCaptureObserved = true;
      } else {
        mgsfPermission = 'allowed';
        mgsfMicFault = 'none';
        if (mode === 'retry_auto') {
          mgsfListening = true;
          mgsfPttActive = false;
        }
      }
    } else if (mgsfSttFault || mgsfPermission === 'denied' || !mgsfConnected) {
      mgsfStaleCaptureObserved = true;
    } else {
      mgsfMicFault = 'none';
      mgsfListening = true;
      mgsfPttActive = mode === 'ptt';
    }
  }

  if (hadSuccessor) {
    mgsfMicrotaskPending = true;
    mgsfMicrotaskEpoch = mgsfCancelEpoch;
  }
}

export function mgsfRunQueuedMicrotask(): void {
  if (!mgsfMicrotaskPending) return;
  const epoch = mgsfMicrotaskEpoch;
  mgsfMicrotaskPending = false;
  mgsfMicrotaskEpoch = 0;
  if (epoch !== mgsfCancelEpoch) return;
  mgsfQueueOrStartAuto();
}

export function mgsfStopTalking(): void {
  if (!mgsfPttActive && !mgsfListening && !mgsfInFlight) return;
  if (mgsfNeedsFence() && !mgsfCanBump()) return;
  mgsfStopCaptureForGate();
}

export function mgsfChooseMic(nextPinned: boolean): void {
  if (nextPinned && !mgsfPinnedPresent) return;
  if (nextPinned === mgsfSelectedPinned && mgsfMicFault === 'none' && !mgsfListening && !mgsfInFlight) return;
  if (mgsfNeedsFence() && !mgsfCanBump()) return;
  const wasListening = mgsfListening || mgsfInFlight;
  mgsfSelectedPinned = nextPinned;
  mgsfMicFault = mgsfPermission === 'denied' ? 'blocked' : 'none';
  if (wasListening) mgsfStaleStreamerPending = true;
  mgsfStopCaptureForGate();
  if (wasListening) mgsfQueueOrStartAuto();
}

export function mgsfTrackEndedCurrent(): void {
  if (!mgsfListening && !mgsfInFlight) return;
  if (mgsfNeedsFence() && !mgsfCanBump()) return;
  const rawFault: MgsfMicFault = mgsfSelectedPinned ? 'gone' : 'missing';
  const nextFault: MgsfMicFault = mgsfPermission === 'denied' ? 'blocked' : rawFault;
  mgsfStopCaptureForGate();
  mgsfMicFault = nextFault;
}

export function mgsfTrackEndedStale(): void {
  if (!mgsfStaleStreamerPending) return;
  const prevListening = mgsfListening;
  const prevFault = mgsfMicFault;
  const prevGen = mgsfCaptureGen;
  mgsfStaleStreamerPending = false;
  if (mgsfListening !== prevListening || mgsfMicFault !== prevFault || mgsfCaptureGen !== prevGen) {
    mgsfStaleStreamerMutationObserved = true;
  }
}

export function mgsfSttError(): void {
  if (mgsfNeedsFence() && !mgsfCanBump()) return;
  mgsfSttFault = true;
  mgsfSttFaultSession = mgsfSession;
  mgsfStopCaptureForGate();
}

export function mgsfSttRecovered(sess: MgsfOptSession): void {
  if (!mgsfSttFault) return;
  const matches = sess === 0 || mgsfSttFaultSession === 0 || sess === mgsfSttFaultSession;
  if (!matches) {
    if (!mgsfSttFault) mgsfStaleRecoveryObserved = true;
    return;
  }
  mgsfSttFault = false;
  mgsfSttFaultSession = 0;
  if (mgsfConnected && mgsfAutoMic && mgsfMicFault === 'none') {
    mgsfQueueOrStartAuto();
  }
}

export function mgsfNewSession(nextSess: MgsfSession): void {
  if (nextSess === mgsfSession) return;
  mgsfSession = nextSess;
  if (mgsfSttFault && nextSess !== mgsfSttFaultSession) {
    mgsfSttFault = false;
    mgsfSttFaultSession = 0;
  }
}

export function mgsfPermissionChange(next: MgsfPermission): void {
  if (next === mgsfPermission) return;
  if (next === 'denied' && mgsfNeedsFence() && !mgsfCanBump()) return;
  mgsfPermission = next;
  if (next === 'denied') {
    mgsfMicFault = 'blocked';
    mgsfStopCaptureForGate();
  } else if (mgsfMicFault === 'blocked') {
    mgsfMicFault = 'none';
  }
}

export function mgsfDeviceChange(pinnedNowPresent: boolean): void {
  const faultBefore = mgsfMicFault;
  mgsfPinnedPresent = pinnedNowPresent;
  if (mgsfMicFault === 'missing' || mgsfMicFault === 'gone') {
    mgsfMicFault = mgsfPermission === 'denied' ? 'blocked' : 'none';
  }
  if (mgsfRefreshState === 'idle' && (mgsfSelectedPinned || faultBefore === 'gone')) {
    mgsfRefreshState = faultBefore === 'gone' ? 'fresh_gone' : 'fresh';
  }
}

export function mgsfSettleDeviceRefresh(): void {
  if (mgsfRefreshState === 'idle') return;
  const state = mgsfRefreshState;
  mgsfRefreshState = 'idle';
  if (state === 'stale' || !mgsfSelectedPinned) return;
  const active = mgsfListening || mgsfInFlight;
  if (active && !mgsfPinnedPresent) {
    if ((mgsfInFlight || mgsfMicrotaskPending) && !mgsfCanBump()) return;
    mgsfStopCaptureForGate();
    mgsfMicFault = mgsfPermission === 'denied' ? 'blocked' : 'gone';
    return;
  }
  if (!active && state === 'fresh_gone' && !mgsfPinnedPresent) {
    mgsfMicFault = mgsfPermission === 'denied' ? 'blocked' : 'gone';
  }
}

export function mgsfToggleAutoMic(): void {
  if (!mgsfAutoMic) {
    mgsfAutoMic = true;
    mgsfQueueOrStartAuto();
    return;
  }
  if (mgsfNeedsFence() && !mgsfCanBump()) return;
  mgsfAutoMic = false;
  mgsfStopCaptureForGate();
}

export function mgsfDisconnect(): void {
  if (!mgsfConnected) return;
  if (mgsfNeedsFence() && !mgsfCanBump()) return;
  mgsfConnected = false;
  mgsfStopCaptureForGate();
}

export function mgsfReconnect(): void {
  if (mgsfConnected) return;
  mgsfConnected = true;
  mgsfQueueOrStartAuto();
}

export function mgsfInvNeverCapturingDuringSttFault(): boolean {
  if (!mgsfSttFault) return true;
  return (
    !mgsfListening &&
    !mgsfPttActive &&
    (!mgsfInFlight || mgsfStartGen !== mgsfCaptureGen) &&
    mgsfGateBlocked() &&
    !mgsfGateRetry()
  );
}

export function mgsfInvNeverCapturingWhilePermissionDenied(): boolean {
  if (mgsfPermission !== 'denied') return true;
  const nonRetryCurrentInFlight =
    mgsfInFlight &&
    mgsfStartGen === mgsfCaptureGen &&
    mgsfStartMode !== 'retry' &&
    mgsfStartMode !== 'retry_auto';
  return (
    mgsfMicFault === 'blocked' &&
    !mgsfListening &&
    !mgsfPttActive &&
    !nonRetryCurrentInFlight
  );
}

export function mgsfInvTrackEndedRetiresCapture(): boolean {
  if (mgsfMicFault !== 'gone' && mgsfMicFault !== 'missing') return true;
  const nonRetryCurrentInFlight =
    mgsfInFlight &&
    mgsfStartGen === mgsfCaptureGen &&
    mgsfStartMode !== 'retry' &&
    mgsfStartMode !== 'retry_auto';
  return !mgsfListening && !mgsfPttActive && !nonRetryCurrentInFlight;
}

export function mgsfInvGateBlockedImpliesNoCapture(): boolean {
  return !mgsfGateBlocked() || (!mgsfListening && !mgsfPttActive);
}

export function mgsfInvNoRetryDuringSttFault(): boolean {
  return !mgsfSttFault || !mgsfGateRetry();
}

export function mgsfInvNoStaleCaptureOrIllegalRetry(): boolean {
  return (
    !mgsfStaleCaptureObserved &&
    !mgsfIllegalRetryObserved &&
    !mgsfStaleRecoveryObserved &&
    !mgsfStaleStreamerMutationObserved
  );
}

export function mgsfInvNoWedgedCoordinator(): boolean {
  return mgsfInFlight || !mgsfPendingSuccessor;
}

export function mgsfInvPttImpliesListening(): boolean {
  return !mgsfPttActive || mgsfListening;
}

export function mgsfInvSessionInRange(): boolean {
  return mgsfSession === 1 || mgsfSession === 2;
}
