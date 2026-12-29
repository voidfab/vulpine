import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  MAX_WIRE_NOTICE_TIMER_MS,
  WIRE_NOTICE_HOLD_MS,
  boundedExpiryDelayMs,
  createBoundedExpiryController,
  dictationInsertLine,
  type BoundedExpiryClock,
  doorReceiptOutcome,
  initialWireNotices,
  isWireNoticeError,
  nextWireNoticeExpiryMs,
  readEndedFrom,
  readWireNotices,
  reduceWireNotices,
  sttFaultBanner,
  sttFaultClearedBy,
  sttFaultFrom,
  sttFaultMicReason,
  OWN_READS_KEPT,
  doorFromToolActivity,
  readEndedFromError,
  readPositionFrom,
  readPositionLine,
  readRequested,
  safeMonoNowMs,
  safeWallNowMs,
  wireErrorCode,
  type WireNotices,
} from '../src/index';

const sttError = (recoverable: boolean, session_id?: string) => ({
  type: 'stt_error',
  sttError: { reason: 'transport_closed', recoverable, ...(session_id ? { session_id } : {}) },
});

describe('the STT fault banner', () => {
  test('a recoverable fault keeps the session and refuses the mic with the reason', () => {
    const fault = sttFaultFrom({ reason: 'transport_read_failed', recoverable: true, session_id: 's1' }, 10);
    expect(fault).toEqual({ reason: 'transport_read_failed', recoverable: true, sessionId: 's1', atMs: 10 });
    expect(sttFaultBanner(fault, 'Vigil')).toBe(
      'Speech recognition lost (the recogniser stopped answering). Typed turns still work; the mic is off until it returns.',
    );
    expect(sttFaultMicReason(fault)).toBe('Mic refused: no recogniser (the recogniser stopped answering)');
  });

  test('an unrecoverable fault names the skin that reconnects and refuses nothing', () => {
    const fault = sttFaultFrom({ reason: 'duplicate_ready', recoverable: false }, 0);
    expect(fault.sessionId).toBeNull();
    expect(sttFaultBanner(fault, 'Vigil')).toBe(
      'Speech recognition lost (the recogniser started twice). This session ends; Vigil reconnects for a new one.',
    );
    expect(sttFaultMicReason(fault)).toBeNull();
  });

  test('an unknown reason is spelled out, not hidden', () => {
    expect(sttFaultBanner(sttFaultFrom({ reason: 'new_word_here', recoverable: true }, 0))).toContain('(new word here)');
  });

  test('clears on stt_recovered for its session, words again, or a different session', () => {
    const fault = sttFaultFrom({ reason: 'transport_closed', recoverable: true, session_id: 's1' }, 0);
    expect(sttFaultClearedBy(fault, { type: 'stt_recovered', sessionId: 's1' })).toBe(true);
    expect(sttFaultClearedBy(fault, { type: 'stt_recovered' })).toBe(true);
    expect(sttFaultClearedBy(fault, { type: 'stt_recovered', sessionId: 's2' })).toBe(false);
    expect(sttFaultClearedBy(fault, { type: 'user_transcript' })).toBe(true);
    expect(sttFaultClearedBy(fault, { type: 'dictation_partial' })).toBe(true);
    expect(sttFaultClearedBy(fault, { type: 'session', sessionId: 's1' })).toBe(false);
    expect(sttFaultClearedBy(fault, { type: 'session', sessionId: 's2' })).toBe(true);
    expect(sttFaultClearedBy(null, { type: 'user_transcript' })).toBe(false);
  });

  test('the reducer raises the banner and the recovery takes it down', () => {
    let state: WireNotices = reduceWireNotices(initialWireNotices, sttError(true, 's1'), 100);
    expect(readWireNotices(state, 100_000, 'Vigil').sttBanner).toContain('Typed turns still work');
    expect(readWireNotices(state, 100_000).micReason).toContain('Mic refused');
    state = reduceWireNotices(state, { type: 'disconnected' }, 200);
    expect(state.sttFault).not.toBeNull();
    state = reduceWireNotices(state, { type: 'stt_recovered', sttRecovered: { session_id: 's1' } }, 300);
    expect(readWireNotices(state, 300).sttBanner).toBeNull();
  });

  test('the next transcript clears it too; a reconnect to the same session does not', () => {
    let state = reduceWireNotices(initialWireNotices, sttError(false, 's1'), 0);
    state = reduceWireNotices(state, { type: 'session', sessionId: 's1' }, 1);
    expect(state.sttFault).not.toBeNull();
    state = reduceWireNotices(state, { type: 'user_transcript', text: '', final: false }, 2);
    expect(state.sttFault).toBeNull();
  });
});

