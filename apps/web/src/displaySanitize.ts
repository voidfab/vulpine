import { stripUnsafeEscapesAndInvisibles } from '@voidfab/vulpine-voice-client';

const DISPLAY_BREAK_RE = /[\r\n\t\u2028\u2029]+/g;
const DISPLAY_INLINE_BREAK_RE = /[\t\u2028\u2029]+/g;

export function cleanDisplayText(text: string): string {
  return stripUnsafeEscapesAndInvisibles(text.replace(DISPLAY_BREAK_RE, ' '), 'strip', { preserveEmojiZwj: true }).trim();
}

export function cleanDisplayMultilineText(text: string, options?: { preserveCrlf?: boolean }): string {
  const cleaned = stripUnsafeEscapesAndInvisibles(
    text.replace(DISPLAY_INLINE_BREAK_RE, ' '),
    'preserve-whitespace',
    { preserveEmojiZwj: true },
  );
  if (options?.preserveCrlf) {
    return cleaned.replace(/\r(?!\n)/g, '');
  }
  return cleaned.replace(/\r\n?/g, '\n').trim();
}
