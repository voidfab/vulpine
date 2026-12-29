import { sanitizeUiText } from './textSanitize';

export type CaptionKind = 'partial' | 'final';

export function captionText(kind: CaptionKind, text: string): string | null {
  if (kind !== 'final') return null;
  const trimmed = sanitizeUiText(text, true).trim();
  return trimmed.length === 0 ? null : trimmed;
}
