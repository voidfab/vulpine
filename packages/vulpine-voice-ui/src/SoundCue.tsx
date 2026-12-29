import { earcon, isSoundRole, type EarconReducedMotion, type SoundRole } from './sound';

export type SoundCueProps = {
  role: SoundRole;
  reducedMotion?: EarconReducedMotion;
  prefersReducedMotion?: boolean;
  heroEnabled?: boolean;
  className?: string;
};

export function SoundCue({
  role,
  reducedMotion,
  prefersReducedMotion,
  heroEnabled,
  className,
}: SoundCueProps) {
  const model = earcon(role, { reducedMotion, prefersReducedMotion, heroEnabled });
  return (
    <span
      className={className}
      data-chrome="earcon"
      data-role={isSoundRole(model.role) ? model.role : ''}
      data-allowed={model.allowed ? 'true' : 'false'}
    />
  );
}
