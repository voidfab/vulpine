type MtdEpoch = 0 | 1 | 2 | 3;
type MtdGen = 0 | 1 | 2 | 3;
type MtdLink = 'init' | 'mounting' | 'connected' | 'disconnected' | 'rebinding' | 'unmounted';
type MtdPerm = 'pending' | 'granted' | 'denied';
type MtdFault = 'none' | 'gone' | 'blocked';
type MtdWatcherOps = 0 | 1 | 2;

const MTD_MAX_MONO = 4;
const MTD_MOUNT_DELAY = 1;
const MTD_DRAIN_DELAY = 2;

let mtdLink: MtdLink = 'init';
let mtdDisposed = false;
let mtdAutoMic = true;
let mtdHeldByRefusal = false;
let mtdSwitchingCharacter = false;
let mtdAutoResumeAfterSwitch = false;

let mtdListening = false;
let mtdInFlight = false;
let mtdInFlightGen: MtdGen = 0;
let mtdInFlightAuto = false;
let mtdPendingSuccessor = false;

let mtdEpoch: MtdEpoch = 0;
let mtdCaptureGen: MtdGen = 0;

let mtdMono = 0;
let mtdNotBefore = -1;

let mtdMountTimerArmed = false;
let mtdMountTimerEpoch: MtdEpoch = 0;
let mtdMountTimerRem = 0;

let mtdResumeTimerArmed = false;
let mtdResumeTimerEpoch: MtdEpoch = 0;
let mtdResumeTimerRem = 0;

let mtdMicrotaskPending = false;
let mtdMicrotaskEpoch: MtdEpoch = 0;

let mtdStartedBeforeDrainObserved = false;
let mtdStartedDuringCharSwitchObserved = false;
let mtdStartedAfterDisposeObserved = false;
let mtdStaleTimerFiredObserved = false;

let mtdPerm: MtdPerm = 'pending';
let mtdMicFault: MtdFault = 'none';
let mtdWatcherOps: MtdWatcherOps = 0;
let mtdRefreshInFlight = false;
let mtdRefreshGenStale = false;
let mtdRefreshSnapPresent = false;
let mtdRefreshStalePending = false;
let mtdPendingFaultGone = false;
let mtdWatcherAfterDisposeObserved = false;
let mtdStaleRefreshAppliedObserved = false;
let mtdFailedEnumRetiredObserved = false;
let mtdDeniedCaptureObserved = false;

function mtdNextGen(g: MtdGen): MtdGen {
  return g === 0 ? 1 : g === 1 ? 2 : 3;
}

function mtdClearMountTimer(): void {
  mtdMountTimerArmed = false;
  mtdMountTimerEpoch = 0;
  mtdMountTimerRem = 0;
}

function mtdClearResumeTimer(): void {
  mtdResumeTimerArmed = false;
  mtdResumeTimerEpoch = 0;
  mtdResumeTimerRem = 0;
}

function mtdCancelAllTimers(): void {
  mtdClearMountTimer();
  mtdClearResumeTimer();
}

function mtdCancelSuccessor(): boolean {
  if (mtdEpoch >= 3) return false;
  mtdPendingSuccessor = false;
  mtdEpoch = mtdNextGen(mtdEpoch);
  return true;
}

function mtdBumpCaptureGen(): boolean {
  if (mtdCaptureGen >= 3) return false;
  mtdCaptureGen = mtdNextGen(mtdCaptureGen);
  if (mtdRefreshInFlight) mtdRefreshGenStale = true;
  return true;
}

function mtdScheduleMount(): void {
  if (mtdDisposed) return;
  mtdClearResumeTimer();
  mtdMountTimerArmed = true;
  mtdMountTimerEpoch = mtdEpoch;
  mtdMountTimerRem = MTD_MOUNT_DELAY;
}

function mtdScheduleResumeUntil(): boolean {
  if (mtdDisposed) {
    mtdCancelAllTimers();
    return false;
  }
  mtdClearMountTimer();
  if (mtdNotBefore < 0 || mtdMono >= mtdNotBefore) {
    mtdClearResumeTimer();
    return false;
  }
  const rem = mtdNotBefore - mtdMono;
  mtdResumeTimerArmed = true;
  mtdResumeTimerEpoch = mtdEpoch;
  mtdResumeTimerRem = rem > MTD_DRAIN_DELAY ? MTD_DRAIN_DELAY : rem;
  return true;
}

