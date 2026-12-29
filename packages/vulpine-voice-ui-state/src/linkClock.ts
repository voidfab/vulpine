import { isPlainObj, ownField } from './panels/format';

export type LinkClockInput = Readonly<{
  attempt: number;
  delayMs: number;
  scheduledAtMs: number | null;
}>;

export type LinkClockAnchor = Readonly<{
  attempt: number;
  delayMs: number;
  scheduledAtMs: number | null;
  baseMs: number | null;
  monoMs: number;
}>;

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function finiteZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? cleanZero(value) : 0;
}

export function initialLinkClockAnchor(monoNowMs = 0): LinkClockAnchor {
  return {
    attempt: 0,
    delayMs: 0,
    scheduledAtMs: null,
    baseMs: null,
    monoMs: finiteZero(monoNowMs),
  };
}

export function effectiveLinkClockMs(
  scheduledAtMs: number | null,
  anchoredMonoMs: number | null,
  wallNowMs: number,
  monoNowMs: number,
): number {
  const safeWall = finiteZero(wallNowMs);
  if (typeof scheduledAtMs !== 'number' || !Number.isFinite(scheduledAtMs)) return safeWall;
  const safeSched = cleanZero(scheduledAtMs);
  if (
    typeof anchoredMonoMs !== 'number' ||
    !Number.isFinite(anchoredMonoMs) ||
    typeof monoNowMs !== 'number' ||
    !Number.isFinite(monoNowMs)
  ) {
    return cleanZero(Math.max(safeSched, safeWall));
  }
  const monoProjected = safeSched + Math.max(0, monoNowMs - anchoredMonoMs);
  return cleanZero(
    Number.isFinite(monoProjected) ? Math.max(monoProjected, safeWall) : Math.max(safeSched, safeWall),
  );
}

function safeNonNeg(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizeLinkInput(link: unknown): LinkClockInput {
  if (!isPlainObj(link)) return { attempt: 0, delayMs: 0, scheduledAtMs: null };
  const rawAttempt = ownField(link, 'attempt');
  const rawSched = ownField(link, 'scheduledAtMs');
  return {
    attempt: typeof rawAttempt === 'number' && Number.isFinite(rawAttempt) && rawAttempt > 0 ? Math.floor(rawAttempt) : 0,
    delayMs: safeNonNeg(ownField(link, 'delayMs')),
    scheduledAtMs: typeof rawSched === 'number' && Number.isFinite(rawSched) ? cleanZero(rawSched) : null,
  };
}

function readPrevAnchor(prev: unknown): {
  validOwn: boolean;
  attempt: unknown;
  delayMs: unknown;
  scheduledAtMs: unknown;
  baseMs: number | null;
  monoMs: number | null;
} {
  if (!isPlainObj(prev)) {
    return { validOwn: false, attempt: undefined, delayMs: undefined, scheduledAtMs: undefined, baseMs: null, monoMs: null };
  }
  const validOwn =
    Object.hasOwn(prev, 'attempt') &&
    Object.hasOwn(prev, 'delayMs') &&
    Object.hasOwn(prev, 'scheduledAtMs') &&
    Object.hasOwn(prev, 'baseMs') &&
    Object.hasOwn(prev, 'monoMs');
  const rawBase = ownField(prev, 'baseMs');
  const rawMono = ownField(prev, 'monoMs');
  return {
    validOwn,
    attempt: ownField(prev, 'attempt'),
    delayMs: ownField(prev, 'delayMs'),
    scheduledAtMs: ownField(prev, 'scheduledAtMs'),
    baseMs: typeof rawBase === 'number' && Number.isFinite(rawBase) ? cleanZero(rawBase) : null,
    monoMs: typeof rawMono === 'number' && Number.isFinite(rawMono) ? cleanZero(rawMono) : null,
  };
}

export function reconcileLinkClockAnchor(
  prev: LinkClockAnchor,
  link: LinkClockInput,
  wallNowMs: number,
  monoNowMs: number,
): LinkClockAnchor {
  const safeMono = finiteZero(monoNowMs);
  const normalized = normalizeLinkInput(link);
  const p = readPrevAnchor(prev);
  const same =
    p.validOwn &&
    p.attempt === normalized.attempt &&
    p.delayMs === normalized.delayMs &&
    p.scheduledAtMs === normalized.scheduledAtMs;
  const validPrevBase =
    same && p.baseMs !== null && normalized.scheduledAtMs !== null && p.baseMs >= normalized.scheduledAtMs;
  const baseMs = validPrevBase ? p.baseMs : normalized.scheduledAtMs;
  const anchorMono = validPrevBase && p.monoMs !== null ? p.monoMs : safeMono;
  if (baseMs === null) {
    return same && p.baseMs === null && p.monoMs === safeMono
      ? prev
      : { ...normalized, baseMs: null, monoMs: safeMono };
  }
  const effectiveMs = effectiveLinkClockMs(baseMs, anchorMono, wallNowMs, safeMono);
  const monoProjected = baseMs + Math.max(0, safeMono - anchorMono);
  const ratcheted =
    !Number.isFinite(monoProjected) ||
    effectiveMs > monoProjected ||
    (validPrevBase && effectiveMs > baseMs);
  if (validPrevBase && !ratcheted && p.monoMs === anchorMono) return prev;
  return {
    ...normalized,
    baseMs: ratcheted ? effectiveMs : baseMs,
    monoMs: ratcheted ? safeMono : anchorMono,
  };
}
