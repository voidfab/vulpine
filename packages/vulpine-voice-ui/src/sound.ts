import { ownProp, sanitizeUiText } from './textSanitize';

export type SoundRole =
  | 'interaction.tap'
  | 'interaction.subtle'
  | 'interaction.toggle'
  | 'interaction.confirm'
  | 'overlay.open'
  | 'overlay.close'
  | 'overlay.expand'
  | 'overlay.collapse'
  | 'navigation.forward'
  | 'navigation.backward'
  | 'navigation.tab'
  | 'notification.info'
  | 'notification.success'
  | 'notification.warning'
  | 'notification.error'
  | 'hero.complete'
  | 'hero.milestone';

export type SoundRoleCategory = 'interaction' | 'overlay' | 'navigation' | 'notification' | 'hero';

export type EarconReducedMotion = 'inherit' | 'force-off' | 'force-on';

export type EarconModel = {
  role: SoundRole;
  allowed: boolean;
};

export const SOUND_ROLES: readonly SoundRole[] = [
  'interaction.tap',
  'interaction.subtle',
  'interaction.toggle',
  'interaction.confirm',
  'overlay.open',
  'overlay.close',
  'overlay.expand',
  'overlay.collapse',
  'navigation.forward',
  'navigation.backward',
  'navigation.tab',
  'notification.info',
  'notification.success',
  'notification.warning',
  'notification.error',
  'hero.complete',
  'hero.milestone',
];

const ROLE_SET: ReadonlySet<string> = new Set(SOUND_ROLES);

export function isSoundRole(value: string): value is SoundRole {
  return typeof value === 'string' && ROLE_SET.has(value);
}

export function soundRoleCategory(role: SoundRole): SoundRoleCategory {
  const safe = typeof role === 'string' ? sanitizeUiText(role) : '';
  // SAFETY: SoundRole values are dot-prefixed with their SoundRoleCategory; unknown runtime values degrade safely.
  return safe.split('.')[0] as SoundRoleCategory;
}

export function earconAllowed(mode: EarconReducedMotion, prefersReducedMotion: boolean): boolean {
  if (mode === 'force-off') return true;
  if (mode === 'force-on') return false;
  return prefersReducedMotion !== true;
}

export function earcon(
  role: SoundRole,
  options: {
    reducedMotion?: EarconReducedMotion;
    prefersReducedMotion?: boolean;
    heroEnabled?: boolean;
  } = {},
): EarconModel {
  if (!isSoundRole(role)) {
    return { role, allowed: false };
  }
  if (soundRoleCategory(role) === 'hero' && ownProp(options, 'heroEnabled') !== true) {
    return { role, allowed: false };
  }
  const rawMode = ownProp(options, 'reducedMotion');
  const mode: EarconReducedMotion =
    rawMode === 'force-off' || rawMode === 'force-on' || rawMode === 'inherit' ? rawMode : 'inherit';
  return {
    role,
    allowed: earconAllowed(mode, ownProp(options, 'prefersReducedMotion') === true),
  };
}
