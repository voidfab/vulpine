const MAX_PASSES = 32;

// oxlint-disable-next-line no-control-regex
const PRE_STRIP_CTRL_RE = /[\x00-\x06\x08\x0e-\x1a\x1c-\x1f\x7f-\x8f\x91-\x97\x99\x9a\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]|\u034f/gu;
// oxlint-disable-next-line no-control-regex
const OSC_RE = /(?:\x1b\]|\u009d)[^\x07\x1b\u0090\u0098\u009c\u009d\u009e\u009f]*(?:\x07|\x1b\\|\u009c)/g;
// oxlint-disable-next-line no-control-regex
const STR_SEQ_RE = /(?:\x1b[PX^_k]|[\u0090\u0098\u009e\u009f])[^\x1b\u0090\u0098\u009c\u009d\u009e\u009f]*(?:\x1b\\|\u009c)/g;
// oxlint-disable-next-line no-control-regex
const CSI_RE = /(?:\x1b\[|\u009b)[0-?]*[ -/]*[@-~]/g;
// oxlint-disable-next-line no-control-regex
const STRAY_ESC_NON_INTRO_RE = /\x1b(?:[ -/]+[0-~]|(?![[\]\\PX^_k])[0-~])/g;
// oxlint-disable-next-line no-control-regex
const UNTERMINATED_SEQ_RE = /(?:\x1b\]|\u009d)[^\x07\x1b\u0090\u0098\u009c\u009d\u009e\u009f]*$|(?:\x1b[PX^_k]|[\u0090\u0098\u009e\u009f])[^\x1b\u0090\u0098\u009c\u009d\u009e\u009f]*$|(?:\x1b\[|\u009b)[0-?]*[ -/]*$|\x1b[ -/]*$/g;
// oxlint-disable-next-line no-control-regex
const STRAY_ESC_RE = /\x1b[ -/]*[0-~]/g;
const WHITESPACE_CTRL_RE = /[\r\n\t\f\v\u2028\u2029]+/g;
const MULTILINE_LINEBREAK_RE = /\r\n?|\u2028|\u2029/g;
const MULTILINE_INLINE_WS_RE = /[\t\f\v]+/g;
// oxlint-disable-next-line no-control-regex
const UNSAFE_CTRL_RE = /[\x00-\x1f\x7f-\x9f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]|\u034f/u;
// oxlint-disable-next-line no-control-regex
const UNSAFE_CTRL_GLOBAL_RE = /[\x00-\x1f\x7f-\x9f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]|\u034f/gu;
// oxlint-disable-next-line no-control-regex
const UNSAFE_CTRL_MULTILINE_RE = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]|\u034f/u;
// oxlint-disable-next-line no-control-regex
const UNSAFE_CTRL_MULTILINE_GLOBAL_RE = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]|\u034f/gu;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LONE_SURROGATE_GLOBAL_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export type StripControlsOptions = {
  multiline?: boolean;
  collapseWhitespace?: boolean;
};

export function clip(text: string, max: number): string {
  if (typeof text !== 'string' || !Number.isFinite(max)) return '';
  const limit = Math.floor(max);
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  let cut = limit - 1;
  if (cut > 0) {
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }
  return `${text.slice(0, cut).trimEnd()}…`;
}

export function hasLoneSurrogate(text: string): boolean {
  return typeof text === 'string' && LONE_SURROGATE_RE.test(text);
}

export function stripLoneSurrogates(text: string, replacement = ''): string {
  if (typeof text !== 'string') return '';
  return LONE_SURROGATE_RE.test(text) ? text.replace(LONE_SURROGATE_GLOBAL_RE, replacement) : text;
}

export function hasUnsafeControl(text: string, options?: { multiline?: boolean }): boolean {
  if (typeof text !== 'string') return false;
  const ctrlRe = options?.multiline ? UNSAFE_CTRL_MULTILINE_RE : UNSAFE_CTRL_RE;
  return ctrlRe.test(text) || LONE_SURROGATE_RE.test(text);
}

function stripEscapeSequences(input: string): string {
  let out = input.replace(PRE_STRIP_CTRL_RE, '').replace(LONE_SURROGATE_GLOBAL_RE, '');
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    let next = out.replace(OSC_RE, '').replace(STR_SEQ_RE, '').replace(CSI_RE, '');
    if (next === out) next = out.replace(STRAY_ESC_NON_INTRO_RE, '');
    if (next === out) next = out.replace(UNTERMINATED_SEQ_RE, '');
    if (next === out) next = out.replace(STRAY_ESC_RE, '');
    if (next === out) break;
    out = next;
  }
  return out.replace(STRAY_ESC_RE, '');
}

function finalizeStripped(input: string, multiline: boolean, collapseWhitespace: boolean): string {
  if (multiline) {
    let out = input.replace(MULTILINE_LINEBREAK_RE, '\n');
    if (collapseWhitespace) out = out.replace(MULTILINE_INLINE_WS_RE, ' ');
    return out.replace(UNSAFE_CTRL_MULTILINE_GLOBAL_RE, '');
  }
  if (!collapseWhitespace) return input.replace(UNSAFE_CTRL_GLOBAL_RE, '');
  return input
    .replace(WHITESPACE_CTRL_RE, ' ')
    .replace(UNSAFE_CTRL_GLOBAL_RE, '')
    .replace(/ {2,}/g, ' ');
}

export function stripControls(text: string, options?: StripControlsOptions): string {
  if (typeof text !== 'string') return '';
  const multiline = options?.multiline === true;
  const collapseWhitespace = options?.collapseWhitespace ?? true;
  if (!hasUnsafeControl(text, { multiline }) && (multiline || !collapseWhitespace || !text.includes('  '))) {
    return text;
  }
  return finalizeStripped(stripEscapeSequences(text), multiline, collapseWhitespace);
}

export function cleanBounded(text: unknown, max: number): string {
  if (typeof text !== 'string') return '';
  return clip(stripControls(text).trim(), max);
}
