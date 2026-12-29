export { phaseLedMode, type PhaseLedMode } from '@voidfab/vulpine-voice-ui-state';
import type { PhaseLedMode } from '@voidfab/vulpine-voice-ui-state';

export type PhaseLedModel = {
  mode: PhaseLedMode;
  animated: boolean;
};

const VALID_MODES: ReadonlySet<PhaseLedMode> = new Set(['off', 'on', 'blinking', 'watch']);

export function phaseLed(mode: PhaseLedMode, reducedMotionActive: boolean): PhaseLedModel {
  const safeMode: PhaseLedMode = VALID_MODES.has(mode) ? mode : 'off';
  if (!reducedMotionActive) {
    return { mode: safeMode, animated: safeMode === 'blinking' || safeMode === 'watch' };
  }
  if (safeMode === 'blinking' || safeMode === 'watch') return { mode: 'on', animated: false };
  return { mode: safeMode, animated: false };
}
