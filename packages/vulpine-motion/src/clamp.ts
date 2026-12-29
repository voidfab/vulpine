const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LONE_SURROGATE_GLOBAL_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function isPlainObj(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function ownField(obj: unknown, key: string): unknown {
  return isPlainObj(obj) && Object.hasOwn(obj, key) ? Reflect.get(obj, key) : undefined;
}

export const hasLoneSurrogate = (text: string): boolean => LONE_SURROGATE_RE.test(text);

export const stripLoneSurrogates = (text: string): string => text.replace(LONE_SURROGATE_GLOBAL_RE, '');

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function clamp(value: number, min: number, max: number, fallback = min): number {
  const safeMin = Number.isFinite(min) ? min : Number.isFinite(max) ? max : 0;
  const safeMax = Number.isFinite(max) ? max : safeMin;
  const lo = Math.min(safeMin, safeMax);
  const hi = Math.max(safeMin, safeMax);
  if (Number.isFinite(value)) {
    return cleanZero(Math.min(hi, Math.max(lo, value)));
  }
  const safeFallback = Number.isFinite(fallback) ? Math.min(hi, Math.max(lo, fallback)) : lo;
  return cleanZero(safeFallback);
}

function underdampedStep(
  x0: number,
  vel: number,
  omega: number,
  zeta: number,
  dt: number,
): { x: number; v: number } {
  const e = Math.exp(-zeta * omega * dt);
  if (e === 0) return { x: 0, v: 0 };
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  if (!Number.isFinite(wd) || wd === 0) return { x: x0, v: vel };
  const angle = wd * dt;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const b = (vel + zeta * omega * x0) / wd;
  return {
    x: e * (x0 * c + b * s),
    v: e * ((b * wd - zeta * omega * x0) * c - (x0 * wd + zeta * omega * b) * s),
  };
}

function overdampedStep(
  x0: number,
  vel: number,
  omega: number,
  zeta: number,
  dt: number,
): { x: number; v: number } {
  let r1: number;
  let r2: number;
  if (zeta > 1e8) {
    r1 = (-omega * 0.5) / zeta;
    r2 = -2 * omega * zeta;
    if (!Number.isFinite(r2)) {
      const e1 = Math.exp(r1 * dt);
      return e1 === 0 ? { x: 0, v: 0 } : { x: x0 * e1, v: x0 * r1 * e1 };
    }
  } else {
    const s = Math.sqrt(zeta * zeta - 1);
    r1 = -omega / (zeta + s);
    r2 = -omega * (zeta + s);
  }
  const denom = r1 - r2;
  if (!Number.isFinite(denom) || denom === 0) return { x: x0, v: vel };
  const c1 = vel / denom - (r2 / denom) * x0;
  const c2 = x0 - c1;
  const e1 = Math.exp(r1 * dt);
  const e2 = Math.exp(r2 * dt);
  return {
    x: (e1 === 0 ? 0 : c1 * e1) + (e2 === 0 ? 0 : c2 * e2),
    v: (e1 === 0 ? 0 : c1 * r1 * e1) + (e2 === 0 ? 0 : c2 * r2 * e2),
  };
}

function criticallyDampedStep(x0: number, vel: number, omega: number, dt: number): { x: number; v: number } {
  const decay = Math.exp(-omega * dt);
  if (decay === 0) return { x: 0, v: 0 };
  const b = vel + omega * x0;
  return { x: decay * (x0 + b * dt), v: decay * (vel - omega * b * dt) };
}

function solveSpringDelta(x0: number, vel: number, omega: number, zeta: number, dt: number): { x: number; v: number } {
  if (Math.abs(zeta - 1) < 1e-6) return criticallyDampedStep(x0, vel, omega, dt);
  return zeta < 1 ? underdampedStep(x0, vel, omega, zeta, dt) : overdampedStep(x0, vel, omega, zeta, dt);
}

export function stepSpring(
  pos: number,
  vel: number,
  target: number,
  omega: number,
  zeta: number,
  dt: number
): { pos: number; vel: number } {
  const safeTarget = Number.isFinite(target) ? cleanZero(target) : 0;
  const x0 = pos - safeTarget;
  if (!Number.isFinite(x0) || !Number.isFinite(vel)) return { pos: safeTarget, vel: 0 };
  if (!Number.isFinite(dt) || dt <= 0) return { pos: cleanZero(pos), vel: cleanZero(vel) };
  if (!Number.isFinite(omega) || omega <= 0 || !Number.isFinite(zeta) || zeta < 0) {
    return { pos: safeTarget, vel: 0 };
  }
  const slowDecay =
    zeta <= 1 ? zeta * omega : zeta > 1e8 ? (omega * 0.5) / zeta : omega / (zeta + Math.sqrt(zeta * zeta - 1));
  if (slowDecay > 0 && slowDecay * dt > 700) return { pos: safeTarget, vel: 0 };
  const { x, v } = solveSpringDelta(x0, vel, omega, zeta, dt);
  const nextPos = safeTarget + x;
  if (!Number.isFinite(nextPos) || !Number.isFinite(v)) return { pos: safeTarget, vel: 0 };
  return { pos: cleanZero(nextPos), vel: cleanZero(v) };
}