describe('the door receipt', () => {
  test('busy reads busy, not failed', () => {
    expect(doorReceiptOutcome({ ok: true })).toBe('done');
    expect(doorReceiptOutcome({ ok: false, code: 'busy' })).toBe('busy');
    expect(doorReceiptOutcome({ ok: false, code: 'timeout' })).toBe('timeout');
    expect(doorReceiptOutcome({ ok: false, code: 'runner_unavailable' })).toBe('failed');
    expect(doorReceiptOutcome({ ok: false })).toBe('failed');
  });

  test('the reducer holds the outcome word for the hold, then lets it go', () => {
    const state = reduceWireNotices(
      initialWireNotices,
      { type: 'tool_receipt', requestId: 'r1', tool: 'pi_home_act', ok: false, ms: 3, code: 'busy' },
      1000,
    );
    expect(readWireNotices(state, 1000).door).toEqual({ tool: 'pi_home_act', outcome: 'busy', word: 'busy' });
    expect(readWireNotices(state, 1000 + WIRE_NOTICE_HOLD_MS).door).toBeNull();
  });
});

describe('a read that ended', () => {
  test('any error whose code starts read_fetch_ is a read that ended, its code the reason', () => {
    expect(readEndedFrom('read_fetch_cancelled: stopped', 5)).toEqual({ code: 'read_fetch_cancelled', reason: 'cancelled', atMs: 5 });
    expect(readEndedFrom('read_fetch_superseded: a newer read', 5)?.reason).toBe('superseded');
    expect(readEndedFrom('read_fetch_failed: host refused', 5)?.reason).toBe('failed');
    expect(readEndedFrom('read_fetch_gone_sideways', 5)?.reason).toBe('gone_sideways');
    expect(readEndedFrom('reading_failed: nope', 5)).toBeNull();
    expect(readEndedFrom('owner_busy: retrying', 5)).toBeNull();
  });

  test('the reducer says the read was cancelled, and a newer progress takes the line down', () => {
    let state = reduceWireNotices(initialWireNotices, { type: 'error', message: 'read_fetch_cancelled: stopped' }, 0);
    expect(readWireNotices(state, 10).read).toBe('Read cancelled.');
    state = reduceWireNotices(initialWireNotices, { type: 'error', message: 'read_fetch_superseded: x' }, 0);
    expect(readWireNotices(state, 10).read).toBe('Read replaced by a newer one.');
    state = reduceWireNotices(state, { type: 'reading_progress' }, 20);
    expect(readWireNotices(state, 20).read).toBeNull();
    state = reduceWireNotices(initialWireNotices, { type: 'error', message: 'read_fetch_failed: 404' }, 0);
    expect(readWireNotices(state, 10).read).toBe('Read failed: the page did not load.');
    expect(readWireNotices(state, WIRE_NOTICE_HOLD_MS).read).toBeNull();
  });

  test('a read that ended and the STT twin are wire notices, not session errors', () => {
    expect(isWireNoticeError('read_fetch_cancelled: stopped')).toBe(true);
    expect(isWireNoticeError('stt_error: recogniser closed')).toBe(true);
    expect(isWireNoticeError('stt_error')).toBe(true);
    expect(isWireNoticeError('loadout_resolution_failed: no workspace')).toBe(false);
    expect(isWireNoticeError('stt_errors: other')).toBe(false);
  });
});

