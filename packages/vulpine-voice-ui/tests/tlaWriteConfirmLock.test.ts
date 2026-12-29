import { describe, expect, test } from 'bun:test';

import type { WritePlan, WriteReceipt, WriteStep } from '@voidfab/vulpine-voice-ui-state';
import { ANOTHER_WRITE, createWriteConfirmController } from '../src';
import * as lockModel from './tla/writeConfirmLock.tla';

const plan = (id: string): WritePlan => ({
  id,
  title: `Apply ${id}`,
  words: `Apply ${id}.`,
  confirmLabel: 'Confirm',
});

function deferredReceipt() {
  let resolve!: (receipt: WriteReceipt) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<WriteReceipt>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function assertLockInvariants(): void {
  expect(lockModel.inFlightMutualExclusion()).toBe(true);
  expect(lockModel.inFlightMatchesActiveFlights()).toBe(true);
  expect(lockModel.noConcurrentFlights()).toBe(true);
  expect(lockModel.pendingSendMatchesLiveAsking()).toBe(true);
  expect(lockModel.liveSendingAlwaysHasActiveFlight()).toBe(true);
  expect(lockModel.activeFlightRequiresSendingStep()).toBe(true);
  expect(lockModel.disposedNeverHoldsPendingSend()).toBe(true);
  expect(lockModel.noLockLeakWhenIdle()).toBe(true);
  expect(lockModel.receiptOnlyWhenIdle()).toBe(true);
}

describe('TLA-ts WriteConfirmController lock parity and regression guards', () => {
  test('writeConfirmLock.tla.ts actions and invariants match multi-controller inFlight behavior', async () => {
    const c1 = createWriteConfirmController();
    const c2 = createWriteConfirmController();
    const d1 = deferredReceipt();
    let c2Calls = 0;

    assertLockInvariants();

    lockModel.onAsk('c1', false);
    c1.ask(plan(''), () => d1.promise);
    expect(c1.getStep().kind).toBe('idle');
    assertLockInvariants();

    lockModel.onAsk('c1', true);
    c1.ask(plan('p1'), () => d1.promise);
    expect(c1.getStep().kind).toBe('asking');
    assertLockInvariants();

    lockModel.onKeep('c1', false);
    c1.keep('wrong');
    expect(c1.getStep().kind).toBe('asking');
    lockModel.onKeep('c1', true);
    c1.keep('p1');
    expect(c1.getStep().kind).toBe('idle');
    assertLockInvariants();

    lockModel.onAsk('c1', true);
    c1.ask(plan('p2'), () => d1.promise);
    lockModel.onConfirm('c1', false, false);
    c1.confirm('wrong');
    expect(c1.getStep().kind).toBe('asking');
    lockModel.onConfirm('c1', true, false);
    c1.confirm('p2');
    expect(c1.getStep().kind).toBe('sending');
    assertLockInvariants();

    lockModel.onAsk('c2', true);
    c2.ask(plan('p3'), async () => {
      c2Calls += 1;
      return { ok: true, words: 'should not run' };
    });
    lockModel.onConfirm('c2', true, false);
    c2.confirm('p3');
    expect(c2Calls).toBe(0);
    const c2Busy = c2.getStep();
    expect(c2Busy.kind).toBe('idle');
    if (c2Busy.kind === 'idle') {
      expect(c2Busy.receipt?.ok).toBe(false);
      expect(c2Busy.receipt?.words).toContain(ANOTHER_WRITE);
    }
    assertLockInvariants();

    lockModel.onSettle('c1', 'ok');
    d1.resolve({ ok: true, words: 'Done.' });
    await flushMicrotasks();
    expect(c1.getStep().kind).toBe('idle');
    assertLockInvariants();

    const d2 = deferredReceipt();
    lockModel.onAsk('c2', true);
    c2.ask(plan('p4'), () => d2.promise);
    lockModel.onConfirm('c2', true, false);
    c2.confirm('p4');
    expect(c2.getStep().kind).toBe('sending');
    lockModel.onSettle('c2', 'reject');
    d2.reject(new Error('gateway down'));
    await flushMicrotasks();
    const c2Rejected = c2.getStep();
    expect(c2Rejected.kind).toBe('idle');
    if (c2Rejected.kind === 'idle') {
      expect(c2Rejected.receipt?.ok).toBe(false);
      expect(c2Rejected.receipt?.words).toContain('gateway down');
    }
    assertLockInvariants();

    lockModel.onDispose('c1');
    c1.dispose();
    lockModel.onRemount('c1');
    lockModel.onDispose('c2');
    c2.dispose();
    lockModel.onRemount('c2');
    assertLockInvariants();
  });

  test('regression: dispose while asking blocks late confirm/ask/keep from invoking thunk or acquiring inFlight', async () => {
    let thunkCalls = 0;
    const steps: WriteStep[] = [];
    const c1 = createWriteConfirmController((s) => steps.push(s));

    c1.ask(plan('p-disposed'), async () => {
      thunkCalls += 1;
      return { ok: true, words: 'should never run' };
    });
    const beforeDispose = steps.length;
    c1.dispose();

    c1.confirm('p-disposed');
    c1.keep('p-disposed');
    c1.ask(plan('p-after'), async () => {
      thunkCalls += 1;
      return { ok: true, words: 'should never run' };
    });
    await flushMicrotasks();
    expect(thunkCalls).toBe(0);
    expect(steps.length).toBe(beforeDispose);

    const c2 = createWriteConfirmController();
    c2.ask(plan('p-live'), async () => ({ ok: true, words: 'Live ok.' }));
    c2.confirm('p-live');
    await flushMicrotasks();
    const settled = c2.getStep();
    expect(settled.kind).toBe('idle');
    if (settled.kind === 'idle') {
      expect(settled.receipt?.ok).toBe(true);
      expect(settled.receipt?.words).toBe('Live ok.');
    }
    c2.dispose();
  });

  test('regression: dispose during sending releases inFlight on settle without calling onStep; dispose in commit skips flight', async () => {
    const d1 = deferredReceipt();
    const steps1: WriteStep[] = [];
    const c1 = createWriteConfirmController((s) => steps1.push(s));
    c1.ask(plan('p-inflight'), () => d1.promise);
    c1.confirm('p-inflight');
    const countAtSend = steps1.length;
    c1.dispose();

    d1.reject(new Error('dropped'));
    await flushMicrotasks();
    expect(steps1.length).toBe(countAtSend);

    let skippedCalls = 0;
    let c2!: ReturnType<typeof createWriteConfirmController>;
    c2 = createWriteConfirmController((s) => {
      if (s.kind === 'sending') c2.dispose();
    });
    c2.ask(plan('p-sync-dispose'), async () => {
      skippedCalls += 1;
      return { ok: true, words: 'never' };
    });
    c2.confirm('p-sync-dispose');
    await flushMicrotasks();
    expect(skippedCalls).toBe(0);

    const c3 = createWriteConfirmController();
    const malformedReceipt: () => Promise<WriteReceipt> = async () => JSON.parse('null');
    c3.ask(plan('p-bad-receipt'), malformedReceipt);
    c3.confirm('p-bad-receipt');
    await flushMicrotasks();
    const settled = c3.getStep();
    expect(settled.kind).toBe('idle');
    if (settled.kind === 'idle') {
      expect(settled.receipt?.ok).toBe(false);
      expect(settled.receipt?.words).toContain('invalid receipt');
    }
    c3.dispose();

    lockModel.onAsk('c1', true);
    lockModel.onConfirm('c1', true, true);
    lockModel.onRemount('c1');
    lockModel.onAsk('c2', true);
    lockModel.onConfirm('c2', true, false);
    lockModel.onSettle('c2', 'invalid_receipt');
    assertLockInvariants();
  });
});