function mtdBeginStart(isAuto: boolean): void {
  if (mtdDisposed || mtdLink === 'unmounted') {
    mtdStartedAfterDisposeObserved = true;
    return;
  }
  if (mtdHeldByRefusal || mtdMicFault !== 'none' || mtdListening || mtdInFlight) return;
  mtdInFlight = true;
  mtdInFlightGen = mtdCaptureGen;
  mtdInFlightAuto = isAuto;
}

function mtdAutoStartListening(): void {
  if (mtdDisposed || mtdLink === 'unmounted') {
    mtdStartedAfterDisposeObserved = true;
    return;
  }
  if (mtdHeldByRefusal || mtdMicFault !== 'none' || !mtdAutoMic || mtdListening) return;
  if (mtdInFlight) {
    mtdPendingSuccessor = true;
    return;
  }
  if (mtdScheduleResumeUntil()) return;
  if (mtdSwitchingCharacter) {
    mtdStartedDuringCharSwitchObserved = true;
    return;
  }
  mtdBeginStart(true);
}

function mtdDrainTarget(): number {
  const target = mtdMono + MTD_DRAIN_DELAY;
  return target > MTD_MAX_MONO ? MTD_MAX_MONO : target;
}

export function mtdMount(): void {
  if (mtdDisposed || mtdLink !== 'init') return;
  mtdLink = 'mounting';
  mtdScheduleMount();
}

export function mtdReady(): void {
  if (mtdDisposed || (mtdLink !== 'mounting' && mtdLink !== 'disconnected')) return;
  mtdLink = 'connected';
  mtdHeldByRefusal = false;
  mtdSwitchingCharacter = false;
  mtdAutoResumeAfterSwitch = false;
  mtdAutoStartListening();
}

export function mtdAudioReset(): void {
  if (mtdDisposed || mtdLink !== 'connected') return;
  if (!mtdBumpCaptureGen()) return;
  const resumeListening = mtdListening || mtdInFlight;
  mtdListening = false;
  mtdNotBefore = mtdDrainTarget();
  if (resumeListening && !mtdSwitchingCharacter) mtdAutoStartListening();
}

export function mtdNewCall(): void {
  if (mtdDisposed || mtdLink !== 'connected') return;
  if (!mtdBumpCaptureGen()) return;
  mtdListening = false;
  mtdNotBefore = mtdDrainTarget();
  if (mtdAutoMic && !mtdSwitchingCharacter) mtdAutoStartListening();
}

export function mtdSwitchModel(): void {
  if (mtdDisposed || mtdLink !== 'connected') return;
  if (!mtdBumpCaptureGen()) return;
  const resumeListening = mtdListening || mtdInFlight;
  mtdListening = false;
  mtdNotBefore = mtdDrainTarget();
  if (resumeListening && !mtdSwitchingCharacter) mtdAutoStartListening();
}

export function mtdSwitchCharacter(): void {
  if (mtdDisposed || mtdLink !== 'connected') return;
  if (mtdCaptureGen >= 3 || mtdEpoch >= 3) return;
  mtdAutoResumeAfterSwitch = mtdListening || mtdAutoMic;
  mtdSwitchingCharacter = true;
  mtdCancelSuccessor();
  mtdCancelAllTimers();
  mtdListening = false;
  mtdBumpCaptureGen();
  mtdNotBefore = mtdDrainTarget();
}

export function mtdCharacterSwitched(): void {
  if (mtdDisposed || mtdLink !== 'connected' || !mtdSwitchingCharacter) return;
  mtdSwitchingCharacter = false;
  if (mtdAutoResumeAfterSwitch) {
    mtdAutoResumeAfterSwitch = false;
    mtdAutoStartListening();
  }
}

export function mtdManualStart(): void {
  if (mtdDisposed || mtdLink !== 'connected' || mtdSwitchingCharacter || mtdHeldByRefusal || mtdMicFault !== 'none') return;
  if (mtdListening || mtdInFlight) return;
  mtdBeginStart(false);
}

export function mtdSettleStart(ok: boolean): void {
  if (!mtdInFlight) return;
  const gen = mtdInFlightGen;
  const isAuto = mtdInFlightAuto;
  mtdInFlight = false;
  mtdInFlightAuto = false;
  const hadSuccessor = mtdPendingSuccessor;
  mtdPendingSuccessor = false;

  if (ok && gen === mtdCaptureGen) {
    if (mtdScheduleResumeUntil()) {
      if (mtdBumpCaptureGen()) {
        mtdListening = false;
      }
    } else {
      if (mtdDisposed || mtdLink === 'unmounted') {
        mtdStartedAfterDisposeObserved = true;
      } else if (mtdPerm === 'denied') {
        mtdDeniedCaptureObserved = true;
      } else if (mtdNotBefore >= 0 && mtdMono < mtdNotBefore) {
        mtdStartedBeforeDrainObserved = true;
      } else if (isAuto && mtdSwitchingCharacter) {
        mtdStartedDuringCharSwitchObserved = true;
      } else {
        mtdListening = true;
      }
    }
  }

  if (hadSuccessor) {
    mtdMicrotaskPending = true;
    mtdMicrotaskEpoch = mtdEpoch;
  }
}

