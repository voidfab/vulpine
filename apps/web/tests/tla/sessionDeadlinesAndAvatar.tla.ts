type SdaAvatarTone = 'none' | 'waiting' | 'routed' | 'refused' | 'quiet';
type SdaChallengeMode = 'valid' | 'past' | 'invalid';
type SdaChallengeKind = 'focus' | 'cmd';
type SdaAvatarAnswerKind = 'routed' | 'refused' | 'forwarded_quiet';

const SDA_MAX_WALL = 4;
const SDA_MAX_MONO = 4;
const SDA_MAX_CHUNK = 2;
const SDA_DELAY = 2;
const SDA_AVATAR_TTL = 2;
const SDA_MAX_ROLLBACKS = 1;

let sdaConnected = false;
let sdaDisposed = false;
let sdaPendingRebind = false;
let sdaWall = 2;
let sdaMono = 0;
let sdaRollbacks = 0;

let sdaLinkAttempt = 0;
let sdaLinkScheduledAt = -1;
let sdaLinkBaseMs = -1;
let sdaLinkAnchorMono = 0;
let sdaLinkWallSample = 2;
let sdaLinkPrevEffective = -1;
let sdaLinkMonotonicViolated = false;

let sdaFocusOpen = false;
let sdaFocusExpiry = -1;
let sdaFocusTimerArmed = false;
let sdaFocusTimerRem = 0;

let sdaCmdOpen = false;
let sdaCmdExpiry = -1;
let sdaCmdTimerArmed = false;
let sdaCmdTimerRem = 0;

let sdaAvatarTone: SdaAvatarTone = 'none';
let sdaAvatarPending = false;
let sdaAvatarSeq = 0;
let sdaAvatarTimerArmed = false;
let sdaAvatarTimerSeq = 0;
let sdaAvatarTimerRem = 0;

function sdaFlip(bit: number): number {
  return bit === 0 ? 1 : 0;
}

function sdaBoundedDelay(expiry: number, now: number): number {
  if (expiry < 0 || expiry <= now) return 0;
  const rem = expiry - now;
  return rem > SDA_MAX_CHUNK ? SDA_MAX_CHUNK : rem;
}

function sdaEffectiveLinkClock(): number {
  if (sdaLinkBaseMs < 0) return sdaLinkWallSample;
  const elapsed = sdaMono > sdaLinkAnchorMono ? sdaMono - sdaLinkAnchorMono : 0;
  const projected = sdaLinkBaseMs + elapsed;
  return projected > sdaLinkWallSample ? projected : sdaLinkWallSample;
}

function sdaCheckLinkMonotonic(): void {
  if (sdaLinkAttempt <= 0 || sdaLinkBaseMs < 0) return;
  const elapsed = sdaMono > sdaLinkAnchorMono ? sdaMono - sdaLinkAnchorMono : 0;
  const projected = sdaLinkBaseMs + elapsed;
  const eff = projected > sdaLinkWallSample ? projected : sdaLinkWallSample;
  if (eff > projected) {
    sdaLinkBaseMs = eff;
    sdaLinkAnchorMono = sdaMono;
  }
  if (sdaLinkPrevEffective >= 0 && eff < sdaLinkPrevEffective) {
    sdaLinkMonotonicViolated = true;
  }
  sdaLinkPrevEffective = eff;
}

function sdaClearLink(): void {
  sdaLinkAttempt = 0;
  sdaLinkScheduledAt = -1;
  sdaLinkBaseMs = -1;
  sdaLinkAnchorMono = sdaMono;
  sdaLinkWallSample = sdaWall;
  sdaLinkPrevEffective = -1;
}

function sdaClearFocus(): void {
  sdaFocusOpen = false;
  sdaFocusExpiry = -1;
  sdaFocusTimerArmed = false;
  sdaFocusTimerRem = 0;
}

function sdaClearCmd(): void {
  sdaCmdOpen = false;
  sdaCmdExpiry = -1;
  sdaCmdTimerArmed = false;
  sdaCmdTimerRem = 0;
}

function sdaSettleAvatar(tone: SdaAvatarTone): void {
  sdaAvatarTimerArmed = false;
  sdaAvatarTimerSeq = 0;
  sdaAvatarTimerRem = 0;
  sdaAvatarSeq = sdaFlip(sdaAvatarSeq);
  sdaAvatarPending = false;
  sdaAvatarTone = tone;
}

