/**
 * The brain's ask-back dialogs answered by a frontend, lifted
 * from the TUI so Vigil's tap answers and the TUI's keyboard
 * answers map the same way. The gateway reads a typed answer exactly as it
 * reads a spoken one (the gateway,
 * `judge_ui_answer`): a frontend sends the words as a `text_utterance` and the
 * gateway settles the dialog (`answered_by: text`). So each answer here is the
 * text the judge maps back onto the pending dialog:
 *
 * - confirm: "yes" / "no" (a confirm has no cancel word; declining is "no");
 * - select: the option's own text (an exact match after the judge's
 *   normalization), or "cancel";
 * - input: the typed value, or "cancel".
 *
 * Pure: no frontend types. A frontend passes its own `clean` (the TUI strips
 * terminal controls) and its own line limit.
 */

import { isPlainObj, ownField } from '../panels/format';
import { stripControls, stripLoneSurrogates } from '../sanitizeText';

/** The shape of an ask a frontend holds (the TUI's pending dialog, the turn log's ask). */
export type AskDialog = Readonly<{ method: string; options: readonly string[] }>;

export type AskChoice =
  | { kind: 'confirm'; confirmed: boolean }
  | { kind: 'select'; option: string }
  | { kind: 'input'; value: string }
  | { kind: 'cancel' };

export type AskMethod = 'confirm' | 'select' | 'input';

/** How the frontend cleans an answer or a label (the TUI strips terminal controls). */
export type AskTextOptions = Readonly<{
  clean?: (text: string) => string;
  /** The longest line sent or shown, in UTF-16 units. */
  maxChars?: number;
}>;

/** The most options a picker shows. */
export const MAX_ASK_ITEMS = 64;
/** The default line limit (the TUI's MAX_LINE_CHARS). */
export const MAX_ASK_CHARS = 8192;

function normalizeMaxChars(maxChars: unknown): number {
  if (typeof maxChars !== 'number' || !Number.isFinite(maxChars)) return MAX_ASK_CHARS;
  const floored = Math.floor(maxChars);
  if (floored <= 0) return MAX_ASK_CHARS;
  return Math.min(floored, MAX_ASK_CHARS);
}

function inSelectWindow(options: readonly unknown[], option: string): boolean {
  const limit = Math.min(options.length, MAX_ASK_ITEMS);
  for (let i = 0; i < limit; i += 1) {
    if (Object.hasOwn(options, i) && options[i] === option) return true;
  }
  return false;
}

function truncateUtf16(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let cut = maxChars;
  if (cut > 0) {
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }
  return text.slice(0, cut);
}

function cleanBoundedText(raw: string, clean: (text: string) => string, maxChars: number): string | null {
  const cleaned = clean(raw);
  if (typeof cleaned !== 'string') return null;
  const out = truncateUtf16(stripLoneSurrogates(cleaned).trim(), maxChars);
  return out ? out : null;
}

function readCleanOptions(options: AskTextOptions | undefined): {
  clean: (text: string) => string;
  maxChars: number;
} {
  const rawClean = isPlainObj(options) ? ownField(options, 'clean') : undefined;
  const rawMax = isPlainObj(options) ? ownField(options, 'maxChars') : undefined;
  const clean: (text: string) => string =
    typeof rawClean === 'function' ? (text: string) => String(Reflect.apply(rawClean, undefined, [text]) ?? '') : stripControls;
  return { clean, maxChars: normalizeMaxChars(rawMax) };
}

function selectAnswer(
  dialog: object,
  option: unknown,
  clean: (text: string) => string,
  maxChars: number,
): string | null {
  const rawOptions = ownField(dialog, 'options');
  if (typeof option !== 'string' || !Array.isArray(rawOptions) || !inSelectWindow(rawOptions, option)) {
    return null;
  }
  return cleanBoundedText(option, clean, maxChars);
}

export function askMethod(dialog: AskDialog | null | undefined): AskMethod | null {
  if (!isPlainObj(dialog)) return null;
  const method = ownField(dialog, 'method');
  return method === 'confirm' || method === 'select' || method === 'input' ? method : null;
}

/** The words that answer `dialog` with `choice`, or null when the choice does
 * not fit the dialog (an option it never offered, an empty value). */
export function askAnswerText(dialog: AskDialog | null | undefined, choice: AskChoice, options: AskTextOptions = {}): string | null {
  if (!isPlainObj(choice) || !isPlainObj(dialog)) return null;
  const method = askMethod(dialog);
  if (method === null) return null;
  const kind = ownField(choice, 'kind');
  if (kind === 'cancel') return method === 'confirm' ? 'no' : 'cancel';
  if (method === 'confirm' && kind === 'confirm') {
    const confirmed = ownField(choice, 'confirmed');
    return typeof confirmed === 'boolean' ? (confirmed ? 'yes' : 'no') : null;
  }
  const { clean, maxChars } = readCleanOptions(options);
  if (method === 'select' && kind === 'select') {
    return selectAnswer(dialog, ownField(choice, 'option'), clean, maxChars);
  }
  if (method === 'input' && kind === 'input') {
    const value = ownField(choice, 'value');
    return typeof value === 'string' ? cleanBoundedText(value, clean, maxChars) : null;
  }
  return null;
}

/** The items a dialog's picker shows (value = what `askAnswerText` is given). */
export function askItems(dialog: AskDialog | null | undefined, options: AskTextOptions = {}): { value: string; label: string }[] {
  const method = askMethod(dialog);
  if (method === 'confirm') {
    return [
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No' },
    ];
  }
  const rawOptions = isPlainObj(dialog) ? ownField(dialog, 'options') : undefined;
  if (method === 'select' && Array.isArray(rawOptions)) {
    const { clean, maxChars } = readCleanOptions(options);
    const out: { value: string; label: string }[] = [];
    const limit = Math.min(rawOptions.length, MAX_ASK_ITEMS);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.hasOwn(rawOptions, i)) continue;
      const option: unknown = rawOptions[i];
      if (typeof option !== 'string') continue;
      const label = cleanBoundedText(option, clean, maxChars);
      if (label) out.push({ value: option, label });
    }
    return out;
  }
  return [];
}

/** One button a tap frontend shows: its label and the words it sends. */
export type AskButton = Readonly<{ label: string; text: string; cancel: boolean }>;

/** The buttons that answer `dialog` by tap: Yes / No for a confirm, one per
 * option plus Cancel for a select. An input has none here (it takes a field;
 * answer it with `askAnswerText(dialog, { kind: 'input', value })`). */
export function askButtons(dialog: AskDialog | null | undefined, options: AskTextOptions = {}): AskButton[] {
  const method = askMethod(dialog);
  if (method === 'confirm') {
    return [
      { label: 'Yes', text: 'yes', cancel: false },
      { label: 'No', text: 'no', cancel: false },
    ];
  }
  if (method !== 'select') return [];
  const out: AskButton[] = [];
  for (const item of askItems(dialog, options)) {
    const text = askAnswerText(dialog, { kind: 'select', option: item.value }, options);
    if (text !== null && item.label.trim()) out.push({ label: item.label, text, cancel: false });
  }
  out.push({ label: 'Cancel', text: 'cancel', cancel: true });
  return out;
}
