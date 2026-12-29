import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ConfirmationCase,
  SESSION_ATTENTION_PRIORITY,
  SessionAttentionMark,
  confirmationCase,
  createConfirmation,
  mergeSessionAttention,
  needsAttention,
  type ConfirmationCaseModel,
  type SessionAttention,
} from '../src';
import * as model from './tla/sessionAttentionConfirmationCase.tla';

function caseAttentionFor(c: ConfirmationCaseModel): SessionAttention {
  if (c.status === 'offered') return 'approveQuestion';
  if (c.awaitingPermission) return 'needsInput';
  return 'idle';
}

function assertInvariants(): void {
  expect(model.saInvCancelInFlightOnlyWhenConfirmedAndInflight()).toBe(true);
  expect(model.saInvHumanOwnedNeverHasActiveCancelInFlight()).toBe(true);
  expect(model.saInvRefusedNeverHumanOwnedOrReturned()).toBe(true);
  expect(model.saInvReturnedRequiresHumanOwnedAndClearsPermission()).toBe(true);
  expect(model.saInvErrorOutranksApproveQuestionAndNeedsInput()).toBe(true);
  expect(model.saInvOfferedWithoutErrorYieldsApproveQuestion()).toBe(true);
  expect(model.saInvSettledOrReturnedNeverEmitsApproveQuestion()).toBe(true);
  expect(model.saInvNeedsInputNeverBeatsErrorOrApproveQuestion()).toBe(true);
  expect(model.saInvNeedsAttentionExactMatch()).toBe(true);
}

describe('TLA-ts sessionAttentionConfirmationCase parity (SessionAttention + ConfirmationCase)', () => {
  test('sessionAttentionConfirmationCase.tla.ts actions and invariants match mergeSessionAttention, needsAttention, and confirmationCase', () => {
    assertInvariants();

    model.saSetBaseAttention('working');
    model.saSetInflight(true);
    model.saOfferCase(true);
    assertInvariants();
    const offered = confirmationCase({ offered: true, awaitingPermission: true, inflight: true });
    expect(offered).toEqual({ status: 'offered', awaitingPermission: true, cancelInFlight: false });
    expect(mergeSessionAttention(['working', 'needsInput', caseAttentionFor(offered)])).toBe('approveQuestion');
    expect(needsAttention('approveQuestion')).toBe(true);

    model.saVisualClose();
    assertInvariants();
    const handle = createConfirmation('case-parity');
    handle.visualClose();
    expect(confirmationCase({ offered: true, settled: handle.settled, inflight: true })).toEqual({
      status: 'offered',
      awaitingPermission: false,
      cancelInFlight: false,
    });

    model.saSetBaseAttention('error');
    assertInvariants();
    expect(mergeSessionAttention(['error', caseAttentionFor(offered)])).toBe('error');
    expect(needsAttention('error')).toBe(false);
    model.saSetBaseAttention('listening');
    assertInvariants();

    model.saSettleCase('confirm');
    assertInvariants();
    const confirmed = confirmationCase({ offered: true, settled: 'confirm', awaitingPermission: true, inflight: true });
    expect(confirmed).toEqual({ status: 'confirmed', awaitingPermission: true, cancelInFlight: true });
    expect(mergeSessionAttention(['listening', caseAttentionFor(confirmed)])).toBe('needsInput');
    expect(needsAttention('needsInput')).toBe(false);

    model.saCompleteCancelInflight();
    model.saHandoffHumanOwned();
    model.saTogglePermissionWait(false);
    assertInvariants();
    model.saTogglePermissionWait(true);
    assertInvariants();
    const humanOwned = confirmationCase({
      offered: true,
      settled: 'confirm',
      humanOwned: true,
      awaitingPermission: true,
      inflight: false,
    });
    expect(humanOwned).toEqual({ status: 'human_owned', awaitingPermission: true, cancelInFlight: false });
    expect(mergeSessionAttention(['working', caseAttentionFor(humanOwned)])).toBe('needsInput');

    model.saReturnFromHuman();
    assertInvariants();
    const returned = confirmationCase({
      offered: true,
      settled: 'confirm',
      humanOwned: true,
      returned: true,
      awaitingPermission: true,
      inflight: false,
    });
    expect(returned).toEqual({ status: 'returned', awaitingPermission: false, cancelInFlight: false });
    expect(mergeSessionAttention(['done', caseAttentionFor(returned)])).toBe('done');

    model.saResetCase();
    model.saOfferCase(true);
    model.saSettleCase('deny');
    assertInvariants();
    expect(confirmationCase({ offered: true, settled: 'deny', awaitingPermission: true })).toEqual({
      status: 'none',
      awaitingPermission: false,
      cancelInFlight: false,
    });
  });

  test('regression: refused settlements never enter human_owned/returned, returned requires humanOwned, and lattice priority is total', () => {
    for (const refused of ['cancel', 'deny', 'expired'] as const) {
      expect(
        confirmationCase({
          offered: true,
          settled: refused,
          humanOwned: true,
          returned: true,
          awaitingPermission: true,
          inflight: true,
        }),
      ).toEqual({
        status: 'none',
        awaitingPermission: false,
        cancelInFlight: false,
      });
    }

    expect(confirmationCase({ returned: true, awaitingPermission: true })).toEqual({
      status: 'none',
      awaitingPermission: false,
      cancelInFlight: false,
    });

    expect(confirmationCase({ humanOwned: true, returned: true, awaitingPermission: true })).toEqual({
      status: 'returned',
      awaitingPermission: false,
      cancelInFlight: false,
    });

    const returnedHtml = renderToStaticMarkup(
      createElement(ConfirmationCase, { humanOwned: true, returned: true, awaitingPermission: true }),
    );
    expect(returnedHtml).toContain('data-status="returned"');
    expect(returnedHtml).toContain('data-awaiting-permission="false"');
    expect(returnedHtml).toContain('data-cancel-inflight="false"');

    const ordered: readonly SessionAttention[] = [
      'idle',
      'done',
      'working',
      'listening',
      'speaking',
      'needsInput',
      'approveQuestion',
      'error',
    ];
    for (let i = 0; i < ordered.length - 1; i += 1) {
      const low = ordered[i]!;
      const high = ordered[i + 1]!;
      expect(SESSION_ATTENTION_PRIORITY[high]).toBeGreaterThan(SESSION_ATTENTION_PRIORITY[low]);
      expect(mergeSessionAttention([low, high])).toBe(high);
      expect(mergeSessionAttention([high, low])).toBe(high);
    }

    const markHtml = renderToStaticMarkup(createElement(SessionAttentionMark, { state: 'error' }));
    expect(markHtml).toContain('data-attention="error"');
    expect(markHtml).toContain('data-needs-attention="false"');
  });
});