function sdaRetirePendingAvatar(): void {
  if (sdaAvatarPending) {
    sdaSettleAvatar('refused');
  }
}

function sdaSyncFocus(expiry: number): void {
  if (sdaDisposed || expiry < 0) {
    sdaClearFocus();
    return;
  }
  const delay = sdaBoundedDelay(expiry, sdaWall);
  if (delay === 0) {
    sdaClearFocus();
    return;
  }
  if (sdaFocusTimerArmed && sdaFocusExpiry === expiry) {
    sdaFocusOpen = true;
    return;
  }
  sdaFocusOpen = true;
  sdaFocusExpiry = expiry;
  sdaFocusTimerArmed = true;
  sdaFocusTimerRem = delay;
}

function sdaSyncCmd(expiry: number): void {
  if (sdaDisposed || expiry < 0) {
    sdaClearCmd();
    return;
  }
  const delay = sdaBoundedDelay(expiry, sdaWall);
  if (delay === 0) {
    sdaClearCmd();
    return;
  }
  if (sdaCmdTimerArmed && sdaCmdExpiry === expiry) {
    sdaCmdOpen = true;
    return;
  }
  sdaCmdOpen = true;
  sdaCmdExpiry = expiry;
  sdaCmdTimerArmed = true;
  sdaCmdTimerRem = delay;
}

export function sdaConnectReady(): void {
  if (sdaDisposed || sdaPendingRebind) return;
  sdaConnected = true;
  sdaClearLink();
}

export function sdaSessionRoll(): void {
  if (sdaDisposed || !sdaConnected) return;
  sdaClearFocus();
  sdaClearCmd();
  sdaRetirePendingAvatar();
  sdaClearLink();
}

export function sdaReconnectingBurst(): void {
  if (sdaDisposed || sdaConnected) return;
  sdaLinkAttempt = sdaLinkAttempt < 2 ? sdaLinkAttempt + 1 : 2;
  sdaLinkScheduledAt = sdaWall;
  sdaLinkBaseMs = sdaWall;
  sdaLinkAnchorMono = sdaMono;
  sdaLinkWallSample = sdaWall;
  sdaLinkPrevEffective = sdaEffectiveLinkClock();
}

export function sdaOpenChallenge(kind: SdaChallengeKind, mode: SdaChallengeMode): void {
  if (sdaDisposed || !sdaConnected) return;
  const expiry =
    mode === 'valid'
      ? sdaWall + SDA_DELAY > SDA_MAX_WALL
        ? SDA_MAX_WALL
        : sdaWall + SDA_DELAY
      : mode === 'past'
        ? sdaWall
        : -1;
  if (kind === 'focus') {
    sdaSyncFocus(expiry);
  } else {
    sdaSyncCmd(expiry);
  }
}

export function sdaDecideChallenge(kind: SdaChallengeKind): void {
  if (sdaDisposed || !sdaConnected) return;
  if (kind === 'focus' && sdaFocusOpen) {
    sdaClearFocus();
  } else if (kind === 'cmd' && sdaCmdOpen) {
    sdaClearCmd();
  }
}

export function sdaSendAvatar(wireOk: boolean): void {
  if (sdaDisposed) return;
  if (!wireOk || !sdaConnected) {
    sdaSettleAvatar('refused');
    return;
  }
  sdaAvatarPending = true;
  sdaAvatarSeq = sdaFlip(sdaAvatarSeq);
  sdaAvatarTone = 'waiting';
  sdaAvatarTimerArmed = true;
  sdaAvatarTimerSeq = sdaAvatarSeq;
  sdaAvatarTimerRem = SDA_AVATAR_TTL;
}

export function sdaAvatarAnswer(kind: SdaAvatarAnswerKind): void {
  if (sdaDisposed || !sdaConnected || !sdaAvatarPending) return;
  if (kind === 'routed') {
    sdaSettleAvatar('routed');
  } else if (kind === 'refused') {
    sdaSettleAvatar('refused');
  } else {
    sdaSettleAvatar('quiet');
  }
}

