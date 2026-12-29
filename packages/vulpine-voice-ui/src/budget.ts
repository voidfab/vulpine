import { clampUnit } from '@voidfab/vulpine-voice-ui-state';
import { ownProp } from './textSanitize';

export type ContextBudgetId = 'tts' | 'conv' | 'thoughts';

export type ContextBudgetBar = {
  id: ContextBudgetId;
  fill: number;
};

const IDS: readonly ContextBudgetId[] = ['tts', 'conv', 'thoughts'];

export function contextBudgetBars(
  input: Partial<Record<ContextBudgetId, number>> = {},
): ContextBudgetBar[] {
  return IDS.map((id) => {
    const raw = ownProp(input, id);
    return {
      id,
      fill: clampUnit(typeof raw === 'number' ? raw : undefined),
    };
  });
}
