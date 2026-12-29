import { describe, expect, test } from 'bun:test';
import { settleReceipt } from '../src/showcase/switches';

describe('the showcase work-settles list', () => {
  test('every receipt id stays unique past the eight-row cap', () => {
    let list: ReturnType<typeof settleReceipt> = [];
    for (let n = 0; n < 20; n += 1) list = settleReceipt(list, n, 1_000 + n);
    const ids = list.map((r) => r.eventId);
    expect(list.length).toBe(8);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe('e19');
  });
});