export function sdaDisconnect(): void {
  if (sdaDisposed) return;
  sdaConnected = false;
  sdaClearFocus();
  sdaClearCmd();
  sdaRetirePendingAvatar();
}

export function sdaBeginRebind(): void {
  if (sdaDisposed || sdaPendingRebind) return;
  sdaPendingRebind = true;
  sdaClearFocus();
  sdaClearCmd();
  sdaRetirePendingAvatar();
  sdaClearLink();
}

export function sdaFinishRebindCleanup(): void {
  if (sdaDisposed || !sdaPendingRebind) return;
  sdaPendingRebind = false;
  sdaConnected = false;
  sdaClearFocus();
  sdaClearCmd();
  sdaRetirePendingAvatar();
}

export function sdaWallTick(): void {
  if (sdaDisposed) return;
  if (sdaWall < SDA_MAX_WALL) sdaWall += 1;
  if (sdaMono < SDA_MAX_MONO) sdaMono += 1;
  if (sdaFocusTimerArmed && sdaFocusTimerRem > 0) sdaFocusTimerRem -= 1;
  if (sdaCmdTimerArmed && sdaCmdTimerRem > 0) sdaCmdTimerRem -= 1;
  if (sdaAvatarTimerArmed && sdaAvatarTimerRem > 0) sdaAvatarTimerRem -= 1;
  if (sdaLinkAttempt > 0) {
    sdaLinkWallSample = sdaWall;
    sdaCheckLinkMonotonic();
  }
}

export function sdaWallClockRollback(): void {
  if (sdaDisposed || sdaRollbacks >= SDA_MAX_ROLLBACKS || sdaWall === 0) return;
  sdaRollbacks += 1;
  sdaWall = 0;
  if (sdaLinkAttempt > 0) {
    sdaLinkWallSample = sdaWall;
    sdaCheckLinkMonotonic();
  }
}

export function sdaSystemSleep(): void {
  if (sdaDisposed) return;
  sdaWall = SDA_MAX_WALL;
  if (sdaMono < SDA_MAX_MONO) sdaMono += 1;
  if (sdaFocusTimerArmed) sdaFocusTimerRem = 0;
  if (sdaCmdTimerArmed) sdaCmdTimerRem = 0;
  if (sdaAvatarTimerArmed) sdaAvatarTimerRem = 0;
  if (sdaLinkAttempt > 0) {
    sdaLinkWallSample = sdaWall;
    sdaCheckLinkMonotonic();
  }
}

export function sdaFireFocusTimer(): void {
  if (sdaDisposed || !sdaFocusTimerArmed || sdaFocusTimerRem > 0) return;
  sdaFocusTimerArmed = false;
  sdaFocusTimerRem = 0;
  if (!sdaFocusOpen || sdaFocusExpiry < 0) {
    sdaClearFocus();
    return;
  }
  const delay = sdaBoundedDelay(sdaFocusExpiry, sdaWall);
  if (delay === 0) {
    sdaClearFocus();
    return;
  }
  sdaFocusTimerArmed = true;
  sdaFocusTimerRem = delay;
}

export function sdaFireCmdTimer(): void {
  if (sdaDisposed || !sdaCmdTimerArmed || sdaCmdTimerRem > 0) return;
  sdaCmdTimerArmed = false;
  sdaCmdTimerRem = 0;
  if (!sdaCmdOpen || sdaCmdExpiry < 0) {
    sdaClearCmd();
    return;
  }
  const delay = sdaBoundedDelay(sdaCmdExpiry, sdaWall);
  if (delay === 0) {
    sdaClearCmd();
    return;
  }
  sdaCmdTimerArmed = true;
  sdaCmdTimerRem = delay;
}

export function sdaFireAvatarTimer(): void {
  if (sdaDisposed || !sdaAvatarTimerArmed || sdaAvatarTimerRem > 0) return;
  const firedSeq = sdaAvatarTimerSeq;
  sdaAvatarTimerArmed = false;
  sdaAvatarTimerSeq = 0;
  sdaAvatarTimerRem = 0;
  if (sdaAvatarPending && firedSeq === sdaAvatarSeq) {
    sdaSettleAvatar('quiet');
  }
}

