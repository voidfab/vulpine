import { ownProp } from './textSanitize';

export type VisualizerQuality = 'modern' | 'compatible' | 'safe';

export const VISUALIZER_TARGET_FPS: Readonly<Record<VisualizerQuality, number>> = {
  modern: 60,
  compatible: 48,
  safe: 38,
};

export const VISUALIZER_MAX_FRAMES = 108_000;
export const VISUALIZER_MAX_ELAPSED_MS = 30 * 60 * 1000;

export type SpringState = {
  value: number;
  velocity: number;
};

export type FrameBudgetInput = {
  quality?: VisualizerQuality;
  lastFrameMs: number;
  nowMs: number;
  reducedMotion?: boolean;
  consecutiveSkips?: number;
};

export type FrameBudgetDecision = {
  run: boolean;
  skip: boolean;
  cssFallback: boolean;
  stride: number;
  targetFps: number;
};

export type VisualizerSessionInput = {
  frames: number;
  elapsedMs: number;
  contextLost?: boolean;
};

export type VisualizerSessionModel = {
  retire: boolean;
  reason: 'frames' | 'elapsed' | 'context-lost' | null;
};

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function resolveQuality(quality: VisualizerQuality | undefined): VisualizerQuality {
  if (quality === 'compatible' || quality === 'safe') return quality;
  return 'modern';
}

function solveOverdamped(
  x0: number,
  v0: number,
  omega: number,
  zeta: number,
  dt: number,
): SpringState {
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -omega / (zeta + s);
  const r2 = -omega * (zeta + s);
  const denom = r1 - r2;
  const c1 = v0 / denom - (r2 / denom) * x0;
  const c2 = x0 - c1;
  const e1 = Math.exp(r1 * dt);
  const e2 = Math.exp(r2 * dt);
  return {
    value: (e1 === 0 ? 0 : c1 * e1) + (e2 === 0 ? 0 : c2 * e2),
    velocity: (e1 === 0 ? 0 : c1 * r1 * e1) + (e2 === 0 ? 0 : c2 * r2 * e2),
  };
}

function solveUnderdamped(
  x0: number,
  v0: number,
  omega: number,
  zeta: number,
  dt: number,
): SpringState {
  const decay = Math.exp(-zeta * omega * dt);
  if (decay === 0) return { value: 0, velocity: 0 };
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const cos = Math.cos(wd * dt);
  const sin = Math.sin(wd * dt);
  const b = (v0 + zeta * omega * x0) / wd;
  return {
    value: decay * (x0 * cos + b * sin),
    velocity: decay * ((b * wd - zeta * omega * x0) * cos - (x0 * wd + zeta * omega * b) * sin),
  };
}

function solveSpringOffset(
  x0: number,
  v0: number,
  omega: number,
  zeta: number,
  dt: number,
): SpringState {
  const slowDecay = zeta <= 1 ? zeta * omega : omega / (zeta + Math.sqrt(zeta * zeta - 1));
  if (slowDecay > 0 && slowDecay * dt > 700) {
    return { value: 0, velocity: 0 };
  }
  if (Math.abs(zeta - 1) < 1e-6) {
    const decay = Math.exp(-omega * dt);
    const b = v0 + omega * x0;
    return {
      value: decay * (x0 + b * dt),
      velocity: decay * (v0 - omega * b * dt),
    };
  }
  return zeta < 1
    ? solveUnderdamped(x0, v0, omega, zeta, dt)
    : solveOverdamped(x0, v0, omega, zeta, dt);
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function resolveSpringParams(options: unknown): {
  omega: number;
  zeta: number;
} {
  const response = Math.min(Math.max(finiteOr(ownProp(options, 'response'), 0.314), 1e-4), 1e4);
  const zeta = Math.min(Math.max(finiteOr(ownProp(options, 'dampingRatio'), 1), 0), 1e6);
  return { omega: (2 * Math.PI) / response, zeta };
}

export function dampedSpring(
  state: SpringState,
  target: number,
  dtSeconds: number,
  options: { response?: number; dampingRatio?: number; reducedMotion?: boolean } = {},
): SpringState {
  const safeTarget = cleanZero(finiteOr(target, 0));
  if (ownProp(options, 'reducedMotion') === true) {
    return { value: safeTarget, velocity: 0 };
  }
  const safeValue = finiteOr(ownProp(state, 'value'), safeTarget);
  const safeVelocity = finiteOr(ownProp(state, 'velocity'), 0);
  if (typeof dtSeconds !== 'number' || !Number.isFinite(dtSeconds) || dtSeconds <= 0) {
    return { value: cleanZero(safeValue), velocity: cleanZero(safeVelocity) };
  }
  const { omega, zeta } = resolveSpringParams(options);
  const solved = solveSpringOffset(safeValue - safeTarget, safeVelocity, omega, zeta, dtSeconds);
  return {
    value: cleanZero(finiteOr(safeTarget + solved.value, safeTarget)),
    velocity: cleanZero(finiteOr(solved.velocity, 0)),
  };
}

export function frameBudget(input: FrameBudgetInput): FrameBudgetDecision {
  if (ownProp(input, 'reducedMotion') === true) {
    return { run: false, skip: true, cssFallback: true, stride: 0, targetFps: 0 };
  }
  const rawQuality = ownProp(input, 'quality');
  const quality = resolveQuality(
    rawQuality === 'compatible' || rawQuality === 'safe' || rawQuality === 'modern' ? rawQuality : undefined,
  );
  const targetFps = VISUALIZER_TARGET_FPS[quality];
  const stride = quality === 'safe' ? 2 : 1;
  const budgetMs = 1000 / targetFps;
  const nowMs = ownProp(input, 'nowMs');
  const lastFrameMs = ownProp(input, 'lastFrameMs');
  const elapsed =
    typeof nowMs === 'number' && typeof lastFrameMs === 'number' ? nowMs - lastFrameMs : Number.NaN;
  if (!Number.isFinite(elapsed) || elapsed < 0) {
    return { run: true, skip: false, cssFallback: false, stride, targetFps };
  }
  const skip = elapsed > budgetMs * 2;
  const rawSkips = ownProp(input, 'consecutiveSkips') ?? 0;
  const baseSkips =
    typeof rawSkips === 'number' && Number.isFinite(rawSkips)
      ? Math.max(0, rawSkips)
      : rawSkips === Infinity
        ? 8
        : 0;
  const consecutive = baseSkips + (skip ? 1 : 0);
  const cssFallback = consecutive >= 8;
  return {
    run: !skip && !cssFallback,
    skip,
    cssFallback,
    stride,
    targetFps,
  };
}

export function visualizerSession(input: VisualizerSessionInput): VisualizerSessionModel {
  if (input === null || typeof input !== 'object') {
    return { retire: true, reason: 'context-lost' };
  }
  if (ownProp(input, 'contextLost') === true) {
    return { retire: true, reason: 'context-lost' };
  }
  const frames = ownProp(input, 'frames');
  if (typeof frames !== 'number' || !Number.isFinite(frames) || frames < 0 || frames >= VISUALIZER_MAX_FRAMES) {
    return { retire: true, reason: 'frames' };
  }
  const elapsedMs = ownProp(input, 'elapsedMs');
  if (
    typeof elapsedMs !== 'number' ||
    !Number.isFinite(elapsedMs) ||
    elapsedMs < 0 ||
    elapsedMs >= VISUALIZER_MAX_ELAPSED_MS
  ) {
    return { retire: true, reason: 'elapsed' };
  }
  return { retire: false, reason: null };
}
