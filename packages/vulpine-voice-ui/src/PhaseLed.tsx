import { phaseLed, type PhaseLedMode } from './led';

export type PhaseLedProps = {
  mode: PhaseLedMode;
  reducedMotionActive?: boolean;
  className?: string;
};

export function PhaseLed({ mode, reducedMotionActive = false, className }: PhaseLedProps) {
  const model = phaseLed(mode, reducedMotionActive);
  return (
    <span
      className={className}
      data-chrome="phase-led"
      data-mode={model.mode}
      data-animated={model.animated ? 'true' : 'false'}
      aria-hidden="true"
    />
  );
}
