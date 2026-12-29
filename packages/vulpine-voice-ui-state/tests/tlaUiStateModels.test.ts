import { describe, expect, test } from 'bun:test';

import {
  MAX_WIRE_NOTICE_TIMER_MS,
  NO_PANEL_HOLD,
  OWN_READS_KEPT,
  PANEL_HOLD_GRACE_MS,
  STT_WAKING_WORDS,
  WIRE_NOTICE_HOLD_MS,
  WRITE_IDLE,
  askAnswerText,
  askButtons,
  askItems,
  askMethod,
  boundedExpiryDelayMs,
  capabilitiesFromPcm,
  deriveVoiceChrome,
  describeVoiceChrome,
  holdPanel,
  initialWireNotices,
  nextWireNoticeExpiryMs,
  nextWriteStep,
  panelTimerDelay,
  phaseLedMode,
  readRequested,
  readWireNotices,
  reduceWireNotices,
  releasePanel,
  resolveVoiceChromeNotices,
  sttFaultClearedBy,
  sttFaultFrom,
  writeOpen,
  type AskDialog,
  type PanelHold,
  type VoiceChromeBannerSlot,
  type VoiceChromeNoticePriority,
  type VoiceChromePriorityInput,
  type VoiceSessionPhase,
  type WireNotices,
  type WritePlan,
  type WriteStep,
} from '../src';
import * as chromeModel from './tla/deriveVoiceChrome.tla';
import * as panelHoldModel from './tla/panelHold.tla';
import * as wireModel from './tla/wireNotices.tla';
import * as writeDialogModel from './tla/writeConfirmDialog.tla';

function assertPanelHoldInvariants(): void {
  expect(panelHoldModel.noTimerWhenHeldOrNoExpiryOrBadClock()).toBe(true);
  expect(panelHoldModel.delayDefinedWhenActive()).toBe(true);
  expect(panelHoldModel.delayBoundedByExpiryOrGrace()).toBe(true);
  expect(panelHoldModel.releasedAtInBounds()).toBe(true);
  expect(panelHoldModel.pastExpiryAndGraceIsImmediate()).toBe(true);
  expect(panelHoldModel.unheldAfterReleaseGetsGrace()).toBe(true);
}

function assertWireModelInvariants(): void {
  expect(wireModel.ownReadsBounded()).toBe(true);
  expect(wireModel.ownReadsUnique()).toBe(true);
  expect(wireModel.readAndPositionMutuallyExclusive()).toBe(true);
  expect(wireModel.cleanAfterDisconnect()).toBe(true);
  expect(wireModel.noLoadingAfterSttError()).toBe(true);
  expect(wireModel.noFaultOrLoadingAfterTranscript()).toBe(true);
  expect(wireModel.noToolProgressAfterReceipt()).toBe(true);
  expect(wireModel.noRecoveryAfterSttRecoveredOrReady()).toBe(true);
  expect(wireModel.noCrossSessionFaultAndLoading()).toBe(true);
  expect(wireModel.nextExpiryMatchesEarliestReadLapse()).toBe(true);
  expect(wireModel.noSpuriousExpiryWhenOnlyPersistentOrExpired()).toBe(true);
}

function assertWriteDialogInvariants(): void {
  expect(writeDialogModel.writeIdleHasNoActivePlan()).toBe(true);
  expect(writeDialogModel.planIdsMonotonic()).toBe(true);
  expect(writeDialogModel.dialogIdsMonotonic()).toBe(true);
  expect(writeDialogModel.validDialogAnswerForMethod()).toBe(true);
  expect(writeDialogModel.noStuckActiveAfterReset()).toBe(true);
}

function assertVoiceChromeInvariants(): void {
  expect(chromeModel.noEnabledMicWithRecoverableSttFault()).toBe(true);
  expect(chromeModel.noEnabledMicWithoutDictationOrDuringFaultOrError()).toBe(true);
  expect(chromeModel.noSimultaneousWakingAndErrorBanners()).toBe(true);
  expect(chromeModel.reducedMotionZerosAllEnergy()).toBe(true);
  expect(chromeModel.errorPhaseIsIdleOffAndEndedError()).toBe(true);
  expect(chromeModel.asleepOnlyWhenIdle()).toBe(true);
  expect(chromeModel.livePhaseClearsEndedReason()).toBe(true);
  expect(chromeModel.ledMatchesPresentationAndPhase()).toBe(true);
  expect(chromeModel.effectiveLevelMatchesActiveChannel()).toBe(true);
}

