import { describe, expect, test } from 'bun:test';

import {
  WRITE_IDLE,
  askAnswerText,
  askButtons,
  askItems,
  askMethod,
  capabilitiesFromPcm,
  chartModel,
  cleanBounded,
  createBoundedExpiryController,
  createRelativeTimeoutController,
  deriveVoiceChrome,
  describeVoiceChrome,
  dictationInsertLine,
  doorFromToolActivity,
  doorReceiptOutcome,
  effectiveLinkClockMs,
  formatDelta,
  formatNumber,
  formatVoiceProgressNotice,
  frameAsCard,
  hasLoneSurrogate,
  hasUnsafeControl,
  heatmapModel,
  initialLinkClockAnchor,
  initialWireNotices,
  isWireNoticeError,
  nextWireNoticeExpiryMs,
  nextWriteStep,
  pageSpecOf,
  phaseLedMode,
  presentationFor,
  readEndedFromError,
  readEndedIsOwn,
  readEndedLine,
  readPositionFrom,
  readPositionLine,
  readRequested,
  readWireNotices,
  reconcileLinkClockAnchor,
  reduceWireNotices,
  resolveVoiceChromeNotices,
  scheduleDefaultTimeout,
  stripControls,
  sttFaultBanner,
  sttFaultClearedBy,
  sttFaultFrom,
  sttFaultMicReason,
  svgDataUri,
  templateSvgOk,
  wireErrorCode,
  writeOpen,
  type WireNotices,
} from '../src/index';

describe('nr-s1 boundary hardening (vulpine-voice-ui-state)', () => {
  test('sanitizeText detects and strips lone UTF-16 surrogates while preserving valid surrogate pairs', () => {
    const loneHigh = 'a\uD800b';
    const loneLow = 'a\uDC00b';
    const reversed = 'a\uDC00\uD800b';
    const splitCsi = '\x1b\uD800[31mRed';
    const validEmoji = 'Fox 🦊 ok';

    expect(hasLoneSurrogate(loneHigh)).toBe(true);
    expect(hasLoneSurrogate(loneLow)).toBe(true);
    expect(hasLoneSurrogate(reversed)).toBe(true);
    expect(hasLoneSurrogate(validEmoji)).toBe(false);
    expect(hasLoneSurrogate('')).toBe(false);
    expect(callRaw(hasLoneSurrogate, null)).toBe(false);
    expect(hasUnsafeControl(loneHigh)).toBe(true);
    expect(hasUnsafeControl(loneLow)).toBe(true);
    expect(hasUnsafeControl(loneHigh, { multiline: true })).toBe(true);
    expect(hasUnsafeControl(validEmoji)).toBe(false);

    expect(stripControls(loneHigh)).toBe('ab');
    expect(stripControls(loneLow)).toBe('ab');
    expect(stripControls(reversed)).toBe('ab');
    expect(stripControls(splitCsi)).toBe('Red');
    expect(stripControls('x\uD800\uD83D\uDE00y')).toBe('x😀y');
    expect(stripControls(validEmoji)).toBe(validEmoji);
    expect(cleanBounded(`  ${loneHigh} 😀 `, 20)).toBe('ab 😀');
    expect(
      pageSpecOf({
        name: 'weather',
        title: `Forecast ${loneHigh}`,
        summary: 'Valid summary',
        url: 'https://example.com/weather',
      }),
    ).toBeNull();
  });

  test('templateSvgOk rejects lone surrogates and svgDataUri never throws URIError', () => {
    expect(templateSvgOk('<svg><text>🦊</text></svg>')).toBe(true);
    expect(templateSvgOk('<svg>\uD800</svg>')).toBe(false);
    expect(templateSvgOk('<svg>\uDC00</svg>')).toBe(false);
    expect(templateSvgOk('<svg>\uDC00\uD800</svg>')).toBe(false);

    const uri = svgDataUri('<svg>\uD800\uDC00bad\uD800</svg>');
    expect(uri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(uri.slice('data:image/svg+xml;charset=utf-8,'.length))).toContain('\uFFFD');
  });

  test('dialogs never split UTF-16 surrogate pairs when truncating to maxChars', () => {
    const inputDialog = { method: 'input', options: [] };
    const selectDialog = { method: 'select', options: ['abcd😀ef'] };

    const inputAnswer = askAnswerText(inputDialog, { kind: 'input', value: 'abcd😀ef' }, { maxChars: 5 });
    expect(inputAnswer).toBe('abcd');
    expect(hasUnsafeControl(inputAnswer ?? '')).toBe(false);

    const items = askItems(selectDialog, { maxChars: 5 });
    expect(items).toEqual([{ value: 'abcd😀ef', label: 'abcd' }]);
    const selectAnswer = askAnswerText(selectDialog, { kind: 'select', option: 'abcd😀ef' }, { maxChars: 5 });
    expect(selectAnswer).toBe('abcd');
  });

  test('reconcileLinkClockAnchor normalizes non-finite/negative fields and keeps reference stability', () => {
    const init = initialLinkClockAnchor(1000);
    const bad = { attempt: Number.NaN, delayMs: -50, scheduledAtMs: Number.NaN };
    const a1 = reconcileLinkClockAnchor(init, bad, 5000, 1000);
    expect(a1).toEqual({ attempt: 0, delayMs: 0, scheduledAtMs: null, baseMs: null, monoMs: 1000 });
    expect(reconcileLinkClockAnchor(a1, bad, 6000, 1000)).toBe(a1);

    const neg = reconcileLinkClockAnchor(a1, { attempt: -3, delayMs: Number.POSITIVE_INFINITY, scheduledAtMs: Number.POSITIVE_INFINITY }, 5000, 2000);
    expect(neg).toEqual({ attempt: 0, delayMs: 0, scheduledAtMs: null, baseMs: null, monoMs: 2000 });
  });

  test('frameAsCard ignores prototype-inherited properties on chart, table, and heatmap payloads', () => {
    const chartProto = { title: 'Spoof', unit: 'ms', series: [{ label: 'a', values: [1, 2] }] };
    const tableProto = { columns: ['a'], rows: [['1']] };
    const heatmapProto = { title: 'Spoof', x_labels: ['x'], y_labels: ['y'], cells: [[1]] };

    expect(frameAsCard('bar.v1', Object.create(chartProto))).toBeNull();
    expect(frameAsCard('table.v1', Object.create(tableProto))).toBeNull();
    expect(frameAsCard('heatmap.v1', Object.create(heatmapProto))).toBeNull();
  });
});