export function mtdFireMicrotask(): void {
  if (!mtdMicrotaskPending) return;
  const epoch = mtdMicrotaskEpoch;
  mtdMicrotaskPending = false;
  mtdMicrotaskEpoch = 0;
  if (epoch !== mtdEpoch) return;
  if (mtdDisposed || mtdLink === 'unmounted' || mtdLink === 'disconnected' || mtdLink === 'rebinding') {
    mtdStaleTimerFiredObserved = true;
    return;
  }
  mtdAutoStartListening();
}

export function mtdFireMountTimer(): void {
  if (!mtdMountTimerArmed || mtdMountTimerRem > 0) return;
  const epoch = mtdMountTimerEpoch;
  mtdClearMountTimer();
  if (mtdDisposed) {
    mtdStartedAfterDisposeObserved = true;
    return;
  }
  if (epoch !== mtdEpoch) return;
  if (mtdLink === 'disconnected' || mtdLink === 'rebinding' || mtdLink === 'unmounted') {
    mtdStaleTimerFiredObserved = true;
    return;
  }
  mtdAutoStartListening();
}

export function mtdFireResumeTimer(): void {
  if (!mtdResumeTimerArmed || mtdResumeTimerRem > 0) return;
  const epoch = mtdResumeTimerEpoch;
  mtdClearResumeTimer();
  if (mtdDisposed) {
    mtdStartedAfterDisposeObserved = true;
    return;
  }
  if (epoch !== mtdEpoch) return;
  if (mtdLink === 'disconnected' || mtdLink === 'rebinding' || mtdLink === 'unmounted') {
    mtdStaleTimerFiredObserved = true;
    return;
  }
  mtdAutoStartListening();
}

export function mtdCancelGate(refusal: boolean): void {
  if (mtdDisposed || mtdLink === 'init' || mtdLink === 'unmounted') return;
  if (mtdCaptureGen >= 3 || mtdEpoch >= 3) return;
  if (refusal) mtdHeldByRefusal = true;
  else mtdAutoMic = !mtdAutoMic;
  mtdCancelSuccessor();
  mtdCancelAllTimers();
  mtdListening = false;
  mtdBumpCaptureGen();
}

export function mtdDisconnect(): void {
  if (mtdDisposed || mtdLink === 'init' || mtdLink === 'unmounted' || mtdLink === 'disconnected') return;
  if (mtdCaptureGen >= 3 || mtdEpoch >= 3) return;
  mtdLink = 'disconnected';
  mtdSwitchingCharacter = false;
  mtdAutoResumeAfterSwitch = false;
  mtdCancelSuccessor();
  mtdCancelAllTimers();
  mtdListening = false;
  mtdBumpCaptureGen();
  mtdNotBefore = mtdDrainTarget();
}

export function mtdBeginRebind(): void {
  if (mtdDisposed || mtdLink === 'init' || mtdLink === 'unmounted' || mtdLink === 'rebinding') return;
  if (mtdCaptureGen >= 3 || mtdEpoch >= 3) return;
  mtdLink = 'rebinding';
  mtdHeldByRefusal = false;
  mtdSwitchingCharacter = false;
  mtdAutoResumeAfterSwitch = false;
  mtdCancelSuccessor();
  mtdCancelAllTimers();
  mtdListening = false;
  mtdBumpCaptureGen();
}

export function mtdFinishRebind(): void {
  if (mtdDisposed || mtdLink !== 'rebinding') return;
  if (mtdCaptureGen >= 3 || mtdEpoch >= 3) return;
  mtdHeldByRefusal = false;
  mtdSwitchingCharacter = false;
  mtdAutoResumeAfterSwitch = false;
  mtdCancelAllTimers();
  mtdCancelSuccessor();
  mtdBumpCaptureGen();
  mtdLink = 'mounting';
  mtdScheduleMount();
}

function mtdTakeWatcherOp(): boolean {
  if (mtdWatcherOps >= 2) return false;
  mtdWatcherOps = mtdWatcherOps === 0 ? 1 : 2;
  return true;
}

