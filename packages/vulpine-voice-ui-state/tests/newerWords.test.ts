import { describe, expect, test } from 'bun:test';

import { blockText, progressModel, statusModel, worstState, type PanelBlock, type PanelState } from '../src';

const NEWER = 'glowing' as PanelState;

describe('a panel state newer than this build', () => {
  test('blockText names it in plain words, never "undefined"', () => {
    const block: PanelBlock = {
      type: 'status.v1',
      items: [
        { label: 'host one', state: 'ok' },
        { label: 'host two', state: NEWER },
      ],
    };
    const text = blockText(block);
    expect(text).not.toContain('undefined');
    expect(text).not.toContain('glowing');
    expect(text).toBe('1 ok, 1 not understood by this build: host two');
  });

  test('worstState ranks it above ok and below a warning', () => {
    expect(worstState(['ok', NEWER, 'done'])).toBe(NEWER);
    expect(worstState([NEWER, 'warn'])).toBe('warn');
    expect(worstState(['pending', NEWER])).toBe(NEWER);
  });

  test('the status and progress models say it in plain words, never the raw word', () => {
    const status = statusModel({ type: 'status.v1', items: [{ label: 'host two', state: NEWER }] });
    expect(status.summary[0].text).toBe('1 not understood by this build');
    expect(status.items[0].word).toBe('not understood by this build');
    const progress = progressModel({ type: 'progress.v1', steps: [{ label: 'build', state: NEWER }] });
    expect(progress.steps[0].word).toBe('not understood by this build');
  });
});
