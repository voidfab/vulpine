import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ConfirmationFrame,
  confirmationRender,
  createConfirmation,
} from '../src/index';

describe('confirmation attempt', () => {
  test('attempt and previousError stay separate from settlement', () => {
    const first = createConfirmation('write-1');
    expect(first.attempt).toBe(1);
    expect(first.previousError).toBeNull();
    expect(confirmationRender(first).attempt).toBe(1);

    const retry = createConfirmation('write-1', {
      attempt: 2,
      previousError: 'Linear resume failed',
    });
    expect(retry.attempt).toBe(2);
    expect(retry.previousError).toBe('Linear resume failed');
    expect(retry.settled).toBeNull();
    retry.visualClose();
    expect(retry.settled).toBeNull();
    expect(retry.decide('confirm')).toBe('confirm');
    const render = confirmationRender(retry);
    expect(render.result).toBe('confirm');
    expect(render.attempt).toBe(2);
    expect(render.previousError).toBe('Linear resume failed');
  });

  test('non-finite or sub-one attempt collapses to first ask', () => {
    expect(createConfirmation('x', { attempt: 0 }).attempt).toBe(1);
    expect(createConfirmation('x', { attempt: Number.NaN }).attempt).toBe(1);
  });
});

describe('ConfirmationFrame attempt', () => {
  test('exposes attempt and last failure as data without settling', () => {
    const html = renderToStaticMarkup(
      <ConfirmationFrame
        id="write-2"
        attempt={3}
        previousError="Notion resume failed"
        showClose={false}
        onDecision={() => {}}
      />,
    );
    expect(html).toContain('data-attempt="3"');
    expect(html).toContain('data-previous-error="Notion resume failed"');
    expect(html).toContain('data-expired="false"');
    expect(html).not.toContain('data-action="close"');
  });
});
