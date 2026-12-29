export function ttfaMs(vadStopMs: number | null, firstAudioMs: number | null): number | null {
  if (typeof vadStopMs !== 'number' || typeof firstAudioMs !== 'number') return null;
  if (!Number.isFinite(vadStopMs) || !Number.isFinite(firstAudioMs)) return null;
  const delta = firstAudioMs - vadStopMs;
  if (!Number.isFinite(delta) || delta < 0) return null;
  return delta === 0 ? 0 : delta;
}
