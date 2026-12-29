import { hasLoneSurrogate, hasUnsafeControlOrInvisible } from '@voidfab/vulpine-voice-client/textBoundary';

const BOOL_TRUE_WORDS = new Set(['1', 'true', 'on']);
const BOOL_FALSE_WORDS = new Set(['0', 'false', 'off']);

export function parseBooleanQueryParam(search: string, name: string): boolean | null {
  const raw = new URLSearchParams(search).get(name);
  if (raw === null || hasUnsafeControlOrInvisible(raw) || hasLoneSurrogate(raw)) return null;
  const normalized = raw.replace(/^ +| +$/g, '').toLowerCase();
  if (BOOL_TRUE_WORDS.has(normalized)) return true;
  return BOOL_FALSE_WORDS.has(normalized) ? false : null;
}
