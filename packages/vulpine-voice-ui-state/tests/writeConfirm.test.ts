import { describe, expect, test } from 'bun:test';

import {
  NOTHING_SENT_YET,
  nextWriteStep,
  planWords,
  refusedReceipt,
  WRITE_IDLE,
  writeOpen,
  type WritePlan,
} from '../src/index';

const plan: WritePlan = {
  id: 'advance-bake-4',
  title: 'Advance bake-4',
  words: 'Advance pipeline bake-4 to its next step.',
  confirmLabel: 'Confirm advance',
};

describe('nextWriteStep', () => {
  test('a press asks; Keep sends nothing; Confirm sends; the answer settles with a receipt', () => {
    const asking = nextWriteStep(WRITE_IDLE, { kind: 'ask', plan });
    expect(asking).toEqual({ kind: 'asking', plan });
    expect(nextWriteStep(asking, { kind: 'keep' })).toEqual(WRITE_IDLE);
    const sending = nextWriteStep(asking, { kind: 'confirm' });
    expect(sending).toEqual({ kind: 'sending', plan });
    expect(writeOpen(sending)).toBe(false);
    const settled = nextWriteStep(sending, { kind: 'settle', receipt: { ok: true, words: 'Advanced.' } });
    expect(settled).toEqual({ kind: 'idle', receipt: { ok: true, words: 'Advanced.', planId: 'advance-bake-4' } });
  });

  test('one write at a time: an ask while sending is refused; stray events change nothing', () => {
    const sending = nextWriteStep(nextWriteStep(WRITE_IDLE, { kind: 'ask', plan }), { kind: 'confirm' });
    const other = { ...plan, id: 'mark-seen-all' };
    expect(nextWriteStep(sending, { kind: 'ask', plan: other })).toBe(sending);
    expect(nextWriteStep(sending, { kind: 'keep' })).toBe(sending);
    expect(nextWriteStep(WRITE_IDLE, { kind: 'confirm' })).toBe(WRITE_IDLE);
    expect(nextWriteStep(WRITE_IDLE, { kind: 'settle', receipt: { ok: true, words: 'x' } })).toBe(WRITE_IDLE);
  });

  test('the plan always ends by saying nothing is sent yet, once', () => {
    expect(planWords('Advance bake-4.')).toBe(`Advance bake-4. ${NOTHING_SENT_YET}`);
    expect(planWords(`Advance bake-4. ${NOTHING_SENT_YET}`)).toBe(`Advance bake-4. ${NOTHING_SENT_YET}`);
    expect(refusedReceipt(new Error('door_unreachable'))).toEqual({ ok: false, words: 'Not done: door_unreachable' });
  });
});
