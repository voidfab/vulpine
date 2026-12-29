type ClockKind = 'finite' | 'nan' | 'pos_inf' | 'neg_inf';
type ExpiryKind = 'none' | 'finite' | 'pos_inf' | 'neg_inf' | 'nan';
type ReleaseClock = 'current' | 'nan' | 'pos_inf' | 'neg_inf';
type TickKind = 'advance' | 'rollback' | 'nan' | 'pos_inf' | 'neg_inf';

const GRACE = 2;
const MAX_T = 5;

let held = false;
let releasedAt = -1;
let nowKind: ClockKind = 'finite';
let now = 0;
let expiryKind: ExpiryKind = 'none';
let expiryVal = 0;

function computeGrace(): number {
  if (releasedAt < 0) return 0;
  if (now <= releasedAt) return GRACE;
  const elapsed = now - releasedAt;
  return elapsed >= GRACE ? 0 : GRACE - elapsed;
}

function computeDelay(): number {
  if (expiryKind === 'none' || held || nowKind !== 'finite') return -1;
  if (expiryKind === 'pos_inf') return -1;
  const grace = computeGrace();
  if (expiryKind === 'neg_inf' || expiryKind === 'nan') return grace;
  const rem = expiryVal - now;
  const base = rem > 0 ? rem : 0;
  return base > grace ? base : grace;
}

export function onHold(): void {
  if (held) return;
  held = true;
}

export function onRelease(clock: ReleaseClock): void {
  if (!held) return;
  held = false;
  if (clock === 'current' && nowKind === 'finite') {
    releasedAt = now;
  }
}

export function onSetExpiry(kind: ExpiryKind, val: 0 | 2 | 4): void {
  expiryKind = kind;
  expiryVal = kind === 'finite' ? val : 0;
}

export function onTick(step: TickKind): void {
  if (step === 'advance') {
    if (nowKind !== 'finite') {
      nowKind = 'finite';
    } else if (now < MAX_T) {
      now += 1;
    }
    return;
  }
  if (step === 'rollback') {
    nowKind = 'finite';
    if (now > 0) now -= 1;
    return;
  }
  nowKind = step;
}

export function onResetPanel(): void {
  held = false;
  releasedAt = -1;
  expiryKind = 'none';
  expiryVal = 0;
}

export function noTimerWhenHeldOrNoExpiryOrBadClock(): boolean {
  if (held || expiryKind === 'none' || expiryKind === 'pos_inf' || nowKind !== 'finite') {
    return computeDelay() === -1;
  }
  return true;
}

export function delayDefinedWhenActive(): boolean {
  if (!held && nowKind === 'finite' && (expiryKind === 'finite' || expiryKind === 'neg_inf' || expiryKind === 'nan')) {
    return computeDelay() >= 0;
  }
  return true;
}

export function delayBoundedByExpiryOrGrace(): boolean {
  const delay = computeDelay();
  if (delay < 0) return true;
  if (expiryKind === 'finite') {
    const rem = expiryVal > now ? expiryVal - now : 0;
    const cap = rem > GRACE ? rem : GRACE;
    return delay >= rem && delay <= cap;
  }
  return delay >= 0 && delay <= GRACE;
}

export function releasedAtInBounds(): boolean {
  return releasedAt === -1 || (releasedAt >= 0 && releasedAt <= MAX_T);
}

export function pastExpiryAndGraceIsImmediate(): boolean {
  if (
    !held &&
    nowKind === 'finite' &&
    expiryKind === 'finite' &&
    now >= expiryVal &&
    (releasedAt < 0 || now >= releasedAt + GRACE)
  ) {
    return computeDelay() === 0;
  }
  return true;
}

export function unheldAfterReleaseGetsGrace(): boolean {
  if (
    !held &&
    nowKind === 'finite' &&
    expiryKind !== 'none' &&
    expiryKind !== 'pos_inf' &&
    releasedAt >= 0 &&
    now <= releasedAt
  ) {
    const delay = computeDelay();
    if (expiryKind !== 'finite' || expiryVal <= now) return delay === GRACE;
    return delay >= GRACE;
  }
  return true;
}
