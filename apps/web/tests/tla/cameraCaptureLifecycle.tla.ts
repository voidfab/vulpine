
type CclGen = 0 | 1 | 2 | 3;
type CclListGen = 0 | 1 | 2 | 3;
type CclSlot = 0 | 1 | 2;
type CclState = 'off' | 'starting' | 'live' | 'denied' | 'no-device' | 'phone-only' | 'error';
type CclFiberStage = 'idle' | 'list_init' | 'open_primary' | 'continuity_enum' | 'open_fallback' | 'video_play';
type CclStreamState = 'free' | 'open_local' | 'attached';
type CclDeviceKind = 'none' | 'mac' | 'phone';

let cclDisposed = false;
let cclState: CclState = 'off';
let cclGen: CclGen = 0;
let cclListGen: CclListGen = 0;

let cclActiveStream: CclSlot = 0;
let cclActiveDevice: CclDeviceKind = 'none';
let cclActiveExplicitPhone = false;
let cclTrackListenerBound = false;

let cclStream1: CclStreamState = 'free';
let cclStream2: CclStreamState = 'free';

let cclF1Stage: CclFiberStage = 'idle';
let cclF1Gen: CclGen = 0;
let cclF1Stream: CclSlot = 0;
let cclF1Device: CclDeviceKind = 'none';
let cclF1ExplicitPhone = false;
let cclF1EmptyOpenedId = false;

let cclF2Stage: CclFiberStage = 'idle';
let cclF2Gen: CclGen = 0;
let cclF2Stream: CclSlot = 0;
let cclF2Device: CclDeviceKind = 'none';
let cclF2ExplicitPhone = false;
let cclF2EmptyOpenedId = false;

let cclBgListActive = false;
let cclBgListGen: CclListGen = 0;
let cclBgListCaptureGen: CclGen = 0;

let cclLeakedStreamObserved = false;
let cclUnaskedPhoneLiveObserved = false;
let cclStaleRetireObserved = false;
let cclPostDisposeLiveObserved = false;
let cclDualAttachedObserved = false;

function cclNextGen(g: CclGen): CclGen {
  return g === 0 ? 1 : g === 1 ? 2 : 3;
}

function cclNextListGen(g: CclListGen): CclListGen {
  return g === 0 ? 1 : g === 1 ? 2 : 3;
}

function cclGetStream(slot: CclSlot): CclStreamState {
  if (slot === 1) return cclStream1;
  if (slot === 2) return cclStream2;
  return 'free';
}

function cclSetStream(slot: CclSlot, next: CclStreamState): void {
  if (slot === 1) cclStream1 = next;
  else if (slot === 2) cclStream2 = next;
}

function cclAllocStream(): CclSlot {
  if (cclStream1 === 'free') return 1;
  if (cclStream2 === 'free') return 2;
  return 0;
}

function cclStopStream(slot: CclSlot): void {
  if (slot === 0) return;
  cclSetStream(slot, 'free');
}

function cclGetFiberStage(slot: 1 | 2): CclFiberStage {
  return slot === 1 ? cclF1Stage : cclF2Stage;
}

function cclGetFiberGen(slot: 1 | 2): CclGen {
  return slot === 1 ? cclF1Gen : cclF2Gen;
}

function cclGetFiberStream(slot: 1 | 2): CclSlot {
  return slot === 1 ? cclF1Stream : cclF2Stream;
}

function cclGetFiberDevice(slot: 1 | 2): CclDeviceKind {
  return slot === 1 ? cclF1Device : cclF2Device;
}

function cclGetFiberExplicitPhone(slot: 1 | 2): boolean {
  return slot === 1 ? cclF1ExplicitPhone : cclF2ExplicitPhone;
}

function cclGetFiberEmptyOpenedId(slot: 1 | 2): boolean {
  return slot === 1 ? cclF1EmptyOpenedId : cclF2EmptyOpenedId;
}

function cclClearFiber(slot: 1 | 2): void {
  if (slot === 1) {
    cclF1Stage = 'idle';
    cclF1Gen = 0;
    cclF1Stream = 0;
    cclF1Device = 'none';
    cclF1ExplicitPhone = false;
    cclF1EmptyOpenedId = false;
  } else {
    cclF2Stage = 'idle';
    cclF2Gen = 0;
    cclF2Stream = 0;
    cclF2Device = 'none';
    cclF2ExplicitPhone = false;
    cclF2EmptyOpenedId = false;
  }
}

