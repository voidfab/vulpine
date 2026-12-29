import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  CONFIRMATION_CASE_STATUSES,
  ConfirmationCase,
  confirmationCase,
  createConfirmation,
} from '../src/index';

describe('CONFIRMATION_CASE_STATUSES', () => {
  test('is the closed five-status table', () => {
    expect(CONFIRMATION_CASE_STATUSES).toEqual([
      'none',
      'offered',
      'confirmed',
      'human_owned',
      'returned',
    ]);
  });
});

describe('confirmationCase', () => {
  test('maps offered, confirmed, human_owned, and returned without mixing tracks', () => {
    expect(confirmationCase().status).toBe('none');
    expect(confirmationCase({ offered: true }).status).toBe('offered');
    expect(confirmationCase({ offered: true, settled: 'cancel' }).status).toBe('none');
    expect(confirmationCase({ settled: 'confirm' }).status).toBe('confirmed');
    expect(confirmationCase({ humanOwned: true, settled: 'confirm' }).status).toBe('human_owned');
    expect(confirmationCase({ returned: true, humanOwned: true }).status).toBe('returned');
    expect(confirmationCase({ awaitingPermission: true, offered: true })).toMatchObject({
      status: 'offered',
      awaitingPermission: true,
      cancelInFlight: false,
    });
  });

  test('confirmed cancels inflight guidance; visual close does not', () => {
    expect(confirmationCase({ settled: 'confirm', inflight: true }).cancelInFlight).toBe(true);
    expect(confirmationCase({ offered: true, inflight: true }).cancelInFlight).toBe(false);
    const handle = createConfirmation('case-1');
    handle.visualClose();
    expect(
      confirmationCase({ offered: true, settled: handle.settled, inflight: true }),
    ).toMatchObject({ status: 'offered', cancelInFlight: false });
  });
});

describe('ConfirmationCase', () => {
  test('exposes case status as data without pointer-travel chrome', () => {
    const html = renderToStaticMarkup(
      <ConfirmationCase settled="confirm" inflight awaitingPermission />,
    );
    expect(html).toContain('data-chrome="confirmation-case"');
    expect(html).toContain('data-status="confirmed"');
    expect(html).toContain('data-cancel-inflight="true"');
    expect(html).toContain('data-awaiting-permission="true"');
    expect(html).not.toContain('pointer');
  });
});
