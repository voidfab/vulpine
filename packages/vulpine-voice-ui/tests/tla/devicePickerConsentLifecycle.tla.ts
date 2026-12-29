type DpRowHealth = 'absent' | 'live' | 'ended' | 'stale';
type DpDeviceSlot = 'none' | 'mic1' | 'mic2';
type DpPermission = 'notAsked' | 'denied' | 'granted';
type DpTrackState = 'none' | 'live' | 'ended';
type DpLifecyclePhase =
  | 'uninitialized'
  | 'probing'
  | 'denied'
  | 'unavailable'
  | 'stale'
  | 'off'
  | 'on';

let dpPermission: DpPermission = 'notAsked';
let dpProbing = false;
let dpHidden = false;
let dpMic1: DpRowHealth = 'absent';
let dpMic2: DpRowHealth = 'absent';
let dpDraftSelected: DpDeviceSlot = 'none';
let dpSelected: DpDeviceSlot = 'none';
let dpTrackReadyState: DpTrackState = 'none';
let dpCaptureActive = false;

let dpConsent = false;
let dpConsentPending = false;
let dpStopped = false;
let dpStopAcked = false;

function dpRowHealth(slot: DpDeviceSlot): DpRowHealth {
  if (slot === 'mic1') return dpMic1;
  if (slot === 'mic2') return dpMic2;
  return 'absent';
}

function dpHasAnyDevice(): boolean {
  return dpMic1 !== 'absent' || dpMic2 !== 'absent';
}

function dpRowSelectable(slot: DpDeviceSlot): boolean {
  return slot === 'none' || dpRowHealth(slot) === 'live';
}

function dpIdentityStale(): boolean {
  if (dpTrackReadyState === 'ended') return true;
  if (dpSelected === 'none') return false;
  return dpRowHealth(dpSelected) !== 'live';
}

function dpComputePhase(): DpLifecyclePhase {
  if (dpProbing) return 'probing';
  if (dpPermission === 'denied') return 'denied';
  if (dpIdentityStale()) return 'stale';
  if (dpPermission === 'granted' && !dpHasAnyDevice()) return 'unavailable';
  if (dpPermission !== 'granted') return 'uninitialized';
  return dpCaptureActive ? 'on' : 'off';
}

function dpComputeInteractive(): boolean {
  const phase = dpComputePhase();
  return phase === 'off' || phase === 'on';
}

function dpComputeRetire(): boolean {
  return dpHidden || dpIdentityStale();
}

function dpComputeConsentEnabled(): boolean {
  return dpConsent && !dpConsentPending && !dpStopped && !dpStopAcked;
}

function dpComputeTeardownConfirmed(): boolean {
  return dpStopped && dpStopAcked;
}

export function dpProbeStart(): void {
  dpProbing = true;
  dpCaptureActive = false;
}

export function dpProbeResolve(perm: 'denied' | 'granted', mic1: DpRowHealth, mic2: DpRowHealth): void {
  if (!dpProbing) return;
  dpProbing = false;
  dpPermission = perm;
  dpMic1 = mic1;
  dpMic2 = mic2;
  dpCaptureActive = false;
}

export function dpPickDraft(target: DpDeviceSlot): void {
  if (!dpRowSelectable(target)) return;
  dpDraftSelected = target;
}

export function dpConfirmPicker(): void {
  if (!dpRowSelectable(dpDraftSelected)) return;
  dpSelected = dpDraftSelected;
  dpTrackReadyState = 'none';
  dpCaptureActive = false;
}

export function dpCancelPicker(): void {
  dpDraftSelected = dpSelected;
}

export function dpRequestConsent(): void {
  if (dpStopped && !dpStopAcked) return;
  dpConsentPending = true;
  dpStopped = false;
  dpStopAcked = false;
  dpCaptureActive = false;
}

export function dpResolveConsent(granted: boolean): void {
  if (!dpConsentPending) return;
  dpConsentPending = false;
  dpConsent = granted;
  if (!granted) {
    dpCaptureActive = false;
  }
}

export function dpRequestStop(): void {
  dpStopped = true;
  dpStopAcked = false;
  dpConsent = false;
  dpConsentPending = false;
  dpCaptureActive = false;
}

export function dpAckStop(): void {
  if (!dpStopped) return;
  dpStopAcked = true;
  dpCaptureActive = false;
}

export function dpToggleCapture(enable: boolean): void {
  if (!enable) {
    dpCaptureActive = false;
    return;
  }
  if (!dpComputeConsentEnabled()) return;
  if (dpHidden || dpSelected === 'none') return;
  if (!dpComputeInteractive()) return;
  dpTrackReadyState = 'live';
  dpCaptureActive = true;
}

export function dpMutateRowHealth(which: 'mic1' | 'mic2', next: 'ended' | 'stale' | 'absent'): void {
  if (which === 'mic1') {
    if (dpMic1 === 'absent') return;
    dpMic1 = next;
  } else {
    if (dpMic2 === 'absent') return;
    dpMic2 = next;
  }
  if (dpSelected === which) {
    dpCaptureActive = false;
  }
}

export function dpTrackEnded(): void {
  if (dpTrackReadyState !== 'live') return;
  dpTrackReadyState = 'ended';
  dpCaptureActive = false;
}

export function dpSetHidden(nextHidden: boolean): void {
  dpHidden = nextHidden;
  if (nextHidden) {
    dpCaptureActive = false;
  }
}

export function dpRetireSelected(): void {
  if (!dpIdentityStale() && !dpHidden) return;
  if (dpIdentityStale()) {
    dpSelected = 'none';
    dpDraftSelected = 'none';
    dpTrackReadyState = 'none';
  }
  dpCaptureActive = false;
}

export function dpInvNeverCaptureWithStaleOrEndedDevice(): boolean {
  if (!dpCaptureActive) return true;
  return (
    dpSelected !== 'none' &&
    dpRowHealth(dpSelected) === 'live' &&
    dpTrackReadyState !== 'ended' &&
    dpComputePhase() === 'on'
  );
}

export function dpInvNeverCaptureWithoutValidConsent(): boolean {
  if (!dpCaptureActive) return true;
  return dpComputeConsentEnabled();
}

export function dpInvConsentPendingOrStoppedDisablesTrack(): boolean {
  if (!dpConsentPending && !dpStopped && !dpStopAcked && dpConsent) return true;
  return !dpComputeConsentEnabled() && !dpCaptureActive;
}

export function dpInvTeardownConfirmedRequiresStoppedAndAcked(): boolean {
  const confirmed = dpComputeTeardownConfirmed();
  if (confirmed !== (dpStopped && dpStopAcked)) return false;
  return !confirmed || !dpComputeConsentEnabled();
}

export function dpInvSelectedRowEndedRetiresAndDisablesInteractive(): boolean {
  if (dpSelected === 'none' || dpRowHealth(dpSelected) === 'live') return true;
  return dpIdentityStale() && dpComputeRetire() && !dpComputeInteractive() && !dpCaptureActive;
}

export function dpInvDraftStaleOrEndedIsNotConfirmable(): boolean {
  if (dpDraftSelected === 'none' || dpRowHealth(dpDraftSelected) === 'live') return true;
  return !dpRowSelectable(dpDraftSelected);
}

export function dpInvDeniedOrProbingNeverInteractiveOrCapturing(): boolean {
  if (!dpProbing && dpPermission !== 'denied') return true;
  return !dpComputeInteractive() && !dpCaptureActive;
}

export function dpInvHiddenAlwaysMarksRetireAndStopsCapture(): boolean {
  return !dpHidden || (dpComputeRetire() && !dpCaptureActive);
}