function wireReadingKey(state: WireNotices, t: number): string {
  const r = readWireNotices(state, t, 'Vigil');
  return JSON.stringify([r.sttBanner, r.micReason, r.door, r.read, r.position, r.waking, r.progress]);
}

function candidateNoticeExpiries(state: WireNotices): number[] {
  const times = [
    state.door?.atMs,
    state.readEnded?.atMs,
    state.reading?.state === 'finished' ? state.reading.atMs : undefined,
  ];
  return times
    .filter((at): at is number => typeof at === 'number' && Number.isFinite(at))
    .map((at) => at + WIRE_NOTICE_HOLD_MS)
    .filter((exp) => Number.isFinite(exp))
    .sort((a, b) => a - b);
}

function expectedEarliestLapse(state: WireNotices, candidates: readonly number[], nowMs: number, baseKey: string): number | null {
  for (const candidate of candidates) {
    if (candidate > nowMs && wireReadingKey(state, candidate) !== baseKey) return candidate;
  }
  return null;
}

function assertBoundedDelayConvergence(actual: number, nowMs: number): void {
  let cursor = nowMs;
  let steps = 0;
  while (cursor < actual && steps < 10) {
    const delay = boundedExpiryDelayMs(actual, cursor);
    expect(delay).not.toBeNull();
    expect(delay ?? 0).toBeGreaterThanOrEqual(1);
    expect(delay ?? 0).toBeLessThanOrEqual(MAX_WIRE_NOTICE_TIMER_MS);
    cursor += delay ?? 0;
    steps += 1;
  }
  expect(cursor).toBe(actual);
}

function assertWireExpiryParityAt(state: WireNotices, candidates: readonly number[], nowMs: number): void {
  const baseKey = wireReadingKey(state, nowMs);
  const expected = expectedEarliestLapse(state, candidates, nowMs, baseKey);
  const actual = nextWireNoticeExpiryMs(state, nowMs);
  expect(actual).toBe(expected);
  if (actual !== null) {
    expect(wireReadingKey(state, actual - 1)).toBe(baseKey);
    expect(wireReadingKey(state, actual)).not.toBe(baseKey);
    assertBoundedDelayConvergence(actual, nowMs);
    return;
  }
  expect(wireReadingKey(state, nowMs + 1)).toBe(baseKey);
  expect(wireReadingKey(state, nowMs + WIRE_NOTICE_HOLD_MS)).toBe(baseKey);
  expect(wireReadingKey(state, nowMs + 1_000_000)).toBe(baseKey);
}

function buildWireNoticeMatrix(): WireNotices[] {
  const doorOptions: Array<WireNotices['door']> = [
    null,
    { tool: 'home', outcome: 'busy', atMs: 1000 },
    { tool: 'home', outcome: 'timeout', atMs: 2500 },
    { tool: 'home', outcome: 'failed', atMs: Number.NaN },
    { tool: 'home', outcome: 'failed', atMs: Number.POSITIVE_INFINITY },
  ];
  const readEndedOptions: Array<WireNotices['readEnded']> = [
    null,
    { code: 'read_fetch_failed', reason: 'failed', atMs: 1000 },
    { code: 'read_fetch_cancelled', reason: 'cancelled', atMs: 3000 },
    { code: 'read_fetch_failed', reason: 'failed', atMs: Number.NaN },
  ];
  const readingOptions: Array<WireNotices['reading']> = [
    null,
    { position: 'Part 1', wordsRemaining: 10, state: 'reading', atMs: 1000 },
    { position: 'Part 1', wordsRemaining: 10, state: 'paused', atMs: 1000 },
    { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: 1000 },
    { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: 2000 },
    { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: 4000 },
    { position: 'Done.', wordsRemaining: 0, state: 'finished', atMs: Number.NaN },
  ];
  const persistentOptions: Array<Pick<WireNotices, 'sttFault' | 'sttLoading' | 'progress'>> = [
    { sttFault: null, sttLoading: null, progress: null },
    {
      sttFault: { reason: 'transport_closed', recoverable: true, sessionId: 's1', atMs: 1000 },
      sttLoading: { sessionId: 's1' },
      progress: { kind: 'provider_wait', subject: 'brain', atMs: 1000 },
    },
  ];
  const states: WireNotices[] = [];
  for (const persistent of persistentOptions) {
    for (const door of doorOptions) {
      for (const readEnded of readEndedOptions) {
        for (const reading of readingOptions) {
          states.push({ ...initialWireNotices, ...persistent, door, readEnded, reading });
        }
      }
    }
  }
  return states;
}