describe('dictation_inserted', () => {
  test('a proof reads inserted; a refusal says why, with the two apps when it moved', () => {
    expect(dictationInsertLine({})).toBe('Inserted.');
    expect(dictationInsertLine({ refused: null })).toBe('Inserted.');
    expect(dictationInsertLine({ refused: { reason: 'target_changed_app', expected: 'com.apple.TextEdit', actual: 'com.apple.Safari' } })).toBe(
      'Not typed: the app in front changed (com.apple.TextEdit → com.apple.Safari).',
    );
    expect(dictationInsertLine({ refused: { reason: 'secure_input_on' } })).toBe('Not typed: secure input on.');
  });
});

describe('the typed fields', () => {
  test('the typed code is read first; the message fallback stays for a frame without it', () => {
    const typed = readEndedFromError({ message: 'the page fetch was cancelled', code: 'read_fetch_cancelled', requestId: 'r-read' }, 7);
    expect(typed).toEqual({ code: 'read_fetch_cancelled', reason: 'cancelled', atMs: 7, requestId: 'r-read' });
    expect(readEndedFromError({ message: 'read_fetch_cancelled: x', code: 'reading_inactive' }, 7)).toBeNull();
    expect(readEndedFromError({ message: 'read_fetch_superseded: newer read' }, 7)).toEqual({
      code: 'read_fetch_superseded',
      reason: 'superseded',
      atMs: 7,
    });
    expect(wireErrorCode({ message: 'x', code: 'read_fetch_failed' })).toBe('read_fetch_failed');
    expect(wireErrorCode({ message: 'reading_inactive: nothing open' })).toBe('reading_inactive');
    expect(wireErrorCode({ message: 'The gateway closed.' })).toBeNull();
  });

  test('isWireNoticeError reads the typed code, or the message for an old frame', () => {
    expect(isWireNoticeError({ message: 'the page fetch was cancelled', code: 'read_fetch_cancelled' })).toBe(true);
    expect(isWireNoticeError({ message: 'recogniser closed', code: 'stt_error' })).toBe(true);
    expect(isWireNoticeError({ message: 'read_fetch_cancelled: x', code: 'reading_inactive' })).toBe(false);
    expect(isWireNoticeError({ message: 'read_fetch_cancelled: stopped' })).toBe(true);
    expect(isWireNoticeError({ message: 'loadout_resolution_failed: no workspace' })).toBe(false);
  });

  test('the reducer takes a typed cancel with a plain message', () => {
    const state = reduceWireNotices(
      initialWireNotices,
      { type: 'error', message: 'the page fetch was cancelled', code: 'read_fetch_cancelled', requestId: 'r-read' },
      0,
    );
    expect(readWireNotices(state, 10).read).toBe('Read cancelled.');
    expect(state.readEnded?.requestId).toBe('r-read');
  });

  test('the door word comes from ToolActivityState.code', () => {
    const refused = { activity: 'home', outcome: 'error', until: 5000, errorUntil: 5000, code: 'busy' };
    expect(doorFromToolActivity(refused, 10)).toEqual({ tool: 'home', outcome: 'busy', word: 'busy' });
    expect(doorFromToolActivity({ ...refused, code: 'timeout' }, 10)?.word).toBe('timed out');
    expect(doorFromToolActivity({ ...refused, code: 'runner_unavailable' }, 10)?.outcome).toBe('failed');
    expect(doorFromToolActivity({ ...refused, code: undefined }, 10)).toBeNull();
    expect(doorFromToolActivity(refused, 5000)).toBeNull();
    expect(doorFromToolActivity({ activity: 'home', outcome: 'success', errorUntil: 0 }, 0)).toBeNull();
  });
});