function cclAllocFiber(): CclSlot {
  if (cclF1Stage === 'idle') return 1;
  if (cclF2Stage === 'idle') return 2;
  return 0;
}

function cclSetFiber(
  slot: 1 | 2,
  stage: CclFiberStage,
  gen: CclGen,
  stream: CclSlot,
  device: CclDeviceKind,
  explicitPhone: boolean,
  emptyOpenedId: boolean,
): void {
  if (slot === 1) {
    cclF1Stage = stage;
    cclF1Gen = gen;
    cclF1Stream = stream;
    cclF1Device = device;
    cclF1ExplicitPhone = explicitPhone;
    cclF1EmptyOpenedId = emptyOpenedId;
  } else {
    cclF2Stage = stage;
    cclF2Gen = gen;
    cclF2Stream = stream;
    cclF2Device = device;
    cclF2ExplicitPhone = explicitPhone;
    cclF2EmptyOpenedId = emptyOpenedId;
  }
}

function cclTeardown(): void {
  cclGen = cclNextGen(cclGen);
  cclTrackListenerBound = false;
  if (cclActiveStream !== 0) {
    cclStopStream(cclActiveStream);
    cclActiveStream = 0;
  }
  cclActiveDevice = 'none';
  cclActiveExplicitPhone = false;
  if (cclState !== 'off') cclState = 'off';
}

function cclAttachAndPlay(slot: 1 | 2, streamSlot: CclSlot, device: CclDeviceKind, explicitPhone: boolean): void {
  if (cclActiveStream !== 0) {
    cclDualAttachedObserved = true;
  }
  cclSetStream(streamSlot, 'attached');
  cclActiveStream = streamSlot;
  cclActiveDevice = device;
  cclActiveExplicitPhone = explicitPhone;
  cclTrackListenerBound = true;
  cclSetFiber(slot, 'video_play', cclGetFiberGen(slot), streamSlot, device, explicitPhone, false);
}

export function cclStart(explicitPhone: boolean): void {
  if (cclDisposed || cclState === 'starting' || cclState === 'live') return;
  if (cclGen >= 3 || cclListGen >= 3) return;
  const slot = cclAllocFiber();
  if (slot === 0) return;
  cclGen = cclNextGen(cclGen);
  cclListGen = cclNextListGen(cclListGen);
  cclState = 'starting';
  cclSetFiber(slot, 'list_init', cclGen, 0, 'none', explicitPhone, false);
}

export function cclRestart(explicitPhone: boolean): void {
  if (cclDisposed || (cclState !== 'starting' && cclState !== 'live')) return;
  if (cclGen >= 2 || cclListGen >= 3) return;
  const slot = cclAllocFiber();
  if (slot === 0) return;
  cclTeardown();
  cclGen = cclNextGen(cclGen);
  cclListGen = cclNextListGen(cclListGen);
  cclState = 'starting';
  cclSetFiber(slot, 'list_init', cclGen, 0, 'none', explicitPhone, false);
}

export function cclFinishListInit(slot: 1 | 2, outcome: 'auto_mac' | 'default' | 'phone_only' | 'picked_phone'): void {
  if (cclGetFiberStage(slot) !== 'list_init') return;
  const gen = cclGetFiberGen(slot);
  const explicitPhone = cclGetFiberExplicitPhone(slot);
  if (gen !== cclGen) {
    cclClearFiber(slot);
    return;
  }
  if (outcome === 'phone_only' && !explicitPhone) {
    cclState = 'phone-only';
    cclClearFiber(slot);
    return;
  }
  const targetDevice: CclDeviceKind =
    outcome === 'auto_mac' ? 'mac' : outcome === 'picked_phone' && explicitPhone ? 'phone' : 'none';
  cclSetFiber(slot, 'open_primary', gen, 0, targetDevice, explicitPhone, false);
}

function cclAcquireOpenStream(slot: 1 | 2, gen: CclGen): CclSlot {
  const streamSlot = cclAllocStream();
  if (streamSlot === 0) return 0;
  cclSetStream(streamSlot, 'open_local');
  if (gen !== cclGen) {
    cclStopStream(streamSlot);
    cclClearFiber(slot);
    return 0;
  }
  return streamSlot;
}

