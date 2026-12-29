import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialWireNotices, readWireNotices, reduceWireNotices } from '@voidfab/vulpine-voice-ui-state';

import { DictationInsertNotice, ReadingPositionLine, SttFaultBanner, WireNoticeLine, readingPositionText, wireNoticeText } from '../src/index';

const fault = (recoverable: boolean) =>
  reduceWireNotices(initialWireNotices, { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable } }, 0);

describe('SttFaultBanner', () => {
  test('shows the banner as an alert while the fault holds', () => {
    const html = renderToStaticMarkup(<SttFaultBanner reading={readWireNotices(fault(true), 0, 'Vigil')} />);
    expect(html).toContain('data-chrome="stt-fault"');
    expect(html).toContain('data-recoverable="true"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Speech recognition lost (the recogniser closed). Typed turns still work');
    const ends = renderToStaticMarkup(<SttFaultBanner reading={readWireNotices(fault(false), 0, 'Vigil')} />);
    expect(ends).toContain('data-recoverable="false"');
    expect(ends).toContain('Vigil reconnects for a new one.');
  });

  test('renders nothing once the recovery clears it', () => {
    const cleared = reduceWireNotices(fault(true), { type: 'stt_recovered', sttRecovered: {} }, 1);
    expect(renderToStaticMarkup(<SttFaultBanner reading={readWireNotices(cleared, 1)} />)).toBe('');
  });
});

describe('WireNoticeLine', () => {
  test('a busy door receipt reads busy, not failed', () => {
    const state = reduceWireNotices(initialWireNotices, { type: 'tool_receipt', tool: 'pi_home_act', ok: false, code: 'busy' }, 0);
    const reading = readWireNotices(state, 0);
    expect(wireNoticeText(reading, 'home')).toBe('home: busy');
    const html = renderToStaticMarkup(<WireNoticeLine reading={reading} />);
    expect(html).toContain('data-outcome="busy"');
    expect(html).toContain('pi_home_act: busy');
    expect(html).not.toContain('failed');
  });

  test('a cancelled read says so, and outranks the door word', () => {
    let state = reduceWireNotices(initialWireNotices, { type: 'tool_receipt', tool: 't', ok: true }, 0);
    state = reduceWireNotices(state, { type: 'error', message: 'read_fetch_cancelled: stopped' }, 0);
    const html = renderToStaticMarkup(<WireNoticeLine reading={readWireNotices(state, 0)} />);
    expect(html).toContain('data-notice="read"');
    expect(html).toContain('Read cancelled.');
  });

  test('renders nothing with nothing fresh', () => {
    expect(renderToStaticMarkup(<WireNoticeLine reading={readWireNotices(initialWireNotices, 0)} />)).toBe('');
  });

  test('enforces resolveVoiceChromeNotices error > waking > none priority across SttFaultBanner and WireNoticeLine', () => {
    const waking = readWireNotices(
      reduceWireNotices(initialWireNotices, { type: 'stt_loading', sttLoading: { session_id: 's1' } }, 0),
      0,
    );
    expect(wireNoticeText(waking)).toBe('Fox is waking up');
    expect(renderToStaticMarkup(<WireNoticeLine reading={waking} />)).toContain('data-notice="waking"');

    expect(wireNoticeText(waking, null, { session: 'error', error: { message: 'Link lost' } })).toBe('');
    expect(
      renderToStaticMarkup(<WireNoticeLine reading={waking} chrome={{ session: 'error', error: { message: 'Link lost' } }} />),
    ).toBe('');

    const both = { ...waking, sttBanner: 'Speech recognition lost.', micReason: 'Mic refused: no recogniser' };
    expect(wireNoticeText(both)).toBe('');
    const banner = renderToStaticMarkup(<SttFaultBanner reading={both} />);
    expect(banner).toContain('data-banner-slot="error"');
    expect(banner).toContain('data-recoverable="true"');
  });

  test('closes door data-outcome against DoorOutcome allowlist with failed fallback', () => {
    for (const outcome of ['done', 'busy', 'timeout', 'quiet', 'failed'] as const) {
      const html = renderToStaticMarkup(
        <WireNoticeLine
          reading={{ sttBanner: null, micReason: null, read: null, door: { tool: 't', outcome, word: 'ok' }, position: null }}
        />,
      );
      expect(html).toContain(`data-outcome="${outcome}"`);
    }
    for (const bad of ['toString', 'constructor', 'busy\x1b[31m', 'done\uD800', 'bogus', '', null, undefined]) {
      const html = renderToStaticMarkup(
        Reflect.apply(WireNoticeLine, undefined, [
          { reading: { sttBanner: null, micReason: null, read: null, door: { tool: 't', outcome: bad, word: 'x' }, position: null } },
        ]),
      );
      expect(html).toContain('data-outcome="failed"');
    }
  });
});

