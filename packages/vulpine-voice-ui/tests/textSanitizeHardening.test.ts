import { describe, expect, test } from 'bun:test';
import { hasUnsafeControl } from '@voidfab/vulpine-voice-ui-state';

import { cleanUiText, sanitizeUiText } from '../src/textSanitize';

describe('textSanitize multi-pass ANSI, Screen title, C1, bidi, and zero-width hardening', () => {
  test('defeats nested CSI-in-OSC, OSC-in-CSI, nested OSC, and multi-layer DCS/OSC/CSI smuggling', () => {
    expect(sanitizeUiText('\x1b]0;\x1b[31mtitle\x07Visible')).toBe('Visible');
    expect(sanitizeUiText('\x1b]0;\x1b[31mtitle\x1b\\Visible')).toBe('Visible');
    expect(sanitizeUiText('\x1b[\x1b]0;title\x0731mRed')).toBe('Red');
    expect(sanitizeUiText('\x1b\x1b]0;title\x07[31mRed')).toBe('Red');
    expect(sanitizeUiText('\x1b\x1b[0m]0;evil\x07Safe')).toBe('Safe');
    expect(sanitizeUiText('\x1b]0;outer\x1b]2;inner\x07rest\x07Safe')).toBe('Safe');
    expect(sanitizeUiText('\x1bPouter\x1b]0;mid\x1b[31minner\x07after\x1b\\Safe')).toBe('Safe');
    expect(sanitizeUiText('\x1b[\x1b]0;\x1b[32mhi\x0731mSafe')).toBe('Safe');
    expect(sanitizeUiText('\x1b[\x1bPfoo\x1b\\31mRed')).toBe('Red');
  });

  test('strips DCS, SOS, PM, APC, Screen title, and stray ESC sequences including nested forms', () => {
    expect(sanitizeUiText('\x1bPdcs payload\x1b\\A')).toBe('A');
    expect(sanitizeUiText('\u0090c1 dcs\u009cB')).toBe('B');
    expect(sanitizeUiText('\x1bXsos payload\x1b\\C')).toBe('C');
    expect(sanitizeUiText('\u0098c1 sos\u009cD')).toBe('D');
    expect(sanitizeUiText('\x1b^pm payload\x1b\\E')).toBe('E');
    expect(sanitizeUiText('\u009ec1 pm\u009cF')).toBe('F');
    expect(sanitizeUiText('\x1b_apc payload\x1b\\G')).toBe('G');
    expect(sanitizeUiText('\u009fc1 apc\u009cH')).toBe('H');
    expect(sanitizeUiText('\x1bkscreen title\x1b\\Visible')).toBe('Visible');
    expect(sanitizeUiText('\x1bkscreen title\u009cVisible')).toBe('Visible');
    expect(sanitizeUiText('\x1bkwin\x1b[31mtitle\x1b\\Visible')).toBe('Visible');
    expect(sanitizeUiText('\x1b[\x1bkwin\x1b\\31mVisible')).toBe('Visible');
    expect(sanitizeUiText('\x1b\x1b[0mktitle\x1b\\Visible')).toBe('Visible');
    expect(sanitizeUiText('ok\x1bkunterminated')).toBe('ok');
    expect(sanitizeUiText('a\x1b(Bb\x1b7c\x1b8d\x1bce\x1b\\f\x1b')).toBe('abcdef');
    expect(sanitizeUiText('\x1b\x1bc[31mRed')).toBe('Red');
    expect(sanitizeUiText('\x1b]0;\x1bcfoo\x1b\\Visible')).toBe('Visible');
  });

  test('strips C0/C1 controls, bidi overrides/isolates, zero-width/BOM, and invisible-split CSI', () => {
    const bidiAndZw =
      '\u00ad\u061c\u200b\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2060\u2066\u2067\u2068\u2069\ufeff';
    expect(sanitizeUiText(`alpha${bidiAndZw}beta`)).toBe('alphabeta');
    expect(hasUnsafeControl(sanitizeUiText(`alpha${bidiAndZw}beta`))).toBe(false);

    const c1 = '\u0080\u0084\u0085\u008f\u0091\u0097\u0099\u009a\u009c';
    expect(sanitizeUiText(`left${c1}right`)).toBe('leftright');

    expect(sanitizeUiText('\x1b\u200b[31mRed')).toBe('Red');
    expect(sanitizeUiText('\x1b\u2060[31mRed')).toBe('Red');
    expect(sanitizeUiText('\x1b\u00ad[31mRed')).toBe('Red');
    expect(sanitizeUiText('\x1b\x00[\u202e31mRed')).toBe('Red');
    expect(sanitizeUiText('ok\x1b]0;outer\x1bP1$rinner')).toBe('ok');
    expect(sanitizeUiText('line1\n\t\r\u2028\u2029line2', false)).toBe('line1line2');
    expect(sanitizeUiText('line1\n\t\r\u2028\u2029line2', true)).toBe('line1 line2');
    expect(sanitizeUiText('\ufeffLine 1\u2060\r\n\x1b[31mLine\u00ad 2', { multiline: true })).toBe('Line 1\nLine 2');
    expect(sanitizeUiText('Benign text 123')).toBe('Benign text 123');
    expect(cleanUiText('\ufeff  \x1b]0;\x1b[31mtitle\x07Hello\u200b\u2060\u00ad   world  ', 20)).toBe('Hello world');
    expect(cleanUiText('abc😀def', 5)).toBe('abc…');
  });

  test('stays bounded and control-free past MAX_PASSES nesting and on adversarial unterminated runs', () => {
    const deep = `${'\x1b]0;'.repeat(24)}payload${'\x07'.repeat(24)}Safe`;
    const cleanedDeep = sanitizeUiText(deep);
    expect(hasUnsafeControl(cleanedDeep)).toBe(false);
    expect(cleanedDeep.endsWith('Safe')).toBe(true);

    const untermOsc = `${'\u009d'.repeat(2_000)}tail`;
    const untermDcs = `${'\u0090'.repeat(2_000)}tail`;
    expect(hasUnsafeControl(sanitizeUiText(untermOsc))).toBe(false);
    expect(hasUnsafeControl(sanitizeUiText(untermDcs))).toBe(false);
  });

  test('guards non-string inputs cleanly', () => {
    const nonStrings: readonly unknown[] = [null, undefined, 0, 42, true, false, {}, ['a'], Symbol('x')];
    for (const value of nonStrings) {
      expect(sanitizeUiText(value)).toBe('');
      expect(sanitizeUiText(value, true)).toBe('');
      expect(cleanUiText(value, 32)).toBe('');
    }
    expect(cleanUiText('hello', Number.NaN)).toBe('');
    expect(cleanUiText('hello', Number.POSITIVE_INFINITY)).toBe('');
    expect(cleanUiText('hello', Number.NEGATIVE_INFINITY)).toBe('');
    expect(cleanUiText('hello', 0)).toBe('');
    expect(cleanUiText('hello', -1)).toBe('');
    expect(cleanUiText('hello', 0.5)).toBe('');
    expect(cleanUiText('hello', 3.9)).toBe('he…');
    expect(cleanUiText('hello')).toBe('hello');
  });
});