describe('TLA-ts UI state models offline parity', () => {
  test('wireNotices.tla.ts actions and invariants match reduceWireNotices / readWireNotices', () => {
    let real: WireNotices = initialWireNotices;
    let now = 100;

    const checkMutualExcl = () => {
      const reading = readWireNotices(real, now);
      expect(reading.read !== null && reading.position !== null).toBe(false);
      expect((real.ownReads ?? []).length).toBeLessThanOrEqual(OWN_READS_KEPT);
      assertWireModelInvariants();
    };

    wireModel.onSttLoading('s1');
    real = reduceWireNotices(real, { type: 'stt_loading', sttLoading: { session_id: 's1' } }, now);
    expect(readWireNotices(real, now).waking).not.toBeNull();
    checkMutualExcl();

    wireModel.onProgress('recovery', true);
    real = reduceWireNotices(real, { type: 'recovery', subject: 'stt' }, now);
    wireModel.onSttReady('s1');
    real = reduceWireNotices(real, { type: 'stt_ready', sttReady: { session_id: 's1' } }, now);
    expect(readWireNotices(real, now).waking).toBeNull();
    expect(readWireNotices(real, now).progress).toBeNull();
    checkMutualExcl();

    wireModel.onSttLoading('s1');
    real = reduceWireNotices(real, { type: 'stt_loading', sttLoading: { session_id: 's1' } }, now);
    wireModel.onSttError('s1');
    real = reduceWireNotices(real, { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: true, session_id: 's1' } }, now);
    expect(readWireNotices(real, now).waking).toBeNull();
    expect(readWireNotices(real, now).sttBanner).not.toBeNull();
    checkMutualExcl();

    wireModel.onProgress('recovery', true);
    real = reduceWireNotices(real, { type: 'recovery', subject: 'stt' }, now);
    wireModel.onSttRecovered('s1');
    real = reduceWireNotices(real, { type: 'stt_recovered', sttRecovered: { session_id: 's1' } }, now);
    expect(readWireNotices(real, now).sttBanner).toBeNull();
    expect(readWireNotices(real, now).progress).toBeNull();
    checkMutualExcl();

    wireModel.onProgress('tool_progress', true);
    real = reduceWireNotices(real, { type: 'tool_progress', tool: 'home' }, now);
    wireModel.onToolReceipt();
    real = reduceWireNotices(real, { type: 'tool_receipt', tool: 'home', ok: true }, now);
    expect(readWireNotices(real, now).door).not.toBeNull();
    expect(readWireNotices(real, now).progress).toBeNull();
    checkMutualExcl();

    wireModel.onReadRequested('r1');
    wireModel.onReadRequested('r2');
    wireModel.onReadRequested('r3');
    real = readRequested(readRequested(readRequested(real, 'r1'), 'r2'), 'r3');
    wireModel.onReadingProgress('reading', 'r2');
    real = reduceWireNotices(real, { type: 'reading_progress', active: true, position: 'Part 1', wordsRemaining: 10, state: 'reading', requestId: 'r2' }, now);
    expect(readWireNotices(real, now).position).not.toBeNull();
    expect(readWireNotices(real, now).read).toBeNull();
    checkMutualExcl();

    wireModel.onReadError('r3');
    real = reduceWireNotices(real, { type: 'error', code: 'read_fetch_cancelled', requestId: 'r3' }, now);
    expect(readWireNotices(real, now).read).toBe('Read cancelled.');
    expect(readWireNotices(real, now).position).toBeNull();
    checkMutualExcl();

    wireModel.onReadError('legacy');
    wireModel.onReadingProgress('finished', 'none');
    real = reduceWireNotices(real, { type: 'reading_progress', active: true, position: 'Done.', wordsRemaining: 0, state: 'finished' }, now);
    expect(nextWireNoticeExpiryMs(real, now)).toBe(now + WIRE_NOTICE_HOLD_MS);
    wireModel.onWireNoticeTick();
    now += WIRE_NOTICE_HOLD_MS / 2;
    expect(readWireNotices(real, now).position).not.toBeNull();
    expect(nextWireNoticeExpiryMs(real, now)).toBe(100 + WIRE_NOTICE_HOLD_MS);
    checkMutualExcl();

    wireModel.onWireNoticeTick();
    now += WIRE_NOTICE_HOLD_MS / 2;
    expect(readWireNotices(real, now).position).toBeNull();
    expect(nextWireNoticeExpiryMs(real, now)).toBeNull();
    checkMutualExcl();

    wireModel.onReadingProgress('inactive', 'none');
    real = reduceWireNotices(real, { type: 'reading_progress', active: false }, now);
    checkMutualExcl();

    wireModel.onSttError('s1');
    wireModel.onSttLoading('s2');
    real = reduceWireNotices(real, { type: 'stt_error', sttError: { reason: 'load_failed', recoverable: false, session_id: 's1' } }, now);
    real = reduceWireNotices(real, { type: 'stt_loading', sttLoading: { session_id: 's2' } }, now);
    expect(real.sttFault).toBeNull();
    expect(readWireNotices(real, now).sttBanner).toBeNull();
    expect(readWireNotices(real, now).waking).not.toBeNull();
    checkMutualExcl();

    wireModel.onSttError('s1');
    wireModel.onSession('s2');
    real = reduceWireNotices(real, { type: 'stt_error', sttError: { reason: 'load_failed', recoverable: false, session_id: 's1' } }, now);
    real = reduceWireNotices(real, { type: 'session', sessionId: 's2' }, now);
    expect(real.sttFault).toBeNull();
    checkMutualExcl();

    wireModel.onSttLoading('s2');
    wireModel.onUserTranscript();
    real = reduceWireNotices(real, { type: 'stt_loading', sttLoading: { session_id: 's2' } }, now);
    real = reduceWireNotices(real, { type: 'user_transcript' }, now);
    expect(real.sttLoading).toBeNull();
    checkMutualExcl();

    now += 10;
    wireModel.onProgress('tool_progress', true);
    wireModel.onDisconnected();
    real = reduceWireNotices(real, { type: 'tool_progress', tool: 'home' }, now);
    real = reduceWireNotices(real, { type: 'disconnected' }, now);
    expect(real.sttLoading).toBeNull();
    expect(real.door).toBeNull();
    expect(real.readEnded).toBeNull();
    expect(real.reading).toBeNull();
    expect(real.ownReads).toEqual([]);
    expect(real.progress).toBeNull();
    checkMutualExcl();
  });

  test('exhaustive parity: nextWireNoticeExpiryMs matches exact earliest lapse of readWireNotices across timed, masked, and persistent states', () => {
    const clockPoints = [-100_000, 1000, 3000, 5999, 6000, 6999, 7000, 7999, 8000, 8999, 9000, 50_000];
    for (const state of buildWireNoticeMatrix()) {
      const candidates = candidateNoticeExpiries(state);
      for (const nowMs of clockPoints) assertWireExpiryParityAt(state, candidates, nowMs);
      expect(nextWireNoticeExpiryMs(state, Number.NaN)).toBeNull();
      expect(nextWireNoticeExpiryMs(state, Number.POSITIVE_INFINITY)).toBeNull();
      expect(nextWireNoticeExpiryMs(state, Number.NEGATIVE_INFINITY)).toBeNull();
    }
  });

  test('writeConfirmDialog.tla.ts actions and invariants match nextWriteStep and ask dialogs', () => {
    const plan = (id: string): WritePlan => ({ id, title: `Plan ${id}`, words: 'Apply change.', confirmLabel: 'Go' });
    let step: WriteStep = WRITE_IDLE;

    assertWriteDialogInvariants();

    writeDialogModel.writeAsk();
    step = nextWriteStep(step, { kind: 'ask', plan: plan('p-1') });
    expect(step.kind).toBe('asking');
    assertWriteDialogInvariants();

    writeDialogModel.writeKeep(false);
    step = nextWriteStep(step, { kind: 'keep', planId: 'wrong' });
    expect(step.kind).toBe('asking');
    writeDialogModel.writeKeep(true);
    step = nextWriteStep(step, { kind: 'keep', planId: 'p-1' });
    expect(step).toEqual(WRITE_IDLE);
    assertWriteDialogInvariants();

    writeDialogModel.writeAsk();
    step = nextWriteStep(step, { kind: 'ask', plan: plan('p-2') });
    writeDialogModel.writeConfirm(false);
    step = nextWriteStep(step, { kind: 'confirm', planId: 'wrong' });
    expect(step.kind).toBe('asking');
    writeDialogModel.writeConfirm(true);
    step = nextWriteStep(step, { kind: 'confirm', planId: 'p-2' });
    expect(step.kind).toBe('sending');
    expect(writeOpen(step)).toBe(false);
    assertWriteDialogInvariants();

    writeDialogModel.writeSettle(false);
    step = nextWriteStep(step, { kind: 'settle', planId: 'wrong', receipt: { ok: true, words: 'ok' } });
    expect(step.kind).toBe('sending');
    writeDialogModel.writeSettle(true);
    step = nextWriteStep(step, { kind: 'settle', planId: 'p-2', receipt: { ok: true, words: 'Done.' } });
    expect(step.kind).toBe('idle');
    expect(writeOpen(step)).toBe(true);
    assertWriteDialogInvariants();

    const confirmDialog: AskDialog = { method: 'confirm', options: [] };
    writeDialogModel.openDialog('confirm');
    expect(askMethod(confirmDialog)).toBe('confirm');
    writeDialogModel.answerConfirm(true);
    expect(askAnswerText(confirmDialog, { kind: 'confirm', confirmed: true })).toBe('yes');
    assertWriteDialogInvariants();

    const selectDialog: AskDialog = { method: 'select', options: ['opt1', 'opt2', '\x1b[31m\u200b'] };
    writeDialogModel.openDialog('select');
    expect(askItems(selectDialog).map((i) => i.label)).toEqual(['opt1', 'opt2']);
    expect(askButtons(selectDialog).map((b) => b.text)).toEqual(['opt1', 'opt2', 'cancel']);
    writeDialogModel.answerSelect('out_of_window');
    expect(askAnswerText(selectDialog, { kind: 'select', option: 'missing' })).toBeNull();
    writeDialogModel.answerSelect('control_only');
    expect(askAnswerText(selectDialog, { kind: 'select', option: '\x1b[31m\u200b' })).toBeNull();
    writeDialogModel.answerSelect('opt1');
    expect(askAnswerText(selectDialog, { kind: 'select', option: 'opt1' })).toBe('opt1');
    assertWriteDialogInvariants();

    const inputDialog: AskDialog = { method: 'input', options: [] };
    writeDialogModel.openDialog('input');
    writeDialogModel.answerInput('blank');
    expect(askAnswerText(inputDialog, { kind: 'input', value: '   ' })).toBeNull();
    writeDialogModel.answerInput('control_only');
    expect(askAnswerText(inputDialog, { kind: 'input', value: '\x1b[31m\u202e' })).toBeNull();
    writeDialogModel.answerInput('valid');
    expect(askAnswerText(inputDialog, { kind: 'input', value: '  typed  ' })).toBe('typed');
    writeDialogModel.answerCancel();
    expect(askAnswerText(inputDialog, { kind: 'cancel' })).toBe('cancel');
    assertWriteDialogInvariants();

    writeDialogModel.writeAsk();
    writeDialogModel.writeConfirm(true);
    writeDialogModel.resetSession();
    assertWriteDialogInvariants();
  });

  test('regression: wireNotices normalizes >128-char sessionId and requestId consistently across fault clearing and ownReads', () => {
    const longSession = `${'s'.repeat(130)}-tail`;
    const fault = sttFaultFrom({ reason: 'transport_closed', recoverable: true, session_id: longSession }, 10);
    expect(sttFaultClearedBy(fault, { type: 'stt_recovered', sessionId: longSession })).toBe(true);
    expect(sttFaultClearedBy(fault, { type: 'session', sessionId: longSession })).toBe(false);

    let state = reduceWireNotices(
      initialWireNotices,
      { type: 'stt_loading', sttLoading: { session_id: longSession } },
      10,
    );
    state = reduceWireNotices(state, { type: 'session', sessionId: longSession }, 11);
    expect(state.sttLoading).not.toBeNull();
    state = reduceWireNotices(state, { type: 'stt_ready', sttReady: { session_id: longSession } }, 12);
    expect(state.sttLoading).toBeNull();

    const longReq = `${'r'.repeat(130)}-tail`;
    let readState = readRequested(initialWireNotices, longReq);
    expect(readState.ownReads?.[0]?.length).toBe(128);
    readState = reduceWireNotices(
      readState,
      { type: 'error', code: 'read_fetch_cancelled', requestId: longReq, message: 'cancelled' },
      20,
    );
    expect(readWireNotices(readState, 21).read).toBe('Read cancelled.');
    expect(readState.ownReads).toEqual([]);
  });

  test('panelHold.tla.ts actions and invariants match holdPanel / releasePanel / panelTimerDelay', () => {
    const unitMs = PANEL_HOLD_GRACE_MS / 2;
    let hold: PanelHold = NO_PANEL_HOLD;
    let nowMs = 0;
    let expiry: number | null = null;

    panelHoldModel.onResetPanel();
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, nowMs, hold)).toBeNull();

    panelHoldModel.onSetExpiry('finite', 2);
    expiry = 2 * unitMs;
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, nowMs, hold)).toBe(2 * unitMs);

    panelHoldModel.onHold();
    hold = holdPanel(hold);
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, nowMs, hold)).toBeNull();

    panelHoldModel.onTick('advance');
    panelHoldModel.onTick('advance');
    panelHoldModel.onTick('advance');
    nowMs = 3 * unitMs;
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, nowMs, hold)).toBeNull();

    panelHoldModel.onRelease('nan');
    hold = releasePanel(hold, Number.NaN);
    expect(hold.held).toBe(false);
    expect(hold.releasedAtMs).toBeNull();
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, nowMs, hold)).toBe(0);

    panelHoldModel.onHold();
    hold = holdPanel(hold);
    panelHoldModel.onRelease('current');
    hold = releasePanel(hold, nowMs);
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, nowMs, hold)).toBe(PANEL_HOLD_GRACE_MS);

    panelHoldModel.onTick('rollback');
    nowMs = 2 * unitMs;
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, nowMs, hold)).toBe(PANEL_HOLD_GRACE_MS);

    panelHoldModel.onTick('nan');
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, Number.NaN, hold)).toBeNull();
    panelHoldModel.onTick('pos_inf');
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, Number.POSITIVE_INFINITY, hold)).toBeNull();
    panelHoldModel.onTick('neg_inf');
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, Number.NEGATIVE_INFINITY, hold)).toBeNull();

    panelHoldModel.onTick('advance');
    panelHoldModel.onSetExpiry('pos_inf', 0);
    assertPanelHoldInvariants();
    expect(panelTimerDelay(Number.POSITIVE_INFINITY, nowMs, hold)).toBeNull();
    panelHoldModel.onSetExpiry('neg_inf', 0);
    assertPanelHoldInvariants();
    expect(panelTimerDelay(Number.NEGATIVE_INFINITY, nowMs, hold)).toBe(PANEL_HOLD_GRACE_MS);
    panelHoldModel.onSetExpiry('nan', 0);
    assertPanelHoldInvariants();
    expect(panelTimerDelay(Number.NaN, nowMs, hold)).toBe(PANEL_HOLD_GRACE_MS);

    const extremeHold = releasePanel(holdPanel(NO_PANEL_HOLD), Number.MAX_VALUE);
    expect(panelTimerDelay(-Number.MAX_VALUE, -Number.MAX_VALUE, extremeHold)).toBe(PANEL_HOLD_GRACE_MS);
    expect(panelTimerDelay(1_000, 500, releasePanel(holdPanel(NO_PANEL_HOLD), 100_000))).toBe(PANEL_HOLD_GRACE_MS);

    panelHoldModel.onSetExpiry('finite', 2);
    panelHoldModel.onTick('advance');
    panelHoldModel.onTick('advance');
    panelHoldModel.onTick('advance');
    nowMs = 5 * unitMs;
    assertPanelHoldInvariants();
    expect(panelTimerDelay(expiry, nowMs, hold)).toBe(0);

    panelHoldModel.onResetPanel();
    assertPanelHoldInvariants();
  });

  test('deriveVoiceChrome.tla.ts actions and invariants match deriveVoiceChrome, describeVoiceChrome, and STT notice priority lattice', () => {
    const phases: readonly VoiceSessionPhase[] = [
      'idle',
      'connecting',
      'listening',
      'armed',
      'thinking',
      'speaking',
      'interrupted',
      'error',
    ];
    let notices: WireNotices = initialWireNotices;
    const resolveLattice = (
      phase: VoiceSessionPhase,
      dictation: boolean,
      state: WireNotices,
      error?: { message: string } | null,
    ): VoiceChromeNoticePriority => {
      const chromeInput: VoiceChromePriorityInput = {
        session: phase,
        capabilities: { dictation },
        error: error ?? null,
      };
      return resolveVoiceChromeNotices(chromeInput, readWireNotices(state, 100));
    };
    const resolveBanner = (phase: VoiceSessionPhase, state: WireNotices): VoiceChromeBannerSlot =>
      resolveLattice(phase, true, state).bannerSlot;
    const resolveMicCta = (phase: VoiceSessionPhase, dictation: boolean, state: WireNotices): boolean =>
      resolveLattice(phase, dictation, state).micCtaEnabled;

    assertVoiceChromeInvariants();

    for (const phase of phases) {
      chromeModel.onSessionPhase(phase, 'finished');
      chromeModel.onSetAsleep(true);
      chromeModel.onSetMotion('system_off');
      chromeModel.onSetEnergy('input');
      chromeModel.onSetDictationCap(true);
      assertVoiceChromeInvariants();

      const caps = capabilitiesFromPcm({ inputPcm: true, outputPcm: true });
      const chrome = deriveVoiceChrome({
        session: phase,
        asleep: true,
        inputLevel: 0.7,
        outputLevel: 0.4,
        endedReason: 'finished',
        capabilities: caps,
      });
      const rows = describeVoiceChrome(chrome);
      expect(rows.find((r) => r.id === 'led')?.value).toBe(phaseLedMode(phase));
      if (phase === 'error') {
        expect(chrome.presentation).toBe('idle');
        expect(chrome.endedReason).toBe('error');
        expect(chrome.effectiveLevel).toBe(0);
      } else if (phase === 'idle') {
        expect(chrome.presentation).toBe('asleep');
        expect(chrome.endedReason).toBe('finished');
      } else {
        expect(chrome.endedReason).toBeNull();
      }
    }

    chromeModel.onSessionPhase('speaking', 'none');
    chromeModel.onSetAsleep(false);
    chromeModel.onSetEnergy('output');
    chromeModel.onSetMotion('always');
    assertVoiceChromeInvariants();
    const muted = deriveVoiceChrome({ session: 'speaking', outputLevel: 0.9, reducedMotion: 'always' });
    expect(muted.effectiveLevel).toBe(0);
    expect(muted.outputLevel).toBe(0);

    chromeModel.onSetMotion('never');
    assertVoiceChromeInvariants();
    const unmuted = deriveVoiceChrome({
      session: 'speaking',
      outputLevel: 0.9,
      reducedMotion: 'never',
      prefersReducedMotion: true,
    });
    expect(unmuted.effectiveLevel).toBe(0.9);

    chromeModel.onSessionPhase('listening', 'none');
    chromeModel.onChromeSttLoading(false);
    notices = reduceWireNotices(notices, { type: 'stt_loading', sttLoading: { session_id: 's1' } }, 10);
    expect(resolveBanner('listening', notices)).toBe('waking');
    expect(readWireNotices(notices, 20).waking).toBe(STT_WAKING_WORDS);
    assertVoiceChromeInvariants();

    chromeModel.onChromeSttError(true);
    notices = reduceWireNotices(
      notices,
      { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: true, session_id: 's1' } },
      20,
    );
    expect(readWireNotices(notices, 30).micReason).not.toBeNull();
    expect(resolveMicCta('listening', true, notices)).toBe(false);
    expect(resolveBanner('listening', notices)).toBe('error');
    assertVoiceChromeInvariants();

    chromeModel.onChromeSttLoading(true);
    notices = reduceWireNotices(notices, { type: 'stt_loading', sttLoading: { session_id: 's1' } }, 30);
    const conflict = resolveLattice('listening', true, notices);
    expect(conflict.bannerSlot).toBe('error');
    expect(conflict.sttBanner).not.toBeNull();
    expect(conflict.waking).toBeNull();
    expect(conflict.micCtaEnabled).toBe(false);
    expect(conflict.micReason).not.toBeNull();
    assertVoiceChromeInvariants();

    chromeModel.onChromeSttReady(true);
    notices = reduceWireNotices(notices, { type: 'stt_ready', sttReady: { session_id: 's1' } }, 40);
    chromeModel.onChromeSttRecovered(true);
    notices = reduceWireNotices(notices, { type: 'stt_recovered', sttRecovered: { session_id: 's1' } }, 50);
    expect(resolveBanner('listening', notices)).toBe('none');
    expect(resolveMicCta('listening', true, notices)).toBe(true);
    assertVoiceChromeInvariants();

    chromeModel.onChromeSttError(false);
    notices = reduceWireNotices(
      notices,
      { type: 'stt_error', sttError: { reason: 'load_failed', recoverable: false, session_id: 's1' } },
      60,
    );
    expect(resolveMicCta('listening', true, notices)).toBe(false);
    chromeModel.onChromeTranscript();
    notices = reduceWireNotices(notices, { type: 'user_transcript' }, 70);
    expect(resolveBanner('listening', notices)).toBe('none');
    assertVoiceChromeInvariants();

    chromeModel.onChromeSttError(true);
    chromeModel.onNewSession(false);
    notices = reduceWireNotices(
      notices,
      { type: 'stt_error', sttError: { reason: 'transport_closed', recoverable: true, session_id: 's1' } },
      80,
    );
    notices = reduceWireNotices(notices, { type: 'session', sessionId: 's2' }, 90);
    expect(resolveBanner('listening', notices)).toBe('none');
    assertVoiceChromeInvariants();

    chromeModel.onChromeSttLoading(false);
    chromeModel.onDisconnect();
    notices = reduceWireNotices(notices, { type: 'stt_loading', sttLoading: { session_id: 's2' } }, 95);
    notices = reduceWireNotices(notices, { type: 'disconnected' }, 100);
    expect(resolveBanner('idle', notices)).toBe('none');
    assertVoiceChromeInvariants();

    const micOnlyGate = resolveVoiceChromeNotices(
      deriveVoiceChrome({ session: 'listening', capabilities: { dictation: true } }),
      { sttBanner: null, micReason: 'Mic refused: no recogniser', waking: STT_WAKING_WORDS },
    );
    expect(micOnlyGate).toEqual({
      bannerSlot: 'waking',
      bannerText: STT_WAKING_WORDS,
      sttBanner: null,
      waking: STT_WAKING_WORDS,
      micCtaEnabled: false,
      micReason: 'Mic refused: no recogniser',
    });

    const errMasksWaking = resolveVoiceChromeNotices(
      deriveVoiceChrome({ session: 'error', error: { message: 'Gateway down' }, capabilities: { dictation: true } }),
      { sttBanner: null, micReason: null, waking: STT_WAKING_WORDS },
    );
    expect(errMasksWaking).toEqual({
      bannerSlot: 'error',
      bannerText: 'Gateway down',
      sttBanner: null,
      waking: null,
      micCtaEnabled: false,
      micReason: null,
    });

    const malformed = resolveVoiceChromeNotices(
      { session: '__proto__' as VoiceSessionPhase, capabilities: { dictation: true } },
      { sttBanner: null, micReason: null, waking: STT_WAKING_WORDS },
    );
    expect(malformed.bannerSlot).toBe('error');
    expect(malformed.waking).toBeNull();
    expect(malformed.micCtaEnabled).toBe(false);
  });
});