function cclRejectEndedTrack(slot: 1 | 2, streamSlot: CclSlot): void {
  cclStopStream(streamSlot);
  cclState = 'no-device';
  cclClearFiber(slot);
}

export function cclFinishOpenPrimary(
  slot: 1 | 2,
  outcome: 'mac' | 'phone_id' | 'phone_empty_id' | 'ended_track' | 'denied' | 'no_device',
): void {
  if (cclGetFiberStage(slot) !== 'open_primary') return;
  const gen = cclGetFiberGen(slot);
  const targetDevice = cclGetFiberDevice(slot);
  const explicitPhone = cclGetFiberExplicitPhone(slot);

  if (outcome === 'denied' || outcome === 'no_device') {
    if (gen === cclGen) cclState = outcome === 'denied' ? 'denied' : 'no-device';
    cclClearFiber(slot);
    return;
  }

  const streamSlot = cclAcquireOpenStream(slot, gen);
  if (streamSlot === 0) return;

  if (targetDevice === 'none' && (outcome === 'phone_id' || outcome === 'phone_empty_id')) {
    if (cclListGen >= 3) {
      cclStopStream(streamSlot);
      cclState = 'phone-only';
      cclClearFiber(slot);
      return;
    }
    cclListGen = cclNextListGen(cclListGen);
    cclSetFiber(slot, 'continuity_enum', gen, streamSlot, 'phone', explicitPhone, outcome === 'phone_empty_id');
    return;
  }

  if (outcome === 'ended_track') {
    cclRejectEndedTrack(slot, streamSlot);
    return;
  }

  const openedDevice: CclDeviceKind =
    targetDevice === 'mac' ? 'mac' : targetDevice === 'phone' ? 'phone' : outcome === 'mac' ? 'mac' : 'phone';
  cclAttachAndPlay(slot, streamSlot, openedDevice, explicitPhone);
}

export function cclFinishContinuityEnum(
  slot: 1 | 2,
  outcome: 'mac' | 'phone_only' | 'picked_phone_id' | 'empty',
): void {
  if (cclGetFiberStage(slot) !== 'continuity_enum') return;
  const gen = cclGetFiberGen(slot);
  const streamSlot = cclGetFiberStream(slot);
  const explicitPhone = cclGetFiberExplicitPhone(slot);
  const emptyOpenedId = cclGetFiberEmptyOpenedId(slot);

  if (gen !== cclGen) {
    cclStopStream(streamSlot);
    cclClearFiber(slot);
    return;
  }

  if (outcome === 'phone_only' || outcome === 'empty') {
    cclStopStream(streamSlot);
    cclState = 'phone-only';
    cclClearFiber(slot);
    return;
  }

  if (outcome === 'picked_phone_id' && explicitPhone && !emptyOpenedId) {
    cclAttachAndPlay(slot, streamSlot, 'phone', true);
    return;
  }

  cclStopStream(streamSlot);
  const nextDevice: CclDeviceKind = outcome === 'picked_phone_id' && explicitPhone ? 'phone' : 'mac';
  cclSetFiber(slot, 'open_fallback', gen, 0, nextDevice, explicitPhone, false);
}

export function cclFinishOpenFallback(slot: 1 | 2, outcome: 'ok' | 'ended_track' | 'error'): void {
  if (cclGetFiberStage(slot) !== 'open_fallback') return;
  const gen = cclGetFiberGen(slot);
  const device = cclGetFiberDevice(slot);
  const explicitPhone = cclGetFiberExplicitPhone(slot);

  if (outcome === 'error') {
    if (gen === cclGen) cclState = 'error';
    cclClearFiber(slot);
    return;
  }

  const streamSlot = cclAcquireOpenStream(slot, gen);
  if (streamSlot === 0) return;

  if (outcome === 'ended_track') {
    cclRejectEndedTrack(slot, streamSlot);
    return;
  }

  cclAttachAndPlay(slot, streamSlot, device, explicitPhone);
}

