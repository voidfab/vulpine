import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  NOTHING_SENT_YET,
  WRITE_IDLE,
  deriveVoiceChrome,
  describeVoiceChrome,
  dictationInsertLine,
  doorOutcomeWord,
  doorReceiptOutcome,
  formatVoiceProgressNotice,
  initialWireNotices,
  nextWriteStep,
  planWords,
  readEndedLine,
  readPositionFrom,
  readPositionLine,
  readWireNotices,
  reduceWireNotices,
  refusedReceipt,
  sttFaultBanner,
  sttFaultFrom,
  sttReasonPhrase,
  type VoiceProgressNotice,
  type WritePlan,
  type WriteStep,
} from '../src/index';
import { cleanBounded, hasUnsafeControl, stripControls } from '../src/sanitizeText';

const RAW_SNAKE_CODE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/;

describe('sanitizeText ANSI, bidi, zero-width, and UTF-8 preservation', () => {
  test('strips CSI, C1 CSI, truncated CSI, OSC, C1 OSC, and DCS sequences', () => {
    expect(stripControls('\x1b[31;1mAlert\x1b[0m')).toBe('Alert');
    expect(stripControls('\u009b38;5;196mC1\u009b0m')).toBe('C1');
    expect(stripControls('ok\x1b[38;5;196')).toBe('ok');
    expect(stripControls('\x1b]0;Window Title\x07Visible')).toBe('Visible');
    expect(stripControls('\x1b]8;;https://example.invalid\x1b\\Link\x1b]8;;\x1b\\')).toBe('Link');
    expect(stripControls('\u009d52;c;ZXZpbA==\u009cClean')).toBe('Clean');
    expect(stripControls('\x1bP1$r\x1b\\Ready')).toBe('Ready');
  });

  test('strips bidi overrides, isolates, zero-width chars, BOM, and collapses controls', () => {
    const dirty = '\ufeff\u202aHe\u200bl\u200cl\u200do\u200e\u200f\u202e\u2066\r\n\t\u2028  world\u2069\x00\x07\x7f!';
    expect(hasUnsafeControl(dirty)).toBe(true);
    expect(hasUnsafeControl('a\u200bb')).toBe(true);
    expect(hasUnsafeControl('\ufeffbom')).toBe(true);
    expect(hasUnsafeControl('x\u2066y\u2069')).toBe(true);
    const clean = stripControls(dirty);
    expect(clean).toBe('Hello world!');
    expect(hasUnsafeControl(clean)).toBe(false);
  });

  test('preserves normal punctuation and UTF-8 prose intact', () => {
    const prose = 'Fox 9: café, naïve — 99.5% done (日本語 / مرحبا) → ok? 🦊';
    expect(hasUnsafeControl(prose)).toBe(false);
    expect(stripControls(prose)).toBe(prose);
    expect(cleanBounded(`  ${prose}  `, 100)).toBe(prose);
    const clipped = cleanBounded('🦊'.repeat(20), 9);
    expect(clipped.length).toBeLessThanOrEqual(9);
    expect(hasUnsafeControl(clipped)).toBe(false);
  });

  test('matches the shared text-boundary-parity-v1.json detection and multi-pass stripping', () => {
    const fixturePath = join(
      import.meta.dir,
      '../../../vulpine-protocol/libs/gateway/gateway-client-ts/tests/fixtures/text-boundary-parity-v1.json',
    );
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
      unsafe_detection: { must_reject: { id: string; input: string }[]; must_allow: { id: string; input: string }[] };
      strip_cases: { id: string; input: string; strip: string }[];
    };
    for (const entry of fixture.unsafe_detection.must_reject) {
      expect(hasUnsafeControl(entry.input), entry.id).toBe(true);
    }
    for (const entry of fixture.unsafe_detection.must_allow) {
      expect(hasUnsafeControl(entry.input), entry.id).toBe(false);
    }
    for (const entry of fixture.strip_cases) {
      const cleaned = stripControls(entry.input, { collapseWhitespace: false });
      expect(cleaned, entry.id).toBe(entry.strip);
      expect(hasUnsafeControl(cleaned), `${entry.id} clean`).toBe(false);
    }
  });
});

