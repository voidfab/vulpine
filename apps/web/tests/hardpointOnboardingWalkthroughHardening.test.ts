import { describe, expect, test } from 'bun:test';
import type { HardpointSlotKind } from '@voidfab/vulpine-voice-client';
import {
  buildOnboardingReadinessSummary,
  createHardpointOnboardingWalkthrough,
  walkthroughAdvanceSlot,
  walkthroughApplyWireReceipt,
  walkthroughConfirmAndDispatch,
  walkthroughKeepDefault,
  walkthroughRequestManualRollback,
  walkthroughSelectSlot,
  walkthroughStageTransition,
  type OnboardingMode,
} from '../src/operations/sections/hardpointOnboardingWalkthrough';
import { testDouble } from './dom/harness';

type WireOpt = {
  readonly model_id: string;
  readonly provider: string;
  readonly runtime: string;
  readonly pin_status: 'pinned' | 'unpinned' | 'digest_mismatch';
  readonly pinned_digest: string | null;
  readonly compatible: boolean;
  readonly incompatibility_reason: string | null;
  readonly latency_p90_ms: number | null;
  readonly memory_peak_mb: number | null;
  readonly is_attached: boolean;
};

function makeSnapshot(slot: HardpointSlotKind, attached: string | null, opts: readonly WireOpt[]): string {
  return JSON.stringify({
    slot,
    attached_model_id: attached,
    prior_working_model_id: attached,
    options: opts,
  });
}

function makeOpt(id: string, patch: Partial<WireOpt> = {}): WireOpt {
  return {
    model_id: id,
    provider: 'local-pack',
    runtime: 'in_process',
    pin_status: 'pinned',
    pinned_digest: `sha256:${id}`,
    compatible: true,
    incompatibility_reason: null,
    latency_p90_ms: 40,
    memory_peak_mb: 128,
    is_attached: false,
    ...patch,
  };
}

function baselineSnapshots(): readonly string[] {
  return [
    makeSnapshot('stt', 'whisper-v1', [makeOpt('whisper-v1', { is_attached: true }), makeOpt('whisper-v2')]),
    makeSnapshot('tts', 'kokoro-v1', [makeOpt('kokoro-v1', { is_attached: true }), makeOpt('kokoro-v2')]),
    makeSnapshot('brain', 'qwen-bad', [
      makeOpt('qwen-bad', { is_attached: true, pin_status: 'digest_mismatch' }),
      makeOpt('qwen-good'),
    ]),
    makeSnapshot('decision', 'router-v1', [makeOpt('router-v1', { is_attached: true })]),
    makeSnapshot('wake', 'wake-v1', [makeOpt('wake-v1', { is_attached: true })]),
    makeSnapshot('vision', null, [makeOpt('vision-v1')]),
  ];
}

