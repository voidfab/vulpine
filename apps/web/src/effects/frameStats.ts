/**
 * An effects pass's own frame meter (after video2ascii's 60-frame
 * window and once-a-second report; MIT,
 * clean-room). A sample is whatever the caller times: the pass records its
 * per-frame submit time (the texture upload and the draw, CPU side); the
 * showcase records the page's frame interval with the pass on and off.
 */

export type FrameStats = {
  /** Median sample over the window, ms. */
  p50: number;
  /** 95th percentile sample over the window, ms. */
  p95: number;
  /** Frames recorded in the last second. */
  fps: number;
  /** Samples in the window. */
  frames: number;
  /** Texture uploads since the last report (an effects pass's own count; absent elsewhere). */
  uploads?: number;
};

const MAX_WINDOW_SIZE = 10_000;
const MAX_STAMPS = 10_000;

/** Nearest-rank percentile (`q` in 0..1) of unsorted samples; 0 for none. */
export function percentile(samples: readonly number[], q: number): number {
  const finite = samples.filter(Number.isFinite);
  if (!finite.length) return 0;
  const clampedQ = Number.isFinite(q) ? Math.min(1, Math.max(0, q)) : 0;
  const sorted = finite.sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(clampedQ * sorted.length)));
  return sorted[rank - 1]!;
}

export class FrameStatsWindow {
  private readonly samples: number[] = [];
  private readonly stamps: number[] = [];
  private readonly size: number;
  private lastReport = Number.NEGATIVE_INFINITY;

  constructor(size = 60) {
    this.size = Number.isFinite(size) ? Math.min(MAX_WINDOW_SIZE, Math.max(1, Math.floor(size))) : 60;
  }

  /** One frame's sample (`ms`) at time `at` (performance.now()). */
  record(ms: number, at: number): void {
    if (!Number.isFinite(ms) || ms < 0 || !Number.isFinite(at)) return;
    if (this.stamps.length > 0 && at < this.stamps[this.stamps.length - 1]!) return;
    this.samples.push(ms);
    if (this.samples.length > this.size) this.samples.shift();
    this.stamps.push(at);
    while (this.stamps.length && this.stamps[0]! <= at - 1000) this.stamps.shift();
    if (this.stamps.length > MAX_STAMPS) this.stamps.splice(0, this.stamps.length - MAX_STAMPS);
  }

  snapshot(at: number): FrameStats {
    const last = this.stamps.length > 0 ? this.stamps[this.stamps.length - 1]! : Number.NEGATIVE_INFINITY;
    const effectiveAt = Number.isFinite(at) && at < last ? last : at;
    const fps = Number.isFinite(effectiveAt) ? this.stamps.filter((t) => t > effectiveAt - 1000 && t <= effectiveAt).length : 0;
    return { p50: percentile(this.samples, 0.5), p95: percentile(this.samples, 0.95), fps, frames: this.samples.length };
  }

  /** True once per second (the first call is due): the report cadence, so a meter never re-renders a page per frame. */
  due(at: number): boolean {
    if (!Number.isFinite(at) || at - this.lastReport < 1000) return false;
    this.lastReport = at;
    return true;
  }
}

/** A stats line for a HUD: `p50 0.42 ms · p95 0.91 ms · 60 fps` (and `· 3 uploads` from an effects pass). */
export function formatFrameStats(stats: FrameStats | null): string {
  if (!stats || !Number.isFinite(stats.frames) || stats.frames <= 0) return 'no frames yet';
  const p50 = Number.isFinite(stats.p50) ? stats.p50 : 0;
  const p95 = Number.isFinite(stats.p95) ? stats.p95 : 0;
  const fps = Number.isFinite(stats.fps) && stats.fps >= 0 ? Math.round(stats.fps) : 0;
  const uploads = stats.uploads === undefined || !Number.isFinite(stats.uploads) ? '' : ` · ${Math.max(0, Math.round(stats.uploads))} uploads`;
  return `p50 ${p50.toFixed(2)} ms · p95 ${p95.toFixed(2)} ms · ${fps} fps${uploads}`;
}
