import { describe, expect, test } from 'bun:test';

import {
  MAX_ASK_CHARS,
  MAX_ASK_ITEMS,
  askAnswerText,
  askButtons,
  askItems,
  type AskDialog,
  type AskTextOptions,
} from '../src';
import { stripControls } from '../src/sanitizeText';

function rawAskAnswer(dialog: unknown, choice: unknown, options?: unknown): unknown {
  return Reflect.apply(
    askAnswerText,
    undefined,
    options === undefined ? [dialog, choice] : [dialog, choice, options],
  );
}

describe('ask-dialog fail-closed security hardening', () => {
  test('confirm requires strict boolean and fails closed on truthy/falsy non-booleans', () => {
    const confirmDialog: AskDialog = { method: 'confirm', options: [] };
    expect(askAnswerText(confirmDialog, { kind: 'confirm', confirmed: true })).toBe('yes');
    expect(askAnswerText(confirmDialog, { kind: 'confirm', confirmed: false })).toBe('no');

    const badValues: readonly unknown[] = ['false', 'true', 'yes', '', 1, 0, {}, [], null, undefined];
    for (const confirmed of badValues) {
      expect(rawAskAnswer(confirmDialog, { kind: 'confirm', confirmed })).toBeNull();
    }
  });

  test('select enforces MAX_ASK_ITEMS window and strict string option type', () => {
    const options = Array.from({ length: MAX_ASK_ITEMS + 10 }, (_, i) => `opt-${i}`);
    const selectDialog: AskDialog = { method: 'select', options };

    expect(askAnswerText(selectDialog, { kind: 'select', option: 'opt-0' })).toBe('opt-0');
    expect(askAnswerText(selectDialog, { kind: 'select', option: `opt-${MAX_ASK_ITEMS - 1}` })).toBe(
      `opt-${MAX_ASK_ITEMS - 1}`,
    );
    expect(askAnswerText(selectDialog, { kind: 'select', option: `opt-${MAX_ASK_ITEMS}` })).toBeNull();
    expect(askAnswerText(selectDialog, { kind: 'select', option: `opt-${MAX_ASK_ITEMS + 9}` })).toBeNull();

    const hostileDialog = { method: 'select', options: [null, 1, {}, 'ok'] };
    expect(rawAskAnswer(hostileDialog, { kind: 'select', option: null })).toBeNull();
    expect(rawAskAnswer(hostileDialog, { kind: 'select', option: 1 })).toBeNull();
    expect(rawAskAnswer(hostileDialog, { kind: 'select', option: undefined })).toBeNull();
    expect(rawAskAnswer(hostileDialog, { kind: 'select', option: 'ok' })).toBe('ok');
  });

  test('input requires strict string value and fails closed otherwise', () => {
    const inputDialog: AskDialog = { method: 'input', options: [] };
    expect(askAnswerText(inputDialog, { kind: 'input', value: '  hello  ' })).toBe('hello');

    const badValues: readonly unknown[] = [null, undefined, 42, true, {}, ['x']];
    for (const value of badValues) {
      expect(rawAskAnswer(inputDialog, { kind: 'input', value })).toBeNull();
    }
  });

  test('maxChars normalizes non-finite, non-positive, fractional, non-number, and oversized bounds', () => {
    const inputDialog: AskDialog = { method: 'input', options: [] };
    const oversized = 'a'.repeat(MAX_ASK_CHARS + 50);

    const fallbackCases: readonly unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -10,
      0.5,
      '10',
      null,
      undefined,
    ];
    for (const maxChars of fallbackCases) {
      const answer = rawAskAnswer(inputDialog, { kind: 'input', value: oversized }, { maxChars });
      expect(typeof answer === 'string' ? answer.length : -1).toBe(MAX_ASK_CHARS);
    }

    expect(askAnswerText(inputDialog, { kind: 'input', value: oversized }, { maxChars: MAX_ASK_CHARS + 500 })?.length).toBe(
      MAX_ASK_CHARS,
    );
    expect(askAnswerText(inputDialog, { kind: 'input', value: 'abcdef' }, { maxChars: 3.9 })).toBe('abc');

    const selectDialog: AskDialog = { method: 'select', options: [oversized] };
    expect(askItems(selectDialog, { maxChars: Number.NaN })[0]?.label.length).toBe(MAX_ASK_CHARS);
    expect(askItems(selectDialog, { maxChars: 0 })[0]?.label.length).toBe(MAX_ASK_CHARS);
    expect(askItems(selectDialog, { maxChars: -5 })[0]?.label.length).toBe(MAX_ASK_CHARS);
    expect(askItems(selectDialog, { maxChars: Number.POSITIVE_INFINITY })[0]?.label.length).toBe(MAX_ASK_CHARS);
    expect(askItems(selectDialog, { maxChars: 4.7 })[0]?.label).toBe('aaaa');
    expect(askItems(selectDialog, { maxChars: MAX_ASK_CHARS + 100 })[0]?.label.length).toBe(MAX_ASK_CHARS);
  });

  test('askItems and askButtons omit blank or control-only select options after cleaning', () => {
    const selectDialog: AskDialog = {
      method: 'select',
      options: ['   ', '\x1b[31m\u200b\u202e', '  Kitchen  ', '\x1b]0;title\x07Hall\x1b[0m'],
    };
    const cleanOpts: AskTextOptions = { clean: stripControls };

    expect(askItems(selectDialog, cleanOpts)).toEqual([
      { value: '  Kitchen  ', label: 'Kitchen' },
      { value: '\x1b]0;title\x07Hall\x1b[0m', label: 'Hall' },
    ]);
    expect(askButtons(selectDialog, cleanOpts)).toEqual([
      { label: 'Kitchen', text: 'Kitchen', cancel: false },
      { label: 'Hall', text: 'Hall', cancel: false },
      { label: 'Cancel', text: 'cancel', cancel: true },
    ]);
  });

  test('options.clean defaults to stripControls while preserving custom clean callbacks', () => {
    const selectDialog: AskDialog = {
      method: 'select',
      options: ['\x1b[31m\u200b\u202e', '\x1b]0;title\x07Hall\x1b[0m', '  Kitchen\u200b  '],
    };
    const inputDialog: AskDialog = { method: 'input', options: [] };

    expect(askItems(selectDialog)).toEqual([
      { value: '\x1b]0;title\x07Hall\x1b[0m', label: 'Hall' },
      { value: '  Kitchen\u200b  ', label: 'Kitchen' },
    ]);
    expect(askButtons(selectDialog)).toEqual([
      { label: 'Hall', text: 'Hall', cancel: false },
      { label: 'Kitchen', text: 'Kitchen', cancel: false },
      { label: 'Cancel', text: 'cancel', cancel: true },
    ]);
    expect(askAnswerText(selectDialog, { kind: 'select', option: '\x1b[31m\u200b\u202e' })).toBeNull();
    expect(askAnswerText(selectDialog, { kind: 'select', option: '\x1b]0;title\x07Hall\x1b[0m' })).toBe('Hall');
    expect(askAnswerText(inputDialog, { kind: 'input', value: '\x1b[31mhello\u202e\x1b[0m' })).toBe('hello');
    expect(askAnswerText(inputDialog, { kind: 'input', value: '\x1b[31m\u200b' })).toBeNull();

    const custom: AskTextOptions = { clean: (text) => `[${text.toUpperCase()}]` };
    expect(askAnswerText(inputDialog, { kind: 'input', value: 'ok' }, custom)).toBe('[OK]');
    expect(askItems({ method: 'select', options: ['ok'] }, custom)).toEqual([{ value: 'ok', label: '[OK]' }]);
    expect(askButtons({ method: 'select', options: ['ok'] }, custom)).toEqual([
      { label: '[OK]', text: '[OK]', cancel: false },
      { label: 'Cancel', text: 'cancel', cancel: true },
    ]);
  });
});
