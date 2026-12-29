export type WorkerId = 'tts' | 'asr' | 'mic' | 'warmup' | 'llm' | 'task-server';

export type ReadinessLevel = 'up' | 'down' | 'warn';

export type ReadinessPillModel = {
  id: WorkerId;
  level: ReadinessLevel;
};

const VALID_LEVELS: ReadonlySet<ReadinessLevel> = new Set(['up', 'down', 'warn']);

export function readinessPill(id: WorkerId, level: ReadinessLevel): ReadinessPillModel {
  return { id, level: VALID_LEVELS.has(level) ? level : 'down' };
}