describe("the read's own request id", () => {
  const cancel = (requestId?: string) => ({
    type: 'error',
    message: 'the page fetch was cancelled',
    code: 'read_fetch_cancelled',
    ...(requestId ? { requestId } : {}),
  });

  test('a skin that sent the read matches the answer by request id; another id is not its read', () => {
    let state = readRequested(initialWireNotices, 'r-mine');
    expect(state.ownReads).toEqual(['r-mine']);
    expect(reduceWireNotices(state, cancel('r-other'), 0)).toBe(state);
    state = reduceWireNotices(state, cancel('r-mine'), 0);
    expect(readWireNotices(state, 1).read).toBe('Read cancelled.');
    expect(state.ownReads).toEqual([]);
    expect(reduceWireNotices(initialWireNotices, { type: 'read_requested', requestId: 'r2' }, 0).ownReads).toEqual(['r2']);
  });

  test('a superseded read is matched to the first of two own reads', () => {
    let state = readRequested(readRequested(initialWireNotices, 'r1'), 'r2');
    state = reduceWireNotices(state, { type: 'error', message: 'x', code: 'read_fetch_superseded', requestId: 'r1' }, 0);
    expect(readWireNotices(state, 1).read).toBe('Read replaced by a newer one.');
    expect(state.ownReads).toEqual(['r2']);
  });

  test('with no read of its own (no read command), every read_fetch_* is the session read', () => {
    const state = reduceWireNotices(initialWireNotices, cancel('r-voice'), 0);
    expect(readWireNotices(state, 1).read).toBe('Read cancelled.');
  });

  test('the own-reads list is bounded', () => {
    let state: WireNotices = initialWireNotices;
    for (let i = 0; i < 12; i += 1) state = readRequested(state, `r${i}`);
    expect(state.ownReads).toHaveLength(OWN_READS_KEPT);
    expect(state.ownReads?.[0]).toBe('r4');
  });
});

describe('the position line', () => {
  type ProgressEvent = {
    type: 'reading_progress';
    active?: boolean;
    entryId: string;
    state: string;
    cursor: number;
    segments: number;
    wordsTotal: number;
    wordsRemaining: number;
    position: string;
    requestId?: string;
  };
  const progress = (extra: Partial<ProgressEvent> = {}): ProgressEvent => ({
    type: 'reading_progress',
    entryId: 'e1',
    state: 'reading',
    cursor: 1,
    segments: 9,
    wordsTotal: 900,
    wordsRemaining: 340,
    position: 'The page, part 2 of 9, about 340 words left.',
    ...extra,
  });
  const inactive = (requestId?: string) =>
    progress({ active: false, entryId: '', state: 'stopped', wordsRemaining: 0, position: 'Nothing is being read.', ...(requestId ? { requestId } : {}) });

  test('a read in progress shows its position; paused says so', () => {
    let state = reduceWireNotices(initialWireNotices, progress(), 0);
    expect(readWireNotices(state, 60_000).position).toEqual({
      line: 'The page, part 2 of 9, about 340 words left.',
      wordsRemaining: 340,
      state: 'reading',
    });
    state = reduceWireNotices(state, progress({ state: 'paused' }), 1);
    expect(readWireNotices(state, 2).position?.line).toBe('Paused. The page, part 2 of 9, about 340 words left.');
    expect(readPositionLine({ position: '', wordsRemaining: 12, state: 'reading', atMs: 0 })).toBe('About 12 words left.');
  });

  test('the inactive answer clears it', () => {
    let state = reduceWireNotices(initialWireNotices, progress(), 0);
    state = reduceWireNotices(state, inactive('r-stop'), 1);
    expect(readWireNotices(state, 2).position).toBeNull();
    expect(readWireNotices(state, 2).read).toBeNull();
    expect(readPositionFrom({ active: false, position: 'Nothing is being read.' }, 0)).toBeNull();
  });

  test('the cancel then the inactive answer: the notice stays, the position never shows beside it', () => {
    let state = reduceWireNotices(initialWireNotices, progress(), 0);
    state = reduceWireNotices(state, { type: 'error', message: 'm', code: 'read_fetch_cancelled', requestId: 'r-read' }, 1);
    let reading = readWireNotices(state, 2);
    expect(reading.read).toBe('Read cancelled.');
    expect(reading.position).toBeNull();
    state = reduceWireNotices(state, inactive('r-stop'), 3);
    reading = readWireNotices(state, 4);
    expect(reading.read).toBe('Read cancelled.');
    expect(reading.position).toBeNull();
    state = reduceWireNotices(state, progress(), 5);
    reading = readWireNotices(state, 6);
    expect(reading.read).toBeNull();
    expect(reading.position?.state).toBe('reading');
  });

  test("a finished read's line lapses after the hold; a disconnect clears the read", () => {
    let state = reduceWireNotices(initialWireNotices, progress({ state: 'finished', wordsRemaining: 0, position: 'Finished The page.' }), 0);
    expect(readWireNotices(state, 10).position?.line).toBe('Finished The page.');
    expect(readWireNotices(state, WIRE_NOTICE_HOLD_MS).position).toBeNull();
    state = reduceWireNotices(readRequested(reduceWireNotices(initialWireNotices, progress(), 0), 'r1'), { type: 'disconnected' }, 1);
    expect(readWireNotices(state, 2).position).toBeNull();
    expect(state.ownReads).toEqual([]);
  });

  test('a progress answering an own start_read settles it', () => {
    let state = readRequested(initialWireNotices, 'r1');
    state = reduceWireNotices(state, progress({ requestId: 'r1' }), 0);
    expect(state.ownReads).toEqual([]);
  });
});