function callRaw(fn: (...args: never[]) => unknown, ...args: unknown[]): unknown {
  return Reflect.apply(fn, undefined, args);
}

describe('nw-s1 non-panel boundary hardening (vulpine-voice-ui-state)', () => {
  test('index & describe reject inherited prototype properties and non-string phase coercion', () => {
    expect(callRaw(capabilitiesFromPcm, Object.create({ inputPcm: true, outputPcm: true }))).toEqual({
      speech: false,
      dictation: false,
      voice: false,
    });
    expect(callRaw(capabilitiesFromPcm, null)).toEqual({ speech: false, dictation: false, voice: false });
    expect(() => callRaw(presentationFor, { toString: () => 'idle' }, false)).toThrow('Unsupported voice phase');
    expect(() => callRaw(phaseLedMode, { toString: () => 'idle' })).toThrow('Unsupported voice phase');
    expect(() => callRaw(deriveVoiceChrome, Object.create({ session: 'listening' }))).toThrow('Unsupported voice phase');

    const inheritedInput = Object.assign(
      Object.create({
        reducedMotion: 'always',
        prefersReducedMotion: true,
        inputLevel: 0.9,
        asleep: true,
        capabilities: { speech: true, dictation: true, voice: true },
        error: { message: 'spoofed' },
        endedReason: 'cancelled',
      }),
      { session: 'idle' as const },
    );
    const derived = deriveVoiceChrome(inheritedInput);
    expect(derived.presentation).toBe('idle');
    expect(derived.reducedMotion).toBe('system');
    expect(derived.reducedMotionActive).toBe(false);
    expect(derived.inputLevel).toBe(0);
    expect(derived.capabilities).toEqual({ speech: false, dictation: false, voice: false });
    expect(derived.error).toBeNull();
    expect(derived.endedReason).toBeNull();

    const badFields = callRaw(deriveVoiceChrome, {
      session: 'idle',
      reducedMotion: 'invalid',
      endedReason: 'invalid',
      capabilities: Object.create({ speech: true }),
      error: Object.create({ message: 'inherited-err' }),
    });
    expect(badFields).toEqual({
      presentation: 'idle',
      session: 'idle',
      inputLevel: 0,
      outputLevel: 0,
      effectiveLevel: 0,
      error: null,
      reducedMotion: 'system',
      reducedMotionActive: false,
      capabilities: { speech: false, dictation: false, voice: false },
      endedReason: null,
    });

    const loneErr = deriveVoiceChrome({
      session: 'error',
      error: { code: 'bad\uD800code', message: 'msg\uD800x' },
    });
    expect(hasUnsafeControl(loneErr.error?.message ?? '')).toBe(false);
    expect(hasUnsafeControl(loneErr.error?.code ?? '')).toBe(false);

    const inheritedChrome = Object.assign(
      Object.create({
        presentation: 'speaking',
        inputLevel: 0.9,
        reducedMotionActive: true,
        error: { message: 'inherited-error' },
        endedReason: 'cancelled',
        capabilities: { speech: true },
      }),
      { session: 'idle' as const },
    );
    const rows = describeVoiceChrome(inheritedChrome);
    expect(rows.find((r) => r.id === 'presentation')?.value).toBe('idle');
    expect(rows.find((r) => r.id === 'input')?.value).toBe('0.00');
    expect(rows.find((r) => r.id === 'reduced-motion')?.value).toBe('off');
    expect(rows.find((r) => r.id === 'error')?.value).toBe('none');
    expect(rows.find((r) => r.id === 'ended')?.value).toBe('none');
    expect(rows.find((r) => r.id === 'capabilities')?.value).toBe('none');
    const errRows = describeVoiceChrome({
      ...deriveVoiceChrome({ session: 'error' }),
      error: Object.create({ message: 'proto-msg', code: 'provider_timeout' }),
    });
    expect(errRows.find((r) => r.id === 'error')?.value).toBe('none');
  });

  test('wireNotices enforces Object.hasOwn, dense ownReads, and lone-surrogate/pair-safe IDs', () => {
    const inheritedEvent = Object.create({
      type: 'tool_receipt',
      tool: 'home',
      ok: true,
      reason: 'transport_closed',
      recoverable: true,
      session_id: 's1',
      code: 'read_fetch_cancelled',
      requestId: 'r1',
      message: 'read_fetch_cancelled: x',
      refused: { reason: 'insert_failed' },
      kind: 'provider_wait',
      subject: 'brain',
      position: 'part 1',
      wordsRemaining: 10,
      outcome: 'error',
      errorUntil: 9999,
    });
    expect(reduceWireNotices(initialWireNotices, inheritedEvent, 100)).toBe(initialWireNotices);
    expect(callRaw(sttFaultFrom, inheritedEvent, -0)).toEqual({
      reason: '',
      recoverable: false,
      sessionId: null,
      atMs: 0,
    });
    expect(Object.is(Reflect.get(Object(callRaw(sttFaultFrom, {}, -0)), 'atMs'), 0)).toBe(true);
    expect(callRaw(sttFaultBanner, inheritedEvent)).toContain('an unknown issue');
    expect(callRaw(sttFaultMicReason, inheritedEvent)).toBeNull();
    expect(callRaw(sttFaultClearedBy, sttFaultFrom({ reason: 'x', recoverable: true, session_id: 's1' }, 0), inheritedEvent)).toBe(false);
    expect(callRaw(doorReceiptOutcome, inheritedEvent)).toBe('failed');
    expect(callRaw(wireErrorCode, inheritedEvent)).toBeNull();
    expect(callRaw(readEndedFromError, inheritedEvent, 10)).toBeNull();
    expect(callRaw(readEndedLine, inheritedEvent)).toBe('Read ended.');
    expect(callRaw(dictationInsertLine, inheritedEvent)).toBe('Inserted.');
    expect(callRaw(formatVoiceProgressNotice, inheritedEvent)).toBe('');
    expect(callRaw(readPositionFrom, inheritedEvent, 10)).toBeNull();
    expect(callRaw(readPositionLine, inheritedEvent)).toBe('About 0 words left.');
    expect(callRaw(doorFromToolActivity, inheritedEvent, 10)).toBeNull();
    expect(callRaw(isWireNoticeError, inheritedEvent)).toBe(false);
    expect(callRaw(nextWireNoticeExpiryMs, Object.create({ door: { tool: 'x', outcome: 'busy', atMs: 100 } }), 100)).toBeNull();
    expect(
      resolveVoiceChromeNotices(
        Object.create({ session: 'listening', capabilities: { dictation: true } }),
        Object.create({ sttBanner: 'spoof', waking: 'spoof', micReason: 'spoof' }),
      ),
    ).toEqual({
      bannerSlot: 'error',
      bannerText: null,
      sttBanner: null,
      waking: null,
      micCtaEnabled: false,
      micReason: null,
    });

    const pairBoundaryId = `${'a'.repeat(127)}😀`;
    const reqState = readRequested(initialWireNotices, pairBoundaryId);
    expect(reqState.ownReads?.[0]?.length).toBe(127);
    expect(hasUnsafeControl(reqState.ownReads?.[0] ?? '')).toBe(false);
    expect(readRequested(initialWireNotices, '\uD800')).toBe(initialWireNotices);
    expect(wireErrorCode({ code: 'bad\uD800code' })).toBeNull();
    expect(readEndedFromError({ code: 'read_fetch_cancelled\uD800' }, 5)).toBeNull();

    const sparseReads: string[] = [];
    sparseReads[2] = 'r-real';
    const sparseState: WireNotices = { ...initialWireNotices, ownReads: sparseReads };
    const allHoles: string[] = [];
    allHoles.length = 3;
    const holeState: WireNotices = { ...initialWireNotices, ownReads: allHoles };
    Object.defineProperty(Array.prototype, 0, { value: 'r-proto', configurable: true, writable: true });
    try {
      expect(readEndedIsOwn(sparseState, { code: 'read_fetch_cancelled', reason: 'cancelled', atMs: 1, requestId: 'r-proto' })).toBe(false);
      expect(readEndedIsOwn(sparseState, { code: 'read_fetch_cancelled', reason: 'cancelled', atMs: 1, requestId: 'r-real' })).toBe(true);
      expect(readEndedIsOwn(holeState, { code: 'read_fetch_cancelled', reason: 'cancelled', atMs: 1, requestId: 'r-any' })).toBe(true);
      const added = readRequested(sparseState, 'r-next');
      expect(added.ownReads).toEqual(['r-real', 'r-next']);
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }

    const manual = readWireNotices(
      {
        ...initialWireNotices,
        reading: { position: 'Part 1', wordsRemaining: Number.NaN, state: 'reading\uD800', atMs: 0 },
      },
      10,
    );
    expect(manual.position).toEqual({ line: 'Part 1', wordsRemaining: 0, state: 'reading' });
  });

  test('writeConfirm, dialogs, linkClock, and relativeTimeout enforce Object.hasOwn, dense arrays, and finite/UTF-16 safety', () => {
    const inheritedPlan = Object.create({ id: 'p1', title: 'T', words: 'W', confirmLabel: 'Go' });
    expect(nextWriteStep(WRITE_IDLE, { kind: 'ask', plan: inheritedPlan })).toBe(WRITE_IDLE);
    expect(callRaw(nextWriteStep, WRITE_IDLE, Object.create({ kind: 'ask', plan: { id: 'p1', title: 'T', words: 'W', confirmLabel: 'Go' } }))).toBe(WRITE_IDLE);
    expect(callRaw(writeOpen, Object.create({ kind: 'sending' }))).toBe(true);

    expect(callRaw(askMethod, Object.create({ method: 'confirm', options: [] }))).toBeNull();
    expect(callRaw(askAnswerText, { method: 'confirm', options: [] }, Object.create({ kind: 'confirm', confirmed: true }))).toBeNull();
    const sparseOpts: string[] = [];
    sparseOpts[1] = 'Kitchen';
    Object.defineProperty(Array.prototype, 0, { value: 'ProtoRoom', configurable: true, writable: true });
    try {
      const dlg = { method: 'select', options: sparseOpts };
      expect(askItems(dlg)).toEqual([{ value: 'Kitchen', label: 'Kitchen' }]);
      expect(askAnswerText(dlg, { kind: 'select', option: 'ProtoRoom' })).toBeNull();
      expect(askButtons(dlg)).toEqual([
        { label: 'Kitchen', text: 'Kitchen', cancel: false },
        { label: 'Cancel', text: 'cancel', cancel: true },
      ]);
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
    const loneFromCustomClean = askAnswerText(
      { method: 'input', options: [] },
      { kind: 'input', value: 'ok' },
      { clean: () => 'bad\uD800val' },
    );
    expect(loneFromCustomClean).toBe('badval');
    expect(hasUnsafeControl(loneFromCustomClean ?? '')).toBe(false);

    const init = initialLinkClockAnchor(-0);
    expect(Object.is(init.monoMs, 0)).toBe(true);
    expect(Object.is(effectiveLinkClockMs(null, null, -0, -0), 0)).toBe(true);
    const inheritedLink = Object.create({ attempt: 3, delayMs: 5000, scheduledAtMs: 1000 });
    const rec = reconcileLinkClockAnchor(init, inheritedLink, 2000, 100);
    expect(rec).toEqual({ attempt: 0, delayMs: 0, scheduledAtMs: null, baseMs: null, monoMs: 100 });
    const inheritedPrev = Object.create(rec);
    const recFromProto = reconcileLinkClockAnchor(inheritedPrev, { attempt: 0, delayMs: 0, scheduledAtMs: null }, 2000, 100);
    expect(recFromProto).not.toBe(inheritedPrev);
    expect(Object.hasOwn(recFromProto, 'monoMs')).toBe(true);

    const delays: number[] = [];
    const ctrl = createRelativeTimeoutController({
      schedule: (_fn, ms) => {
        delays.push(ms);
        return () => {};
      },
    });
    ctrl.arm(-0, () => {});
    expect(delays).toHaveLength(1);
    expect(Object.is(delays[0], 0)).toBe(true);
    ctrl.dispose();

    const savedSetTimeout = Reflect.get(globalThis, 'setTimeout');
    let called = 0;
    try {
      Reflect.set(globalThis, 'setTimeout', () => {
        called += 1;
        return 1;
      });
      scheduleDefaultTimeout(() => {}, Number.NaN);
      scheduleDefaultTimeout(() => {}, Number.POSITIVE_INFINITY);
      scheduleDefaultTimeout(() => {}, -5);
      expect(called).toBe(0);
    } finally {
      Reflect.set(globalThis, 'setTimeout', savedSetTimeout);
    }
  });

  test('wireNotices stale-timer/state/outcome/parity, linkClock baseMs healing, describe closed presentation, and panel formatting/bounds', () => {
    const callbacks: Array<() => void> = [];
    let fires = 0;
    const ctrl = createBoundedExpiryController(
      () => {
        fires += 1;
      },
      {
        now: () => 1_000,
        schedule: (fn) => {
          callbacks.push(fn);
          return () => {};
        },
      },
    );
    ctrl.sync(5_000, 1_000);
    ctrl.sync(8_000, 1_000);
    expect(callbacks).toHaveLength(2);
    callbacks[0]!();
    expect(fires).toBe(0);
    callbacks[1]!();
    expect(fires).toBe(1);
    ctrl.dispose();
    expect(() => callRaw(createBoundedExpiryController, null, null)).not.toThrow();

    expect(callRaw(reduceWireNotices, null, { type: 'tool_receipt', tool: 'home', ok: true }, 10)).toMatchObject({
      door: { tool: 'home', outcome: 'done', atMs: 10 },
    });
    expect(callRaw(readRequested, null, 'r-safe')).toMatchObject({ ownReads: ['r-safe'] });
    const badDoorReading = readWireNotices(
      { ...initialWireNotices, door: { tool: 'home', outcome: 'bogus' as 'failed', atMs: 100 } },
      200,
    );
    expect(badDoorReading.door).toEqual({ tool: 'home', outcome: 'failed', word: 'failed' });

    const paddedFinished: WireNotices = {
      ...initialWireNotices,
      reading: { position: 'Done.', wordsRemaining: 0, state: '\x1b[31mfinished\x1b[0m ', atMs: 1_000 },
    };
    expect(readWireNotices(paddedFinished, 2_000).position?.state).toBe('finished');
    expect(nextWireNoticeExpiryMs(paddedFinished, 2_000)).toBe(6_000);

    const healedNull = reconcileLinkClockAnchor(
      { attempt: 1, delayMs: 1_000, scheduledAtMs: 5_000, baseMs: null, monoMs: 100 },
      { attempt: 1, delayMs: 1_000, scheduledAtMs: 5_000 },
      5_000,
      100,
    );
    expect(healedNull.baseMs).toBe(5_000);
    const healedLag = reconcileLinkClockAnchor(
      { attempt: 1, delayMs: 1_000, scheduledAtMs: 5_000, baseMs: 4_000, monoMs: 100 },
      { attempt: 1, delayMs: 1_000, scheduledAtMs: 5_000 },
      5_000,
      100,
    );
    expect(healedLag.baseMs).toBe(5_000);

    const badPresRows = describeVoiceChrome({
      ...deriveVoiceChrome({ session: 'idle' }),
      presentation: 'bogus_phase' as 'idle',
    });
    expect(badPresRows.find((r) => r.id === 'presentation')?.value).toBe('idle');

    expect(formatNumber(999.6)).toBe('1,000');
    expect(formatDelta(-1e-12)).toBe('±0');
    expect(formatDelta(1e-12, '%')).toBe('±0%');

    const mixedStack = chartModel({
      mark: 'bar',
      stacked: true,
      series: [
        { label: 'pos', values: [100] },
        { label: 'neg', values: [-90] },
      ],
    });
    expect(mixedStack.yMax).toBeGreaterThanOrEqual(100);
    const rollover = chartModel({
      mark: 'bar',
      series: [{ label: 'hits', values: [999_999] }],
    });
    expect(rollover.yTicks.some((t) => t.label.includes('1000k'))).toBe(false);

    const hugeLabels = Array.from({ length: 20_000 }, () => 'a');
    expect(() => heatmapModel({ x_labels: hugeLabels, y_labels: ['y'], cells: [[1]] })).toThrow();
    const sparseChoices: unknown[] = [];
    sparseChoices.length = 1_000_000;
    const fileRes = frameAsCard('file.v1', {
      title: 'Doc',
      summary: 'Summary',
      sha256: 'abc',
      mime: 'text/plain',
      choices: sparseChoices,
    });
    expect(fileRes?.title).toBe('Doc');

    const savedSet = Reflect.get(globalThis, 'setTimeout');
    const savedClear = Reflect.get(globalThis, 'clearTimeout');
    let clearCount = 0;
    let scheduledCb: (() => void) | null = null;
    try {
      Reflect.set(globalThis, 'setTimeout', (cb: () => void) => {
        scheduledCb = cb;
        return 77;
      });
      Reflect.set(globalThis, 'clearTimeout', () => {
        clearCount += 1;
      });
      const cancelA = scheduleDefaultTimeout(() => {}, 10);
      cancelA();
      cancelA();
      expect(clearCount).toBe(1);
      const cancelB = scheduleDefaultTimeout(() => {}, 10);
      scheduledCb?.();
      cancelB();
      expect(clearCount).toBe(1);
    } finally {
      Reflect.set(globalThis, 'setTimeout', savedSet);
      Reflect.set(globalThis, 'clearTimeout', savedClear);
    }
  });
});
