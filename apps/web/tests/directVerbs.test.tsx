import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DirectVerbRow } from '@voidfab/vulpine-voice-client';
import { DirectVerbsSection, verbListens } from '../src/operations/sections/SessionOptions';

const rows: DirectVerbRow[] = [
  { id: 'sitrep', what: 'Speaks the station status.', phrases: ['sitrep', 'sit rep'], enabled: 'on', when: 'always', uses30d: 4 },
  { id: 'reading', what: 'Steers an open reading.', phrases: ['keep going'], enabled: 'when', when: 'while a reading is open', uses30d: 0 },
  { id: 'false_fire', what: 'Labels a false fire.', phrases: ["I wasn't talking to you"], enabled: 'off', when: 'always, unless the training switch false_fire is off', uses30d: 0 },
];

describe('Session → Direct verbs', () => {
  test('one line per row the gateway sent, in its order', () => {
    const html = renderToStaticMarkup(<DirectVerbsSection verbs={rows} />);
    expect([...html.matchAll(/data-direct-verb="([a-z_]+)"/g)].map((match) => match[1])).toEqual(['sitrep', 'reading', 'false_fire']);
    expect(html).toContain('“sit rep”');
    expect(html).toContain('4 in 30 days');
    expect(html).toContain('while a reading is open');
    expect(html).not.toContain('<button');
  });

  test('before the bind (or from an older gateway) it says why the list is empty', () => {
    const html = renderToStaticMarkup(<DirectVerbsSection verbs={null} />);
    expect(html).toContain('data-line="direct-verbs-none"');
    expect(html).not.toContain('data-direct-verb=');
  });

  test('when it listens', () => {
    expect(verbListens(rows[0]!)).toBe('always');
    expect(verbListens(rows[1]!)).toBe('while a reading is open');
    expect(verbListens(rows[2]!)).toBe('off (always, unless the training switch false_fire is off)');
  });
});
