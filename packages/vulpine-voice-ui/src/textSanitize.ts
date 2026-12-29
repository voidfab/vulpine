import { cleanBounded, stripControls, type StripControlsOptions } from '@voidfab/vulpine-voice-ui-state';

export function sanitizeUiText(
  value: unknown,
  collapseWhitespace: boolean | StripControlsOptions = false,
): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  if (typeof collapseWhitespace === 'boolean') {
    return stripControls(value, { collapseWhitespace });
  }
  return stripControls(value, collapseWhitespace);
}

export function cleanUiText(value: unknown, max?: number): string {
  if (typeof value !== 'string') return '';
  if (max === undefined) return stripControls(value).trim();
  return cleanBounded(value, max);
}

export function ownProp(obj: unknown, key: string): unknown {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? Reflect.get(obj, key) : undefined;
}

export function denseOwn<T>(value: readonly T[] | null | undefined): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (Object.hasOwn(value, i)) out.push(value[i]);
  }
  return out;
}