describe('nextWireNoticeExpiryMs', () => {
  test('returns earliest hold expiry across door, ended-read, and finished reading notices and ignores non-expiring or non-finite inputs', () => {
    const baseMs = 50_000;
    expect(nextWireNoticeExpiryMs(initialWireNotices, baseMs)).toBeNull();
    expect(nextWireNoticeExpiryMs(initialWireNotices, Number.NaN)).toBeNull();
    expect(nextWireNoticeExpiryMs(initialWireNotices, Number.POSITIVE_INFINITY)).toBeNull();

    let state = reduceWireNotices(
      initialWireNotices,
      { type: 'tool_receipt', tool: 'herdr.run', ok: false, code: 'busy' },
      baseMs,
    );
    state = reduceWireNotices(
      state,
      { type: 'error', code: 'read_fetch_failed', message: 'read_fetch_failed: unreachable' },
      baseMs + 1200,
    );
    expect(nextWireNoticeExpiryMs(state, baseMs + 1200)).toBe(baseMs + WIRE_NOTICE_HOLD_MS);
    expect(nextWireNoticeExpiryMs(state, baseMs + WIRE_NOTICE_HOLD_MS)).toBe(baseMs + 1200 + WIRE_NOTICE_HOLD_MS);
    expect(nextWireNoticeExpiryMs(state, baseMs + 1200 + WIRE_NOTICE_HOLD_MS)).toBeNull();

    let persistent = reduceWireNotices(initialWireNotices, sttError(true, 's1'), baseMs);
    persistent = reduceWireNotices(persistent, { type: 'stt_loading', sttLoading: { session_id: 's2' } }, baseMs);
    persistent = reduceWireNotices(persistent, { type: 'provider_wait', active: true, subject: 'brain' }, baseMs);
    persistent = reduceWireNotices(
      persistent,
      { type: 'reading_progress', active: true, state: 'reading', position: 'Part 1 of 3.', wordsRemaining: 80 },
      baseMs,
    );
    expect(nextWireNoticeExpiryMs(persistent, baseMs)).toBeNull();

    const finished = reduceWireNotices(
      persistent,
      { type: 'reading_progress', active: true, state: 'finished', position: 'Done.', wordsRemaining: 0 },
      baseMs + 500,
    );
    expect(nextWireNoticeExpiryMs(finished, baseMs + 500)).toBe(baseMs + 500 + WIRE_NOTICE_HOLD_MS);
    expect(nextWireNoticeExpiryMs(finished, baseMs + 500 + WIRE_NOTICE_HOLD_MS)).toBeNull();
    expect(nextWireNoticeExpiryMs(reduceWireNotices(finished, { type: 'disconnected' }, baseMs + 600), baseMs + 600)).toBeNull();

    const nonFinite: WireNotices = {
      ...initialWireNotices,
      door: { tool: 'home', outcome: 'busy', atMs: Number.NaN },
      readEnded: { code: 'read_fetch_failed', requestId: null, atMs: Number.POSITIVE_INFINITY },
      reading: { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: Number.NEGATIVE_INFINITY },
    };
    expect(nextWireNoticeExpiryMs(nonFinite, baseMs)).toBeNull();

    expect(boundedExpiryDelayMs(null, baseMs)).toBeNull();
    expect(boundedExpiryDelayMs(baseMs, baseMs)).toBeNull();
    expect(boundedExpiryDelayMs(baseMs - 1, baseMs)).toBeNull();
    expect(boundedExpiryDelayMs(baseMs + 0.2, baseMs)).toBe(1);
    expect(boundedExpiryDelayMs(baseMs + 5000, baseMs)).toBe(5000);
    expect(boundedExpiryDelayMs(baseMs + MAX_WIRE_NOTICE_TIMER_MS + 12_345, baseMs)).toBe(MAX_WIRE_NOTICE_TIMER_MS);
    expect(boundedExpiryDelayMs(Number.MAX_VALUE, -Number.MAX_VALUE)).toBe(MAX_WIRE_NOTICE_TIMER_MS);
    expect(boundedExpiryDelayMs(Number.NaN, baseMs)).toBeNull();
    expect(boundedExpiryDelayMs(baseMs + 1000, Number.NaN)).toBeNull();
    expect(boundedExpiryDelayMs(Number.POSITIVE_INFINITY, baseMs)).toBeNull();
    expect(boundedExpiryDelayMs(baseMs + 5000, baseMs, 1000)).toBe(1000);
  });
});