export function mtdDeviceChange(present: boolean): void {
  if (mtdDisposed || (mtdLink !== 'mounting' && mtdLink !== 'connected')) return;
  if (!mtdTakeWatcherOp()) return;
  const hadSameGenPendingGone = mtdRefreshInFlight && !mtdRefreshGenStale && mtdPendingFaultGone;
  const previousFault = mtdMicFault;
  if (mtdMicFault === 'gone') {
    mtdMicFault = mtdPerm === 'denied' ? 'blocked' : 'none';
  }
  if (mtdRefreshInFlight) {
    mtdRefreshStalePending = true;
  }
  mtdRefreshInFlight = true;
  mtdRefreshGenStale = false;
  mtdRefreshSnapPresent = present;
  mtdPendingFaultGone = hadSameGenPendingGone || previousFault === 'gone';
}

export function mtdResolveLatestRefresh(ok: boolean): void {
  if (!mtdRefreshInFlight) return;
  const genStale = mtdRefreshGenStale;
  const snapPresent = mtdRefreshSnapPresent;
  const wasGone = mtdPendingFaultGone;
  mtdRefreshInFlight = false;
  mtdRefreshGenStale = false;
  mtdRefreshSnapPresent = false;
  mtdPendingFaultGone = false;

  if (mtdDisposed || mtdLink === 'unmounted') {
    return;
  }
  if (!ok) {
    return;
  }
  if (genStale) {
    return;
  }
  const active = mtdListening || mtdInFlight;
  if (!snapPresent && active) {
    if (mtdCaptureGen >= 3 || mtdEpoch >= 3) return;
    mtdCancelSuccessor();
    mtdCancelAllTimers();
    mtdListening = false;
    mtdBumpCaptureGen();
    mtdMicFault = mtdPerm === 'denied' ? 'blocked' : 'gone';
  } else if (!snapPresent && !active && wasGone) {
    mtdMicFault = mtdPerm === 'denied' ? 'blocked' : 'gone';
  }
}

export function mtdResolveStaleRefresh(): void {
  if (!mtdRefreshStalePending) return;
  mtdRefreshStalePending = false;
}

export function mtdChooseMic(): void {
  if (mtdDisposed || mtdLink !== 'connected') return;
  if (mtdCaptureGen >= 3 || mtdEpoch >= 3 || mtdWatcherOps >= 2) return;
  mtdTakeWatcherOp();
  const wasLive = mtdListening || mtdInFlight;
  mtdMicFault = mtdPerm === 'denied' ? 'blocked' : 'none';
  mtdPendingFaultGone = false;
  mtdCancelSuccessor();
  mtdCancelAllTimers();
  mtdListening = false;
  mtdBumpCaptureGen();
  if (wasLive && !mtdSwitchingCharacter) mtdAutoStartListening();
}

export function mtdPermissionEvent(denied: boolean): void {
  if (mtdLink === 'init') return;
  if (mtdDisposed || mtdLink === 'unmounted') {
    if (mtdPerm !== 'pending') return;
    return;
  }
  if (mtdWatcherOps >= 2) return;
  if (denied) {
    if (mtdPerm === 'denied') return;
    if (mtdCaptureGen >= 3 || mtdEpoch >= 3) return;
    mtdTakeWatcherOp();
    mtdPerm = 'denied';
    mtdMicFault = 'blocked';
    mtdPendingFaultGone = false;
    mtdCancelSuccessor();
    mtdCancelAllTimers();
    mtdListening = false;
    mtdBumpCaptureGen();
    return;
  }
  if (mtdPerm === 'granted') return;
  mtdTakeWatcherOp();
  mtdPerm = 'granted';
  if (mtdMicFault === 'blocked') mtdMicFault = 'none';
}

export function mtdUnmount(): void {
  if (mtdDisposed) return;
  if (mtdCaptureGen >= 3 || mtdEpoch >= 3) return;
  mtdDisposed = true;
  mtdLink = 'unmounted';
  mtdSwitchingCharacter = false;
  mtdAutoResumeAfterSwitch = false;
  mtdPendingFaultGone = false;
  mtdCancelAllTimers();
  mtdCancelSuccessor();
  mtdBumpCaptureGen();
  mtdListening = false;
}

export function mtdTick(): void {
  if (mtdDisposed) return;
  if (mtdMono < MTD_MAX_MONO) mtdMono += 1;
  if (mtdMountTimerArmed && mtdMountTimerRem > 0) mtdMountTimerRem -= 1;
  if (mtdResumeTimerArmed && mtdResumeTimerRem > 0) mtdResumeTimerRem -= 1;
}