describe('wireNotices progress, recovery, quiet-hours, and bounded copy', () => {
  test('formats provider_wait, tool_progress, recovery, and quiet_hours into calm plain English', () => {
    const cases: readonly [VoiceProgressNotice, string][] = [
      [{ kind: 'provider_wait' }, 'Waiting on provider.'],
      [{ kind: 'provider_wait', subject: 'deepgram_stt', elapsedMs: 14_200 }, 'Waiting on deepgram stt (14s).'],
      [{ kind: 'tool_progress', subject: 'pi_home_act', percent: 42.6, elapsedMs: 65_000 }, 'Running pi home act (43%, 1m 5s).'],
      [{ kind: 'recovery', subject: 'speech_recognition', elapsedMs: 8_000 }, 'Recovering speech recognition (8s).'],
      [{ kind: 'quiet_hours' }, 'Quiet hours active; spoken replies are held.'],
      [{ kind: 'quiet_hours', until: '07:00' }, 'Quiet hours active until 07:00; spoken replies are held.'],
      [{ kind: 'quiet_hours', detail: 'urgent_only' }, 'Quiet hours active: urgent only.'],
    ];
    for (const [notice, expected] of cases) {
      const text = formatVoiceProgressNotice(notice);
      expect(text).toBe(expected);
      expect(RAW_SNAKE_CODE.test(text)).toBe(false);
      expect(hasUnsafeControl(text)).toBe(false);
    }
  });

  test('guards non-finite durations/percentages and bounds hostile progress payloads', () => {
    const nonFinite = formatVoiceProgressNotice({
      kind: 'tool_progress',
      subject: '\x1b[31m\u200bhome_sync\u202e',
      percent: Number.NaN,
      elapsedMs: Number.POSITIVE_INFINITY,
      detail: 'waiting_for_hub\u200b',
    });
    expect(nonFinite).toBe('Running home sync: waiting for hub.');
    expect(nonFinite).not.toContain('NaN');
    expect(nonFinite).not.toContain('Infinity');
    expect(RAW_SNAKE_CODE.test(nonFinite)).toBe(false);

    expect(formatVoiceProgressNotice({ kind: 'tool_progress', percent: 180, elapsedMs: -50 })).toBe('Running tool (100%).');
    expect(formatVoiceProgressNotice({ kind: 'tool_progress', percent: -12, elapsedMs: 400 })).toBe('Running tool (0%).');
    expect(formatVoiceProgressNotice({ kind: 'provider_wait', elapsedMs: 1e12 })).toBe('Waiting on provider (24h).');

    const huge = formatVoiceProgressNotice({
      kind: 'provider_wait',
      subject: 'long_provider_'.repeat(20),
      detail: 'step_detail_'.repeat(40),
      elapsedMs: 120_000,
    });
    expect(huge.length).toBeLessThanOrEqual(200);
    expect(RAW_SNAKE_CODE.test(huge)).toBe(false);
    expect(hasUnsafeControl(huge)).toBe(false);
  });

  test('reduceWireNotices tracks and clears progress/recovery/quiet_hours notices', () => {
    let state = reduceWireNotices(
      initialWireNotices,
      { type: 'tool_progress', tool: 'pi_home_act', percent: 50, elapsedMs: 5_000 },
      100,
    );
    expect(readWireNotices(state, 150).progress).toBe('Running pi home act (50%, 5s).');
    state = reduceWireNotices(state, { type: 'tool_receipt', tool: 'pi_home_act', ok: true }, 200);
    expect(readWireNotices(state, 200).progress).toBeNull();

    state = reduceWireNotices(initialWireNotices, { type: 'recovery', subject: 'speech_recognition', elapsedMs: 3_000 }, 300);
    expect(readWireNotices(state, 350).progress).toBe('Recovering speech recognition (3s).');
    state = reduceWireNotices(state, { type: 'stt_recovered', sttRecovered: {} }, 400);
    expect(readWireNotices(state, 400).progress).toBeNull();

    state = reduceWireNotices(initialWireNotices, { type: 'quiet_hours', until: '07:00' }, 500);
    expect(readWireNotices(state, 550).progress).toBe('Quiet hours active until 07:00; spoken replies are held.');
    state = reduceWireNotices(state, { type: 'quiet_hours', active: false }, 600);
    expect(readWireNotices(state, 600).progress).toBeNull();

    state = reduceWireNotices(initialWireNotices, { type: 'provider_wait', subject: 'claude_brain', elapsedMs: 12_000 }, 700);
    expect(readWireNotices(state, 750).progress).toBe('Waiting on claude brain (12s).');
    state = reduceWireNotices(state, { type: 'disconnected' }, 800);
    expect(readWireNotices(state, 800).progress).toBeNull();
  });

  test('maps recovery, provider, and quiet_hours codes cleanly and bounds all notice strings', () => {
    expect(sttReasonPhrase('provider_wait')).toBe('waiting for the speech provider');
    expect(sttReasonPhrase('quiet_hours_active')).toBe('quiet hours are active');
    expect(sttReasonPhrase('recovering')).toBe('speech recognition is recovering');
    expect(sttReasonPhrase('\x1b[31m\u200b\ufeff')).toBe('an unknown issue');
    expect(sttReasonPhrase('a'.repeat(400)).length).toBeLessThanOrEqual(120);

    const fault = sttFaultFrom({ reason: '\u200b', recoverable: true }, Number.NaN);
    expect(fault.atMs).toBe(0);
    const banner = sttFaultBanner(fault, `\u200b${'S'.repeat(200)}`);
    expect(banner).not.toContain('()');
    expect(hasUnsafeControl(banner)).toBe(false);
    expect(banner.length).toBeLessThan(260);

    expect(doorReceiptOutcome({ ok: false, code: 'quiet_hours' })).toBe('quiet');
    expect(doorOutcomeWord('quiet')).toBe('held for quiet hours');
    expect(doorReceiptOutcome({ ok: false, code: 'provider_timeout' })).toBe('timeout');
    expect(doorReceiptOutcome({ ok: false, code: 'provider_wait' })).toBe('busy');

    expect(readEndedLine({ code: 'read_fetch_quiet_hours', reason: 'quiet_hours', atMs: 0 })).toBe('Read held for quiet hours.');
    expect(readEndedLine({ code: 'read_fetch_timeout', reason: 'timeout', atMs: 0 })).toBe('Read timed out.');
    expect(readEndedLine({ code: 'read_fetch_x', reason: '\u200b  ', atMs: 0 })).toBe('Read ended.');
    expect(readEndedLine({ code: 'read_fetch_x', reason: 'r'.repeat(400), atMs: 0 }).length).toBeLessThanOrEqual(140);

    expect(dictationInsertLine({ refused: { reason: 'quiet_hours' } })).toBe('Not typed: quiet hours are active.');
    expect(dictationInsertLine({ refused: { reason: '\u200b' } })).toBe('Not typed: an unknown issue.');
    const longInsert = dictationInsertLine({
      refused: { reason: 'a'.repeat(300), expected: 'b'.repeat(200), actual: 'c'.repeat(200) },
    });
    expect(longInsert.length).toBeLessThanOrEqual(310);

    const pos = readPositionFrom({ position: 'p'.repeat(400), wordsRemaining: 1, state: 'reading' }, Number.NaN);
    expect(pos?.atMs).toBe(0);
    expect(pos?.position.length).toBeLessThanOrEqual(200);
    expect(readPositionLine({ position: '', wordsRemaining: 1, state: 'reading', atMs: 0 })).toBe('About 1 word left.');
  });
});