export function sdaDispose(): void {
  sdaDisposed = true;
  sdaConnected = false;
  sdaPendingRebind = false;
  sdaClearFocus();
  sdaClearCmd();
  sdaRetirePendingAvatar();
  sdaClearLink();
}

export function sdaReset(): void {
  sdaConnected = false;
  sdaDisposed = false;
  sdaPendingRebind = false;
  sdaWall = 2;
  sdaMono = 0;
  sdaRollbacks = 0;
  sdaLinkAttempt = 0;
  sdaLinkScheduledAt = -1;
  sdaLinkBaseMs = -1;
  sdaLinkAnchorMono = 0;
  sdaLinkWallSample = 2;
  sdaLinkPrevEffective = -1;
  sdaLinkMonotonicViolated = false;
  sdaClearFocus();
  sdaClearCmd();
  sdaAvatarTone = 'none';
  sdaAvatarPending = false;
  sdaAvatarSeq = 0;
  sdaAvatarTimerArmed = false;
  sdaAvatarTimerSeq = 0;
  sdaAvatarTimerRem = 0;
}

export function sdaInvNoStrandedConfirmationModal(): boolean {
  const focusOk = sdaFocusOpen
    ? sdaConnected && !sdaDisposed && sdaFocusTimerArmed && sdaFocusExpiry > 0
    : !sdaFocusTimerArmed && sdaFocusExpiry === -1 && sdaFocusTimerRem === 0;
  const cmdOk = sdaCmdOpen
    ? sdaConnected && !sdaDisposed && sdaCmdTimerArmed && sdaCmdExpiry > 0
    : !sdaCmdTimerArmed && sdaCmdExpiry === -1 && sdaCmdTimerRem === 0;
  return focusOk && cmdOk;
}

export function sdaInvNoStrandedWaitingAvatar(): boolean {
  if (sdaAvatarTone === 'waiting') {
    return (
      sdaAvatarPending &&
      sdaConnected &&
      !sdaDisposed &&
      sdaAvatarTimerArmed &&
      sdaAvatarTimerSeq === sdaAvatarSeq
    );
  }
  return !sdaAvatarPending && !sdaAvatarTimerArmed && sdaAvatarTimerRem === 0;
}

export function sdaInvLinkClockMonotonicAndSleepResponsive(): boolean {
  if (sdaLinkMonotonicViolated) return false;
  if (sdaLinkAttempt <= 0 || sdaLinkScheduledAt < 0 || sdaLinkBaseMs < 0) return true;
  const eff = sdaEffectiveLinkClock();
  const elapsed = sdaMono > sdaLinkAnchorMono ? sdaMono - sdaLinkAnchorMono : 0;
  return (
    sdaLinkBaseMs >= sdaLinkScheduledAt &&
    eff >= sdaLinkScheduledAt &&
    eff >= sdaLinkWallSample &&
    eff >= sdaLinkBaseMs + elapsed
  );
}

export function sdaInvBoundedDeadlineDelays(): boolean {
  const focusBound = sdaFocusTimerArmed
    ? sdaFocusTimerRem >= 0 && sdaFocusTimerRem <= SDA_MAX_CHUNK
    : sdaFocusTimerRem === 0;
  const cmdBound = sdaCmdTimerArmed
    ? sdaCmdTimerRem >= 0 && sdaCmdTimerRem <= SDA_MAX_CHUNK
    : sdaCmdTimerRem === 0;
  const avatarBound = sdaAvatarTimerArmed
    ? sdaAvatarTimerRem >= 0 && sdaAvatarTimerRem <= SDA_AVATAR_TTL
    : sdaAvatarTimerRem === 0;
  const disposedClean = !sdaDisposed || (!sdaFocusTimerArmed && !sdaCmdTimerArmed && !sdaAvatarTimerArmed);
  return focusBound && cmdBound && avatarBound && disposedClean;
}

export function sdaInvRebindCleanupLeavesNoDeadSessionState(): boolean {
  if (sdaConnected || sdaPendingRebind) return true;
  return (
    !sdaFocusOpen &&
    !sdaCmdOpen &&
    sdaAvatarTone !== 'waiting' &&
    !sdaAvatarPending &&
    !sdaFocusTimerArmed &&
    !sdaCmdTimerArmed &&
    !sdaAvatarTimerArmed
  );
}