export function mtdReset(): void {
  mtdLink = 'init';
  mtdDisposed = false;
  mtdAutoMic = true;
  mtdHeldByRefusal = false;
  mtdSwitchingCharacter = false;
  mtdAutoResumeAfterSwitch = false;
  mtdListening = false;
  mtdInFlight = false;
  mtdInFlightGen = 0;
  mtdInFlightAuto = false;
  mtdPendingSuccessor = false;
  mtdEpoch = 0;
  mtdCaptureGen = 0;
  mtdMono = 0;
  mtdNotBefore = -1;
  mtdClearMountTimer();
  mtdClearResumeTimer();
  mtdMicrotaskPending = false;
  mtdMicrotaskEpoch = 0;
  mtdStartedBeforeDrainObserved = false;
  mtdStartedDuringCharSwitchObserved = false;
  mtdStartedAfterDisposeObserved = false;
  mtdStaleTimerFiredObserved = false;
  mtdPerm = 'pending';
  mtdMicFault = 'none';
  mtdWatcherOps = 0;
  mtdRefreshInFlight = false;
  mtdRefreshGenStale = false;
  mtdRefreshSnapPresent = false;
  mtdRefreshStalePending = false;
  mtdPendingFaultGone = false;
  mtdWatcherAfterDisposeObserved = false;
  mtdStaleRefreshAppliedObserved = false;
  mtdFailedEnumRetiredObserved = false;
  mtdDeniedCaptureObserved = false;
}

export function mtdInvAtMostOneTimerArmed(): boolean {
  return !(mtdMountTimerArmed && mtdResumeTimerArmed);
}

export function mtdInvNoTimerWhenInactiveOrSwitching(): boolean {
  if (
    mtdDisposed ||
    mtdLink === 'disconnected' ||
    mtdLink === 'rebinding' ||
    mtdLink === 'unmounted' ||
    mtdSwitchingCharacter ||
    mtdHeldByRefusal
  ) {
    return !mtdMountTimerArmed && !mtdResumeTimerArmed;
  }
  return true;
}

export function mtdInvNoPrematureStartOrLeak(): boolean {
  return (
    !mtdStartedBeforeDrainObserved &&
    !mtdStartedDuringCharSwitchObserved &&
    !mtdStartedAfterDisposeObserved &&
    !mtdStaleTimerFiredObserved
  );
}

export function mtdInvArmedTimerEpochAndBounds(): boolean {
  if (mtdMountTimerArmed) {
    if (mtdDisposed || mtdMountTimerEpoch !== mtdEpoch || mtdMountTimerRem < 0 || mtdMountTimerRem > MTD_MOUNT_DELAY) {
      return false;
    }
  }
  if (mtdResumeTimerArmed) {
    if (mtdDisposed || mtdResumeTimerEpoch !== mtdEpoch || mtdResumeTimerRem < 0 || mtdResumeTimerRem > MTD_DRAIN_DELAY) {
      return false;
    }
  }
  return true;
}

export function mtdInvWatcherAndPermissionSafe(): boolean {
  if (
    mtdWatcherAfterDisposeObserved ||
    mtdStaleRefreshAppliedObserved ||
    mtdFailedEnumRetiredObserved ||
    mtdDeniedCaptureObserved
  ) {
    return false;
  }
  if (!mtdDisposed && mtdPerm === 'denied') {
    if (mtdListening || mtdMicFault !== 'blocked') return false;
  }
  if (mtdDisposed) {
    if (mtdListening || mtdPendingFaultGone || mtdMountTimerArmed || mtdResumeTimerArmed) return false;
  }
  if (!mtdRefreshInFlight && (mtdRefreshGenStale || mtdRefreshSnapPresent || mtdPendingFaultGone)) {
    return false;
  }
  return true;
}

export function mtdInvCaptureAndSuccessorConsistent(): boolean {
  if (!mtdInFlight && mtdPendingSuccessor) return false;
  if (mtdListening) {
    if (
      mtdDisposed ||
      mtdLink === 'disconnected' ||
      mtdLink === 'rebinding' ||
      mtdLink === 'unmounted' ||
      mtdSwitchingCharacter ||
      mtdHeldByRefusal ||
      mtdPerm === 'denied'
    ) {
      return false;
    }
    if (mtdNotBefore >= 0 && mtdMono < mtdNotBefore) return false;
  }
  return true;
}