describe('describeVoiceChrome plain-English error & bounded output hardening', () => {
  test('humanizes snake_case error messages, falls back to error.code, and bounds length', () => {
    const codedOnly = describeVoiceChrome(
      deriveVoiceChrome({ session: 'error', error: { code: 'quiet_hours_active', message: ' \u200b\x1b[31m ' } }),
    );
    expect(codedOnly.find((r) => r.id === 'error')?.value).toBe('quiet hours are active');

    const snakeMsg = describeVoiceChrome(
      deriveVoiceChrome({ session: 'error', error: { message: 'provider_timeout' } }),
    );
    expect(snakeMsg.find((r) => r.id === 'error')?.value).toBe('the provider timed out');

    const longErr = describeVoiceChrome(
      deriveVoiceChrome({ session: 'error', error: { message: `\ufeff\u202e${'e'.repeat(500)}` } }),
    );
    const errVal = longErr.find((r) => r.id === 'error')!.value;
    expect(errVal.length).toBeLessThanOrEqual(240);
    expect(hasUnsafeControl(errVal)).toBe(false);
  });
});

describe('writeConfirm sanitization, bounds, and fail-closed id checks', () => {
  const validPlan: WritePlan = {
    id: 'bake-42',
    title: 'Advance bake-42',
    words: 'Advance bake-42 to stage 2.',
    confirmLabel: 'Confirm advance',
  };

  test('rejects blank or control-only plan ids and sanitizes/bounds plan labels', () => {
    expect(nextWriteStep(WRITE_IDLE, { kind: 'ask', plan: { ...validPlan, id: '  \x1b[31m\u200b ' } })).toBe(WRITE_IDLE);
    const asked = nextWriteStep(WRITE_IDLE, {
      kind: 'ask',
      plan: {
        id: '\u200bbake-42\x1b[0m',
        title: `\u202e${'T'.repeat(200)}`,
        words: `\ufeff${'W'.repeat(500)}`,
        confirmLabel: `\u200b${'L'.repeat(100)}`,
      },
    });
    expect(asked.kind).toBe('asking');
    if (asked.kind === 'asking') {
      expect(asked.plan.id).toBe('bake-42');
      expect(asked.plan.title.length).toBeLessThanOrEqual(120);
      expect(asked.plan.words.length).toBeLessThanOrEqual(360);
      expect(asked.plan.confirmLabel.length).toBeLessThanOrEqual(48);
      expect(hasUnsafeControl(asked.plan.title)).toBe(false);
      expect(hasUnsafeControl(asked.plan.words)).toBe(false);
      expect(hasUnsafeControl(asked.plan.confirmLabel)).toBe(false);
    }
  });

  test('stale or mismatched planId never confirms, keeps, or settles an active write', () => {
    const asking = nextWriteStep(WRITE_IDLE, { kind: 'ask', plan: validPlan });
    expect(nextWriteStep(asking, { kind: 'confirm', planId: 'stale-1' })).toBe(asking);
    expect(nextWriteStep(asking, { kind: 'confirm', planId: '' })).toBe(asking);
    expect(nextWriteStep(asking, { kind: 'keep', planId: 'stale-1' })).toBe(asking);

    const sending = nextWriteStep(asking, { kind: 'confirm', planId: 'bake-42' });
    expect(sending.kind).toBe('sending');

    expect(nextWriteStep(sending, { kind: 'settle', planId: 'stale-1', receipt: { ok: true, words: 'Done.' } })).toBe(sending);
    const settled = nextWriteStep(sending, {
      kind: 'settle',
      planId: 'bake-42',
      receipt: { ok: true, words: `\x1b[32m\u200b${'D'.repeat(400)}` },
    });
    expect(settled.kind).toBe('idle');
    if (settled.kind === 'idle') {
      expect(settled.receipt?.planId).toBe('bake-42');
      expect(settled.receipt?.words.length).toBeLessThanOrEqual(300);
      expect(hasUnsafeControl(settled.receipt?.words ?? '')).toBe(false);
    }

    const forgedAsking: WriteStep = { kind: 'asking', plan: { ...validPlan, id: '' } };
    expect(nextWriteStep(forgedAsking, { kind: 'confirm' })).toBe(forgedAsking);
  });

  test('planWords and refusedReceipt stay bounded, idempotent, and zero-width clean', () => {
    const huge = planWords(`\u200b\u202e${'x'.repeat(500)}`);
    expect(huge.endsWith(NOTHING_SENT_YET)).toBe(true);
    expect(huge.length).toBeLessThanOrEqual(360 + 1 + NOTHING_SENT_YET.length);
    expect(hasUnsafeControl(huge)).toBe(false);
    expect(planWords(huge)).toBe(huge);

    expect(refusedReceipt(new Error('\x1b[31m\u200b  '))).toEqual({ ok: false, words: 'Not done: unknown error' });
    const longRefused = refusedReceipt(new Error('🦊'.repeat(200)));
    expect(longRefused.words.length).toBeLessThanOrEqual('Not done: '.length + 300);
    expect(hasUnsafeControl(longRefused.words)).toBe(false);
  });
});