describe('createBoundedExpiryController', () => {
  test('deduplicates targets, chunks >maxDelayMs waits, clears on expired/null/non-finite inputs, and isolates dispose + sync re-entry', () => {
    type Entry = { id: number; at: number; fn: () => void; cancelled: boolean };
    let nowMs = 10_000;
    let nextId = 1;
    const entries: Entry[] = [];
    const delays: number[] = [];
    const clock: BoundedExpiryClock = {
      now: () => nowMs,
      schedule: (fn, ms) => {
        delays.push(ms);
        const entry: Entry = { id: nextId++, at: nowMs + ms, fn, cancelled: false };
        entries.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
    };
    const pending = () => entries.filter((e) => !e.cancelled).length;
    const advance = (ms: number) => {
      const target = nowMs + ms;
      while (true) {
        const next = entries.filter((e) => !e.cancelled && e.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        next.cancelled = true;
        nowMs = next.at;
        next.fn();
      }
      nowMs = target;
    };

    let currentTarget: number | null = nowMs + 135_000;
    let fires = 0;
    const controller = createBoundedExpiryController(() => {
      fires += 1;
      controller.sync(currentTarget);
    }, clock);

    controller.sync(currentTarget);
    expect(pending()).toBe(1);
    expect(delays).toEqual([MAX_WIRE_NOTICE_TIMER_MS]);
    advance(25_000);
    controller.sync(currentTarget);
    expect(pending()).toBe(1);
    expect(delays).toEqual([MAX_WIRE_NOTICE_TIMER_MS]);
    advance(35_000);
    expect(fires).toBe(1);
    expect(delays).toEqual([MAX_WIRE_NOTICE_TIMER_MS, MAX_WIRE_NOTICE_TIMER_MS]);
    advance(60_000);
    expect(fires).toBe(2);
    expect(delays).toEqual([MAX_WIRE_NOTICE_TIMER_MS, MAX_WIRE_NOTICE_TIMER_MS, 15_000]);
    advance(15_000);
    expect(fires).toBe(3);
    expect(pending()).toBe(0);

    delays.length = 0;
    currentTarget = nowMs + 5000;
    controller.sync(currentTarget, nowMs);
    currentTarget = nowMs + 2000;
    controller.sync(currentTarget, nowMs);
    expect(pending()).toBe(1);
    expect(delays).toEqual([5000, 2000]);
    controller.sync(nowMs, nowMs);
    expect(pending()).toBe(0);
    controller.sync(nowMs + 2000, nowMs);
    controller.sync(Number.NaN, nowMs);
    expect(pending()).toBe(0);
    controller.sync(nowMs + 2000, nowMs);
    controller.sync(null);
    expect(pending()).toBe(0);

    controller.sync(nowMs + 3000, nowMs);
    expect(pending()).toBe(1);
    const firesBeforeDispose = fires;
    controller.dispose();
    expect(pending()).toBe(0);
    controller.sync(nowMs + 3000, nowMs);
    expect(pending()).toBe(0);
    advance(5000);
    expect(fires).toBe(firesBeforeDispose);

    let reentered = false;
    let cancelledReplacement = false;
    let syncFires = 0;
    const syncClock: BoundedExpiryClock = {
      now: () => nowMs,
      schedule: (fn) => {
        if (!reentered) {
          reentered = true;
          fn();
          return () => {};
        }
        return () => {
          cancelledReplacement = true;
        };
      },
    };
    const syncController = createBoundedExpiryController(() => {
      syncFires += 1;
      syncController.sync(nowMs + 4000, nowMs);
    }, syncClock, 1000);
    syncController.sync(nowMs + 2000, nowMs);
    expect(syncFires).toBe(1);
    syncController.dispose();
    expect(cancelledReplacement).toBe(true);
  });

  test('raw clock calls in packages/vulpine-voice-ui-state/src are limited to safeClock.ts and safeClock helpers handle non-finite clocks', () => {
    const srcDir = resolve(import.meta.dir, '..', 'src');
    const stripQuotedAndComments = (text: string) =>
      text.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/.*$/gm, ' ');
    const hasRawClock = (text: string) => /\b(?:Date|performance)\.now\s*\(/.test(stripQuotedAndComments(text));
    expect(hasRawClock("// Date.now()\n/* performance.now() */\nconst s = 'Date.now()'; // Date.now()")).toBe(false);
    expect(hasRawClock("const u = 'https://example.com'; Date.now();")).toBe(true);
    expect(hasRawClock('const t = performance.now();')).toBe(true);

    const safeClockPath = join(srcDir, 'safeClock.ts');
    const scanDir = (dir: string): string[] => {
      const hits: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) hits.push(...scanDir(full));
        else if (full !== safeClockPath && /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
          if (hasRawClock(readFileSync(full, 'utf8'))) hits.push(full);
        }
      }
      return hits;
    };
    expect(scanDir(srcDir)).toEqual([]);

    const origDateNow = Date.now;
    const origPerfDesc = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    const ctrl = createBoundedExpiryController(() => { throw new Error('must not expire on NaN clock'); });
    try {
      expect(safeWallNowMs(Number.NaN)).toBe(0);
      expect(safeWallNowMs(Number.POSITIVE_INFINITY, Number.NaN)).toBeNaN();
      expect(safeWallNowMs(Number.NEGATIVE_INFINITY, -1)).toBe(-1);
      expect(safeWallNowMs(42)).toBe(42);
      Date.now = () => Number.NaN;
      expect(safeWallNowMs()).toBe(0);
      expect(safeWallNowMs(undefined, Number.NaN)).toBeNaN();
      ctrl.sync(1_000_000);

      Object.defineProperty(globalThis, 'performance', { configurable: true, writable: true, value: { now: () => Number.NaN } });
      expect(safeMonoNowMs()).toBe(0);
      Object.defineProperty(globalThis, 'performance', { configurable: true, writable: true, value: { now: () => -5 } });
      expect(safeMonoNowMs()).toBe(0);
      Object.defineProperty(globalThis, 'performance', { configurable: true, writable: true, value: {} });
      expect(safeMonoNowMs()).toBe(0);
      Object.defineProperty(globalThis, 'performance', { configurable: true, writable: true, value: { now: () => 12.5 } });
      expect(safeMonoNowMs()).toBe(12.5);
    } finally {
      ctrl.dispose();
      Date.now = origDateNow;
      if (origPerfDesc) Object.defineProperty(globalThis, 'performance', origPerfDesc);
    }
  });
});
