import { describe, expect, test } from 'bun:test';
import { askAnswerText, askButtons, askItems, askMethod, MAX_ASK_ITEMS } from '../src';

describe('ask-back answers', () => {
  test('a confirm is Yes / No, sent as yes / no; cancel is no', () => {
    const ask = { method: 'confirm', options: [] };
    expect(askButtons(ask)).toEqual([
      { label: 'Yes', text: 'yes', cancel: false },
      { label: 'No', text: 'no', cancel: false },
    ]);
    expect(askAnswerText(ask, { kind: 'confirm', confirmed: true })).toBe('yes');
    expect(askAnswerText(ask, { kind: 'cancel' })).toBe('no');
  });

  test('a select is one button per option, each sending its exact text, plus Cancel', () => {
    const ask = { method: 'select', options: ['Kitchen lights', 'Hall lamp'] };
    expect(askButtons(ask)).toEqual([
      { label: 'Kitchen lights', text: 'Kitchen lights', cancel: false },
      { label: 'Hall lamp', text: 'Hall lamp', cancel: false },
      { label: 'Cancel', text: 'cancel', cancel: true },
    ]);
    expect(askAnswerText(ask, { kind: 'select', option: 'Porch' })).toBeNull();
  });

  test('an input has no buttons; its value is trimmed and cut, empty sends nothing', () => {
    const ask = { method: 'input', options: [] };
    expect(askButtons(ask)).toEqual([]);
    expect(askAnswerText(ask, { kind: 'input', value: '  ten minutes ' })).toBe('ten minutes');
    expect(askAnswerText(ask, { kind: 'input', value: '   ' })).toBeNull();
    expect(askAnswerText(ask, { kind: 'input', value: 'abcdef' }, { maxChars: 3 })).toBe('abc');
    expect(askAnswerText(ask, { kind: 'cancel' })).toBe('cancel');
  });

  test('an unknown method answers nothing; a frontend cleaner applies to labels and text', () => {
    expect(askMethod({ method: 'poll', options: [] })).toBeNull();
    expect(askButtons({ method: 'poll', options: ['a'] })).toEqual([]);
    const upper = { clean: (text: string) => text.toUpperCase() };
    expect(askItems({ method: 'select', options: ['a'] }, upper)).toEqual([{ value: 'a', label: 'A' }]);
    const many = { method: 'select', options: Array.from({ length: 80 }, (_, i) => `o${i}`) };
    expect(askItems(many).length).toBe(MAX_ASK_ITEMS);
  });
});