describe('ReadingPositionLine', () => {
  type ProgressEvent = {
    type: 'reading_progress';
    active?: boolean;
    state: string;
    wordsRemaining: number;
    position: string;
    requestId?: string;
  };
  const progress = (extra: Partial<ProgressEvent> = {}): ProgressEvent => ({
    type: 'reading_progress',
    state: 'reading',
    wordsRemaining: 340,
    position: 'The page, part 2 of 9, about 340 words left.',
    ...extra,
  });

  test('shows where the read stands, with the words left as data', () => {
    const state = reduceWireNotices(initialWireNotices, progress(), 0);
    const html = renderToStaticMarkup(<ReadingPositionLine reading={readWireNotices(state, 0)} className="pos" />);
    expect(html).toContain('data-chrome="reading-position"');
    expect(html).toContain('data-state="reading"');
    expect(html).toContain('data-words-remaining="340"');
    expect(html).toContain('The page, part 2 of 9, about 340 words left.');
  });

  test('the inactive answer takes it down', () => {
    let state = reduceWireNotices(initialWireNotices, progress(), 0);
    state = reduceWireNotices(state, progress({ active: false, state: 'stopped', wordsRemaining: 0, position: 'Nothing is being read.', requestId: 'r-stop' }), 1);
    expect(renderToStaticMarkup(<ReadingPositionLine reading={readWireNotices(state, 1)} />)).toBe('');
  });

  test('never beside the read notice', () => {
    let state = reduceWireNotices(initialWireNotices, progress(), 0);
    state = reduceWireNotices(state, { type: 'error', message: 'the page fetch was superseded', code: 'read_fetch_superseded', requestId: 'r1' }, 1);
    const reading = readWireNotices(state, 1);
    expect(renderToStaticMarkup(<WireNoticeLine reading={reading} />)).toContain('Read replaced by a newer one.');
    expect(renderToStaticMarkup(<ReadingPositionLine reading={reading} />)).toBe('');
    expect(readingPositionText({ read: 'Read cancelled.', position: { line: 'x', wordsRemaining: 1, state: 'reading' } })).toBe('');
  });

  test('closes data-state against reading/paused/finished allowlist with reading fallback', () => {
    for (const state of ['reading', 'paused', 'finished'] as const) {
      const html = renderToStaticMarkup(
        <ReadingPositionLine reading={{ read: null, position: { line: 'Part 1.', wordsRemaining: 10, state } }} />,
      );
      expect(html).toContain(`data-state="${state}"`);
    }
    for (const bad of ['toString', 'constructor', 'paused\x1b[31m', 'finished\uD800', 'stopped', 'bogus', '', null, undefined]) {
      const html = renderToStaticMarkup(
        Reflect.apply(ReadingPositionLine, undefined, [
          { reading: { read: null, position: { line: 'Part 1.', wordsRemaining: 10, state: bad } } },
        ]),
      );
      expect(html).toContain('data-state="reading"');
    }
  });
});

describe('DictationInsertNotice', () => {
  test('marks a refusal with its reason word', () => {
    const html = renderToStaticMarkup(<DictationInsertNotice outcome={{ refused: { reason: 'target_changed_app' } }} />);
    expect(html).toContain('data-refused="target_changed_app"');
    expect(html).toContain('Not typed: the app in front changed.');
    expect(renderToStaticMarkup(<DictationInsertNotice outcome={{}} />)).toContain('Inserted.');
  });
});

describe('raw clock guard', () => {
  test('packages/vulpine-voice-ui/src avoids raw Date.now() and performance.now()', () => {
    const strip = (s: string) => s.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/.*$/gm, ' ');
    const clock = /\b(?:Date|performance)\.now\s*\(/;
    expect(clock.test(strip("// Date.now()\n/* performance.now() */\nconst m = 'Date.now()';"))).toBe(false);
    expect(clock.test(strip("const u = 'https://x'; Date.now();"))).toBe(true);
    const root = resolve(import.meta.dir, '..', 'src');
    const hits = readdirSync(root, { recursive: true }).filter(
      (rel): rel is string => typeof rel === 'string' && /\.(ts|tsx)$/.test(rel) && !/\.test\.(ts|tsx)$/.test(rel) && clock.test(strip(readFileSync(join(root, rel), 'utf8'))),
    );
    expect(hits).toEqual([]);
  });
});
