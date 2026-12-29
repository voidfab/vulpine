import os from 'node:os';


export const LOAD_TIMEOUT_CAP = 8;

export interface LoadReading {
  load1: number;
  cores: number;
}

export function readLoad(): LoadReading {
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return { load1: os.loadavg()[0] ?? 0, cores };
}

export function loadTrackedTimeout(baseMs: number, reading: LoadReading = readLoad(), cap = LOAD_TIMEOUT_CAP): number {
  const perCore = reading.cores > 0 ? reading.load1 / reading.cores : 1;
  const scale = Math.min(cap, Math.max(1, Number.isFinite(perCore) ? perCore : 1));
  return Math.round(baseMs * scale);
}
