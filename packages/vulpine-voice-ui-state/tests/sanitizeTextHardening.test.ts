import { describe, expect, test } from 'bun:test';

import { cleanBounded, hasUnsafeControl, stripControls } from '../src/sanitizeText';

function rawStrip(value: unknown): unknown {
  return Reflect.apply(stripControls, undefined, [value]);
}

function rawHasUnsafe(value: unknown): unknown {
  return Reflect.apply(hasUnsafeControl, undefined, [value]);
}

describe('sanitizeText multi-pass ANSI, Screen title, C1, bidi, and zero-width hardening', () => {
  test('defeats nested CSI-in-OSC, OSC-in-CSI, nested OSC, and multi-layer DCS/OSC/CSI smuggling', () => {
    expect(stripControls('\x1b]0;\x1b[31mtitle\x07Visible')).toBe('Visible');
    expect(stripControls('\x1b]0;\x1b[31mtitle\x1b\\Visible')).toBe('Visible');
    expect(stripControls('\x1b[\x1b]0;title\x0731mRed')).toBe('Red');
    expect(stripControls('\x1b\x1b]0;title\x07[31mRed')).toBe('Red');
    expect(stripControls('\x1b\x1b[0m]0;evil\x07Safe')).toBe('Safe');
    expect(stripControls('\x1b]0;outer\x1b]2;inner\x07rest\x07Safe')).toBe('Safe');
    expect(stripControls('\x1bPouter\x1b]0;mid\x1b[31minner\x07after\x1b\\Safe')).toBe('Safe');
    expect(stripControls('\x1b[\x1b]0;\x1b[32mhi\x0731mSafe')).toBe('Safe');
    expect(stripControls('\x1b[\x1bPfoo\x1b\\31mRed')).toBe('Red');
    expect(stripControls('\x1b]0;outer\x1bP1$rinner')).toBe('');
    expect(stripControls('ok\x1b]0;outer\x1bP1$rinner')).toBe('ok');
    expect(stripControls('\x1b]0;outer\u0090dcs\u009crest\x07Visible')).toBe('Visible');
    expect(stripControls('\x1b]0;outer\u0098sos\u009crest\x07Visible')).toBe('Visible');
    expect(stripControls('\x1b]0;outer\u009epm\u009crest\x07Visible')).toBe('Visible');
    expect(stripControls('\x1b]0;outer\u009fapc\u009crest\x07Visible')).toBe('Visible');
    expect(stripControls('\x1bPouter\u009d0;inner\u009crest\x1b\\Visible')).toBe('Visible');
    expect(stripControls('\x1b]0;outer\x1b')).toBe('');
    expect(stripControls('ok\x1b]0;outer\x1b(')).toBe('ok');
  });

  test('strips DCS, SOS, PM, APC, Screen title, and stray ESC sequences including nested forms', () => {
    expect(stripControls('\x1bPdcs payload\x1b\\A')).toBe('A');
    expect(stripControls('\u0090c1 dcs\u009cB')).toBe('B');
    expect(stripControls('\x1bXsos payload\x1b\\C')).toBe('C');
    expect(stripControls('\u0098c1 sos\u009cD')).toBe('D');
    expect(stripControls('\x1b^pm payload\x1b\\E')).toBe('E');
    expect(stripControls('\u009ec1 pm\u009cF')).toBe('F');
    expect(stripControls('\x1b_apc payload\x1b\\G')).toBe('G');
    expect(stripControls('\u009fc1 apc\u009cH')).toBe('H');
    expect(stripControls('\x1bkscreen title\x1b\\Visible')).toBe('Visible');
    expect(stripControls('\x1bkscreen title\u009cVisible')).toBe('Visible');
    expect(stripControls('\x1bkwin\x1b[31mtitle\x1b\\Visible')).toBe('Visible');
    expect(stripControls('\x1b[\x1bkwin\x1b\\31mVisible')).toBe('Visible');
    expect(stripControls('\x1b\x1b[0mktitle\x1b\\Visible')).toBe('Visible');
    expect(stripControls('ok\x1bkunterminated')).toBe('ok');
    expect(stripControls('a\x1b(Bb\x1b7c\x1b8d\x1bce\x1b\\f\x1b')).toBe('abcdef');
    expect(stripControls('\x1b\x1bc[31mRed')).toBe('Red');
    expect(stripControls('\x1b]0;\x1bcfoo\x1b\\Visible')).toBe('Visible');
  });

  test('strips C0/C1 controls, bidi overrides/isolates, zero-width/BOM, and invisible-split CSI', () => {
    const bidiAndZw =
      '\u00ad\u061c\u200b\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2060\u2066\u2067\u2068\u2069\ufeff';
    expect(hasUnsafeControl(bidiAndZw)).toBe(true);
    expect(hasUnsafeControl('a\u2060b')).toBe(true);
    expect(hasUnsafeControl('a\u00adb')).toBe(true);
    expect(stripControls(`alpha${bidiAndZw}beta`)).toBe('alphabeta');
    expect(hasUnsafeControl(stripControls(`alpha${bidiAndZw}beta`))).toBe(false);

    const c1 = '\u0080\u0084\u0085\u008f\u0091\u0097\u0099\u009a\u009c';
    expect(hasUnsafeControl(c1)).toBe(true);
    expect(stripControls(`left${c1}right`)).toBe('leftright');

    expect(stripControls('line1\n\t\r\f\v\u2028\u2029line2')).toBe('line1 line2');
    expect(stripControls('\x1b\u200b[31mRed')).toBe('Red');
    expect(stripControls('\x1b\u2060[31mRed')).toBe('Red');
    expect(stripControls('\x1b\u00ad[31mRed')).toBe('Red');
    expect(stripControls('\x1b\x00[\u202e31mRed')).toBe('Red');
    expect(cleanBounded('\ufeff  \x1b]0;\x1b[31mtitle\x07Hello\u200b\u2060\u00ad world  ', 20)).toBe('Hello world');
  });

  test('multiline mode preserves newlines and benign identity while stripping controls and invisibles', () => {
    expect(hasUnsafeControl('line1\nline2', { multiline: true })).toBe(false);
    expect(hasUnsafeControl('line1\n\u2060line2', { multiline: true })).toBe(true);
    expect(hasUnsafeControl('line1\n\u00adline2', { multiline: true })).toBe(true);
    expect(stripControls('Line 1\n  indented\nLine 3', { multiline: true })).toBe('Line 1\n  indented\nLine 3');
    expect(
      stripControls('\ufeff\x1b]0;\x1b[31mhdr\x07Line\u200b 1\r\n\u202eLine\u2060\u00ad\t2\u2028Line 3\x00', {
        multiline: true,
      }),
    ).toBe('Line 1\nLine 2\nLine 3');
  });

  test('stays bounded and control-free past MAX_PASSES nesting and on adversarial unterminated runs', () => {
    const deep = `${'\x1b]0;'.repeat(24)}payload${'\x07'.repeat(24)}Safe`;
    const cleanedDeep = stripControls(deep);
    expect(hasUnsafeControl(cleanedDeep)).toBe(false);
    expect(cleanedDeep.endsWith('Safe')).toBe(true);

    const untermOsc = `${'\u009d'.repeat(2_000)}tail`;
    const untermDcs = `${'\u0090'.repeat(2_000)}tail`;
    expect(hasUnsafeControl(stripControls(untermOsc))).toBe(false);
    expect(hasUnsafeControl(stripControls(untermDcs))).toBe(false);
  });

  test('guards non-string inputs cleanly across all exported functions', () => {
    const nonStrings: readonly unknown[] = [null, undefined, 0, 42, true, false, {}, ['a'], Symbol('x')];
    for (const value of nonStrings) {
      expect(rawHasUnsafe(value)).toBe(false);
      expect(rawStrip(value)).toBe('');
      expect(cleanBounded(value, 32)).toBe('');
    }
    expect(cleanBounded('hello', Number.NaN)).toBe('');
    expect(cleanBounded('hello', -1)).toBe('');
    expect(cleanBounded('hello', 0)).toBe('');
  });
});