export function cclFinishVideoPlay(slot: 1 | 2, trackEndedDuringPlay: boolean): void {
  if (cclGetFiberStage(slot) !== 'video_play') return;
  const gen = cclGetFiberGen(slot);
  cclClearFiber(slot);

  if (gen !== cclGen) return;
  if (trackEndedDuringPlay) {
    if (cclGen < 3) {
      cclTeardown();
    } else {
      cclTrackListenerBound = false;
      if (cclActiveStream !== 0) {
        cclStopStream(cclActiveStream);
        cclActiveStream = 0;
      }
      cclActiveDevice = 'none';
      cclActiveExplicitPhone = false;
      cclState = 'off';
    }
    return;
  }
  if (cclDisposed) {
    cclPostDisposeLiveObserved = true;
    return;
  }
  if (cclActiveDevice === 'phone' && !cclActiveExplicitPhone) {
    cclUnaskedPhoneLiveObserved = true;
  }
  cclState = 'live';
}

export function cclTrackEnded(): void {
  if (!cclTrackListenerBound) return;
  if (cclState !== 'starting' && cclState !== 'live') return;
  if (cclGen >= 3) return;
  cclTeardown();
}

export function cclStartDeviceChange(): void {
  if (cclDisposed || cclBgListActive || cclListGen >= 3) return;
  cclListGen = cclNextListGen(cclListGen);
  cclBgListActive = true;
  cclBgListGen = cclListGen;
  cclBgListCaptureGen = cclGen;
}

export function cclFinishDeviceChange(activeStillPresent: boolean): void {
  if (!cclBgListActive) return;
  const listGen = cclBgListGen;
  const captureGen = cclBgListCaptureGen;
  cclBgListActive = false;
  cclBgListGen = 0;
  cclBgListCaptureGen = 0;

  if (cclDisposed || listGen !== cclListGen) return;
  if (captureGen !== cclGen) return;
  if ((cclState === 'live' || cclState === 'starting') && cclActiveStream !== 0 && !activeStillPresent) {
    if (cclGen >= 3) return;
    if (captureGen !== cclGen) {
      cclStaleRetireObserved = true;
    }
    cclTeardown();
  }
}

export function cclStop(): void {
  if (cclDisposed || cclGen >= 3) return;
  if (cclState === 'off' && cclActiveStream === 0) return;
  cclTeardown();
}

export function cclDispose(): void {
  if (cclDisposed || cclGen >= 3) return;
  cclDisposed = true;
  cclTeardown();
}

export function cclInvNoLeakedStreams(): boolean {
  const s1OwnedLocal = (cclF1Stage === 'continuity_enum' && cclF1Stream === 1) || (cclF2Stage === 'continuity_enum' && cclF2Stream === 1);
  const s2OwnedLocal = (cclF1Stage === 'continuity_enum' && cclF1Stream === 2) || (cclF2Stage === 'continuity_enum' && cclF2Stream === 2);
  const s1Ok =
    cclStream1 === 'free' ||
    (cclStream1 === 'open_local' && s1OwnedLocal) ||
    (cclStream1 === 'attached' && cclActiveStream === 1 && (cclState === 'starting' || cclState === 'live'));
  const s2Ok =
    cclStream2 === 'free' ||
    (cclStream2 === 'open_local' && s2OwnedLocal) ||
    (cclStream2 === 'attached' && cclActiveStream === 2 && (cclState === 'starting' || cclState === 'live'));
  return !cclLeakedStreamObserved && s1Ok && s2Ok;
}

export function cclInvNoStuckStartingOrLive(): boolean {
  const currentFiberActive =
    (cclF1Stage !== 'idle' && cclF1Gen === cclGen) || (cclF2Stage !== 'idle' && cclF2Gen === cclGen);
  if (cclState === 'starting') return currentFiberActive && !cclDisposed;
  if (cclState === 'live') return cclActiveStream !== 0 && cclTrackListenerBound && !cclDisposed && cclGetStream(cclActiveStream) === 'attached';
  return cclActiveStream === 0 && !cclTrackListenerBound;
}

export function cclInvNoUnaskedContinuityPhoneLive(): boolean {
  return !cclUnaskedPhoneLiveObserved && !(cclState === 'live' && cclActiveDevice === 'phone' && !cclActiveExplicitPhone);
}

export function cclInvDisposedNeverLive(): boolean {
  return !cclPostDisposeLiveObserved && (!cclDisposed || (cclState === 'off' && cclActiveStream === 0 && !cclTrackListenerBound));
}

export function cclInvSingleAttachedStream(): boolean {
  return !cclDualAttachedObserved && !(cclStream1 === 'attached' && cclStream2 === 'attached') && !cclStaleRetireObserved;
}