describe('hardpointOnboardingWalkthrough hardening', () => {
  test('fails closed on invalid/prototype slot names and non-array snapshots without throwing', () => {
    const nonArray = createHardpointOnboardingWalkthrough(testDouble<readonly unknown[]>(null));
    expect(nonArray.ok).toBe(false);
    expect(nonArray.wireError?.code).toBe('invalid_type');

    const badInitSlot = createHardpointOnboardingWalkthrough(baselineSnapshots(), {
      initialSlot: testDouble<HardpointSlotKind>('__proto__'),
    });
    expect(badInitSlot.ok).toBe(false);
    expect(badInitSlot.errorCode).toBe('invalid_slot');
    expect(badInitSlot.state.currentSlotIndex).toBe(0);

    const created = createHardpointOnboardingWalkthrough(baselineSnapshots());
    expect(created.ok).toBe(true);
    for (const rawSlot of ['__proto__', 'constructor', 'toString', 'bogus', '']) {
      const badSlot = testDouble<HardpointSlotKind>(rawSlot);
      expect(walkthroughSelectSlot(created.state, badSlot).errorCode).toBe('invalid_slot');
      expect(walkthroughKeepDefault(created.state, badSlot).errorCode).toBe('invalid_slot');
      expect(walkthroughStageTransition(created.state, 'whisper-v2', badSlot).errorCode).toBe('invalid_slot');
      expect(walkthroughRequestManualRollback(created.state, badSlot).errorCode).toBe('invalid_slot');
    }
  });

  test('refuses walkthroughKeepDefault on a blocked attached model even after a valid transition was staged', () => {
    const created = createHardpointOnboardingWalkthrough(baselineSnapshots());
    expect(created.ok).toBe(true);
    const staged = walkthroughStageTransition(created.state, 'qwen-good', 'brain');
    expect(staged.ok).toBe(true);

    const revertBlocked = walkthroughKeepDefault(staged.state, 'brain');
    expect(revertBlocked.ok).toBe(false);
    expect(revertBlocked.errorCode).toBe('slot_blocked');
  });

  test('sanitizes app display text, freezes requiredSlots, and guards malformed modelId/confirmPhrase/currentSlotIndex', () => {
    const reqSlots: HardpointSlotKind[] = ['stt', 'stt', testDouble<HardpointSlotKind>('bogus')];
    const created = createHardpointOnboardingWalkthrough(baselineSnapshots(), {
      app: '  \u202eVigil\x00\nOps  ',
      mode: testDouble<OnboardingMode>('invalid'),
      requiredSlots: reqSlots,
    });
    expect(created.ok).toBe(true);
    reqSlots.push('brain');
    expect(created.state.requiredSlots).toEqual(['stt']);
    expect(created.state.app).toBe('VigilOps');
    expect(created.state.mode).toBe('interactive');

    const summary = buildOnboardingReadinessSummary(created.state);
    expect(summary.app).toBe('VigilOps');
    expect(summary.summary).toContain('VigilOps:');

    const badModel = walkthroughStageTransition(created.state, testDouble<string>(null), 'stt');
    expect(badModel.ok).toBe(false);
    expect(badModel.errorCode).toBe('invalid_model_id');

    const staged = walkthroughStageTransition(created.state, 'whisper-v2', 'stt');
    expect(staged.ok).toBe(true);
    const badPhrase = walkthroughConfirmAndDispatch(staged.state, testDouble<string>(null));
    expect(badPhrase.ok).toBe(false);
    expect(badPhrase.errorCode).toBe('confirm_phrase_mismatch');

    const badInFlight = walkthroughConfirmAndDispatch(staged.state, 'switch stt to whisper-v2', {
      inFlightSlot: testDouble<HardpointSlotKind>('__proto__'),
    });
    expect(badInFlight.ok).toBe(false);
    expect(badInFlight.errorCode).toBe('invalid_slot');

    const nanIdxState = { ...created.state, currentSlotIndex: Number.NaN };
    const advanced = walkthroughAdvanceSlot(nanIdxState);
    expect(advanced.ok).toBe(true);
    expect(advanced.value).toBe('tts');
  });

  test('omits non-finite or negative probeMs and sanitizes error reason in audit entries', () => {
    const created = createHardpointOnboardingWalkthrough(baselineSnapshots());
    const staged = walkthroughStageTransition(created.state, 'whisper-v2', 'stt');
    const dispatched = walkthroughConfirmAndDispatch(staged.state, 'switch stt to whisper-v2');
    expect(dispatched.ok).toBe(true);

    const poisonedReceipt = walkthroughApplyWireReceipt(
      dispatched.state,
      JSON.stringify({
        outcome: 'auto_rolled_back',
        slot: 'stt',
        reason: 'probe\x00\u202e failed\nnow',
        restored_model_id: 'whisper-v1',
      }),
    );
    expect(poisonedReceipt.ok).toBe(false);
    expect(poisonedReceipt.value?.reason).not.toContain('\x00');
    expect(poisonedReceipt.value?.reason).not.toContain('\u202e');
    expect(poisonedReceipt.value?.reason).not.toContain('\n');
  });
});
