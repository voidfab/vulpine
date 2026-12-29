export function safeWallNowMs(value: number = Date.now(), fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export function safeMonoNowMs(): number {
  if (typeof performance === 'undefined' || typeof performance.now !== 'function') return 0;
  const value = performance.now();
  return Number.isFinite(value) && value >= 0 ? value : 0;
}
