type SessionPhase =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'armed'
  | 'thinking'
  | 'speaking'
  | 'interrupted'
  | 'error';
type PresentationPhase = 'idle' | 'listening' | 'thinking' | 'speaking' | 'asleep';
type LedMode = 'off' | 'on' | 'blinking' | 'watch';
type MotionMode = 'system_off' | 'system_on' | 'always' | 'never';
type EnergyChannel = 'input' | 'output';
type EndedReason = 'none' | 'finished' | 'error';
type SttFaultKind = 'none' | 'recoverable' | 'fatal';
type BannerSlot = 'none' | 'waking' | 'error';

let session: SessionPhase = 'idle';
let asleep = false;
let motionMode: MotionMode = 'system_off';
let energy: EnergyChannel = 'input';
let inputEndedReason: EndedReason = 'none';
let capDictation = false;

let sttFault: SttFaultKind = 'none';
let sttLoading = false;

function isLivePhase(s: SessionPhase): boolean {
  return s !== 'idle' && s !== 'error';
}

function derivedMotionActive(): boolean {
  return motionMode === 'always' || motionMode === 'system_on';
}

function derivedPresentation(): PresentationPhase {
  if (session === 'idle' && asleep) return 'asleep';
  if (session === 'listening' || session === 'armed' || session === 'interrupted') return 'listening';
  if (session === 'thinking') return 'thinking';
  if (session === 'speaking') return 'speaking';
  return 'idle';
}

function derivedLed(): LedMode {
  if (session === 'listening' || session === 'armed' || session === 'interrupted') return 'on';
  if (session === 'speaking') return 'blinking';
  if (session === 'connecting' || session === 'thinking') return 'watch';
  return 'off';
}

function derivedInputLevel(): number {
  if (derivedMotionActive()) return 0;
  return energy === 'input' ? 1 : 0;
}

function derivedOutputLevel(): number {
  if (derivedMotionActive()) return 0;
  return energy === 'output' ? 1 : 0;
}

function derivedEffectiveLevel(): number {
  const pres = derivedPresentation();
  if (pres === 'listening') return derivedInputLevel();
  if (pres === 'speaking') return derivedOutputLevel();
  return 0;
}

function derivedEndedReason(): EndedReason {
  if (isLivePhase(session)) return 'none';
  if (session === 'error') return 'error';
  return inputEndedReason;
}

function derivedMicRefusal(): boolean {
  return sttFault === 'recoverable';
}

function derivedBannerSlot(): BannerSlot {
  if (session === 'error' || sttFault !== 'none') return 'error';
  if (sttLoading) return 'waking';
  return 'none';
}

function derivedMicCtaEnabled(): boolean {
  if (!capDictation) return false;
  if (session === 'error' || session === 'connecting') return false;
  if (sttFault !== 'none') return false;
  return true;
}

export function onSessionPhase(next: SessionPhase, ended: 'none' | 'finished'): void {
  session = next;
  inputEndedReason = ended;
}

export function onSetAsleep(next: boolean): void {
  asleep = next;
}

export function onSetMotion(mode: MotionMode): void {
  motionMode = mode;
}

export function onSetEnergy(channel: EnergyChannel): void {
  energy = channel;
}

export function onSetDictationCap(enabled: boolean): void {
  capDictation = enabled;
}

export function onChromeSttLoading(sameSession: boolean): void {
  if (!sameSession) {
    sttFault = 'none';
  }
  sttLoading = true;
}

export function onChromeSttReady(sameSession: boolean): void {
  if (sameSession) {
    sttLoading = false;
  }
}

export function onChromeSttError(recoverable: boolean): void {
  sttLoading = false;
  sttFault = recoverable ? 'recoverable' : 'fatal';
}

export function onChromeSttRecovered(sameSession: boolean): void {
  if (sameSession) {
    sttFault = 'none';
  }
}

export function onChromeTranscript(): void {
  sttLoading = false;
  sttFault = 'none';
}

export function onNewSession(sameSession: boolean): void {
  if (!sameSession) {
    sttLoading = false;
    sttFault = 'none';
  }
}

export function onDisconnect(): void {
  sttLoading = false;
  session = 'idle';
  inputEndedReason = 'none';
}

export function noEnabledMicWithRecoverableSttFault(): boolean {
  return !(derivedMicCtaEnabled() && derivedMicRefusal());
}

export function noEnabledMicWithoutDictationOrDuringFaultOrError(): boolean {
  if (!derivedMicCtaEnabled()) return true;
  return capDictation && session !== 'error' && session !== 'connecting' && sttFault === 'none';
}

export function noSimultaneousWakingAndErrorBanners(): boolean {
  const slot = derivedBannerSlot();
  const showError = slot === 'error';
  const showWaking = slot === 'waking';
  if (showError && showWaking) return false;
  if (session === 'error' || sttFault !== 'none') return showError && !showWaking;
  if (sttLoading) return showWaking && !showError;
  return slot === 'none';
}

export function reducedMotionZerosAllEnergy(): boolean {
  if (!derivedMotionActive()) return true;
  return derivedInputLevel() === 0 && derivedOutputLevel() === 0 && derivedEffectiveLevel() === 0;
}

export function errorPhaseIsIdleOffAndEndedError(): boolean {
  if (session !== 'error') return true;
  return (
    derivedPresentation() === 'idle' &&
    derivedLed() === 'off' &&
    derivedEndedReason() === 'error' &&
    derivedEffectiveLevel() === 0
  );
}

export function asleepOnlyWhenIdle(): boolean {
  return (derivedPresentation() === 'asleep') === (session === 'idle' && asleep);
}

export function livePhaseClearsEndedReason(): boolean {
  return !isLivePhase(session) || derivedEndedReason() === 'none';
}

export function ledMatchesPresentationAndPhase(): boolean {
  const pres = derivedPresentation();
  const led = derivedLed();
  if ((led === 'on') !== (pres === 'listening')) return false;
  if ((led === 'blinking') !== (pres === 'speaking')) return false;
  if ((led === 'off') !== !isLivePhase(session)) return false;
  return (led === 'watch') === (session === 'connecting' || session === 'thinking');
}

export function effectiveLevelMatchesActiveChannel(): boolean {
  const pres = derivedPresentation();
  const eff = derivedEffectiveLevel();
  if (pres === 'listening') return eff === derivedInputLevel();
  if (pres === 'speaking') return eff === derivedOutputLevel();
  return eff === 0;
}
