import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  HARDPOINT_SLOTS,
  MAX_MODEL_ID_LEN,
  SLOT_META,
  applyHardpointOutcome,
  attachedModelFor,
  buildOnboardingHardpointSteps,
  canRollbackSlot,
  cancelHardpointTransition,
  confirmHardpointTransition,
  createHardpointTransitionState,
  modelBadge,
  openHardpointSlot,
  previewHardpointTransition,
  requestHardpointConfirm,
  requestHardpointRollback,
  rollbackTargetFor,
  selectHardpointCandidate,
  type HardpointModelOption,
  type HardpointSlotInventory,
  type HardpointSlotKind,
} from '../src/operations/sections/hardpointTransitionModel';
import { HardpointTransitionSection } from '../src/operations/sections/HardpointTransitionSection';

function sampleOption(overrides: Partial<HardpointModelOption> & { readonly modelId: string }): HardpointModelOption {
  return {
    provider: 'built-in',
    runtime: 'in_process',
    pinStatus: 'pinned',
    pinnedDigest: 'pin-v1-a1b2',
    compatible: true,
    footprintSummary: '420 MB · 85 ms p90',
    latencyP90Ms: 85,
    memoryPeakMb: 420,
    isAttached: false,
    ...overrides,
  };
}

function fullInventory(): readonly HardpointSlotInventory[] {
  return [
    {
      slot: 'stt',
      options: [
        sampleOption({ modelId: 'stt-fast-v1', isAttached: true }),
        sampleOption({ modelId: 'stt-accurate-v2', pinnedDigest: 'pin-v2-c3d4' }),
        sampleOption({ modelId: 'stt-unpinned-v3', pinStatus: 'unpinned', pinnedDigest: undefined }),
        sampleOption({ modelId: 'stt-tampered-v4', pinStatus: 'digest_mismatch', pinnedDigest: 'pin-bad' }),
        sampleOption({ modelId: 'stt-broken-v5', compatible: false, incompatibilityReason: 'wrong sample rate' }),
      ],
    },
    {
      slot: 'tts',
      options: [
        sampleOption({ modelId: 'tts-voice-v1', isAttached: true }),
        sampleOption({ modelId: 'tts-voice-v2', provider: 'pack', runtime: 'sidecar' }),
      ],
    },
    {
      slot: 'brain',
      options: [
        sampleOption({ modelId: 'brain-local-v1', isAttached: true }),
        sampleOption({ modelId: 'brain-pro-v2', provider: 'user', runtime: 'http' }),
      ],
    },
    {
      slot: 'decision',
      options: [
        sampleOption({ modelId: 'decision-head-v1', isAttached: true }),
        sampleOption({ modelId: 'decision-head-v2' }),
      ],
    },
    {
      slot: 'wake',
      options: [
        sampleOption({ modelId: 'wake-spot-v1', isAttached: true }),
        sampleOption({ modelId: 'wake-spot-v2' }),
      ],
    },
    {
      slot: 'vision',
      options: [
        sampleOption({ modelId: 'vision-frame-v1', isAttached: true }),
        sampleOption({ modelId: 'vision-frame-v2' }),
      ],
    },
  ];
}

describe('hardpointTransitionModel: 6-slot parity and safety gates', () => {
  test('covers all 6 hardpoint slots with restart metadata and onboarding readiness', () => {
    expect(HARDPOINT_SLOTS).toEqual(['stt', 'tts', 'brain', 'decision', 'wake', 'vision']);
    const state = createHardpointTransitionState(fullInventory());
    const steps = buildOnboardingHardpointSteps(state);
    expect(steps).toHaveLength(6);
    for (const slot of HARDPOINT_SLOTS) {
      const opened = openHardpointSlot(state, slot);
      expect(opened.ok).toBe(true);
      expect(attachedModelFor(opened.state, slot)).not.toBeNull();
    }
    expect(SLOT_META.decision.requiresRestart).toBe(true);
    expect(SLOT_META.wake.requiresRestart).toBe(true);
    expect(SLOT_META.stt.requiresRestart).toBe(false);
    expect(SLOT_META.vision.requiresRestart).toBe(false);
    expect(steps.every((step) => step.ready)).toBe(true);
  });

  test('refuses digest mismatch, incompatible, same-model no-op, unknown, and invalid model ids', () => {
    const opened = openHardpointSlot(createHardpointTransitionState(fullInventory()), 'stt');
    expect(opened.ok).toBe(true);
    const s = opened.state;

    const mismatch = selectHardpointCandidate(s, 'stt-tampered-v4');
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.code).toBe('digest_mismatch');

    const incompat = selectHardpointCandidate(s, 'stt-broken-v5');
    expect(incompat.ok).toBe(false);
    if (!incompat.ok) expect(incompat.error.code).toBe('incompatible_model');

    const noop = selectHardpointCandidate(s, 'stt-fast-v1');
    expect(noop.ok).toBe(false);
    if (!noop.ok) expect(noop.error.code).toBe('same_model_no_op');

    const unknown = selectHardpointCandidate(s, 'stt-missing-v9');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('unknown_model');

    const invalidCases = ['', ' padded ', 'bad\nid', 'x'.repeat(MAX_MODEL_ID_LEN + 1)];
    for (const badId of invalidCases) {
      const res = selectHardpointCandidate(s, badId);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('invalid_model_id');
    }
  });

  test('builds dry-run preview diff with standard vs elevated risk and restart warnings', () => {
    let state = openHardpointSlot(createHardpointTransitionState(fullInventory()), 'stt').state;
    state = selectHardpointCandidate(state, 'stt-accurate-v2').state;
    const pinnedPreview = previewHardpointTransition(state);
    expect(pinnedPreview.ok).toBe(true);
    if (pinnedPreview.ok) {
      expect(pinnedPreview.value.risk).toBe('standard');
      expect(pinnedPreview.value.pinCheckPassed).toBe(true);
      expect(pinnedPreview.value.confirmPhrase).toBe('switch stt to stt-accurate-v2');
      expect(pinnedPreview.value.diffLines).toContain('model: stt-fast-v1 -> stt-accurate-v2');
      expect(pinnedPreview.value.diffLines).toContain('digest: pin-v2-c3d4');
      expect(pinnedPreview.value.warnings).toHaveLength(0);
    }

    state = selectHardpointCandidate(state, 'stt-unpinned-v3').state;
    const unpinnedPreview = previewHardpointTransition(state);
    expect(unpinnedPreview.ok).toBe(true);
    if (unpinnedPreview.ok) {
      expect(unpinnedPreview.value.risk).toBe('elevated');
      expect(unpinnedPreview.value.warnings).toHaveLength(1);
    }

    let decisionState = openHardpointSlot(createHardpointTransitionState(fullInventory()), 'decision').state;
    decisionState = selectHardpointCandidate(decisionState, 'decision-head-v2').state;
    const decisionPreview = previewHardpointTransition(decisionState);
    expect(decisionPreview.ok).toBe(true);
    if (decisionPreview.ok) {
      expect(decisionPreview.value.risk).toBe('elevated');
      expect(decisionPreview.value.requiresRestart).toBe(true);
      expect(decisionPreview.value.takesEffect).toBe('after the gateway restarts');
    }
  });

  test('enforces confirm phrase, concurrent-slot lock, commit, and one-click manual rollback', () => {
    let state = openHardpointSlot(createHardpointTransitionState(fullInventory()), 'tts').state;
    state = selectHardpointCandidate(state, 'tts-voice-v2').state;
    state = previewHardpointTransition(state).state;
    state = requestHardpointConfirm(state).state;

    const wrongPhrase = confirmHardpointTransition(state, 'switch tts to wrong');
    expect(wrongPhrase.ok).toBe(false);
    if (!wrongPhrase.ok) expect(wrongPhrase.error.code).toBe('confirm_phrase_mismatch');

    const started = confirmHardpointTransition(state, '  switch tts to tts-voice-v2  ');
    expect(started.ok).toBe(true);
    expect(started.state.phase).toBe('transitioning');
    expect(started.state.lockedSlot).toBe('tts');

    for (const attempt of [
      openHardpointSlot(started.state, 'brain'),
      selectHardpointCandidate(started.state, 'tts-voice-v2'),
      previewHardpointTransition(started.state),
      requestHardpointRollback(started.state),
      cancelHardpointTransition(started.state),
    ]) {
      expect(attempt.ok).toBe(false);
      if (!attempt.ok) expect(attempt.error.code).toBe('transition_in_progress');
    }

    const committed = applyHardpointOutcome(started.state, {
      kind: 'committed',
      appliedModelId: 'tts-voice-v2',
      probeMs: 42,
      note: 'Warmup probe passed.',
    });
    expect(committed.ok).toBe(true);
    expect(committed.state.phase).toBe('committed');
    expect(committed.state.lockedSlot).toBeNull();
    expect(attachedModelFor(committed.state, 'tts')).toBe('tts-voice-v2');
    expect(rollbackTargetFor(committed.state, 'tts')).toBe('tts-voice-v1');
    expect(canRollbackSlot(committed.state, 'tts')).toBe(true);
    expect(committed.state.transitionCount).toBe(1);
    expect(committed.state.lastProbeMs).toBe(42);

    const rbReq = requestHardpointRollback(committed.state);
    expect(rbReq.ok).toBe(true);
    if (rbReq.ok) {
      expect(rbReq.value.isRollback).toBe(true);
      expect(rbReq.value.confirmPhrase).toBe('rollback tts to tts-voice-v1');
    }
    const rbStart = confirmHardpointTransition(rbReq.state, 'rollback tts to tts-voice-v1');
    expect(rbStart.ok).toBe(true);
    const rbDone = applyHardpointOutcome(rbStart.state, { kind: 'committed', appliedModelId: 'tts-voice-v1' });
    expect(rbDone.ok).toBe(true);
    expect(attachedModelFor(rbDone.state, 'tts')).toBe('tts-voice-v1');

    const freshVision = openHardpointSlot(createHardpointTransitionState(fullInventory()), 'vision').state;
    const noRb = requestHardpointRollback(freshVision);
    expect(noRb.ok).toBe(false);
    if (!noRb.ok) expect(noRb.error.code).toBe('no_rollback_target');
  });

  test('handles auto-rollback and failed outcomes cleanly', () => {
    let state = openHardpointSlot(createHardpointTransitionState(fullInventory()), 'brain').state;
    state = selectHardpointCandidate(state, 'brain-pro-v2').state;
    state = previewHardpointTransition(state).state;
    state = confirmHardpointTransition(state, 'switch brain to brain-pro-v2').state;

    const autoRb = applyHardpointOutcome(state, {
      kind: 'auto_rolled_back',
      reason: 'health probe timed out',
      restoredModelId: 'brain-local-v1',
    });
    expect(autoRb.ok).toBe(true);
    expect(autoRb.state.phase).toBe('rolled_back');
    expect(autoRb.state.lockedSlot).toBeNull();
    expect(autoRb.state.autoRolledBackReason).toBe('health probe timed out');
    expect(attachedModelFor(autoRb.state, 'brain')).toBe('brain-local-v1');

    const failed = applyHardpointOutcome(state, { kind: 'failed', reason: 'gateway disconnected' });
    expect(failed.ok).toBe(true);
    expect(failed.state.phase).toBe('failed');
    expect(failed.state.lockedSlot).toBeNull();
  });

  test('formats badges for attached, digest mismatch, incompatible, unpinned, and pinned options', () => {
    const sttOptions = fullInventory()[0]!.options;
    expect(modelBadge(sttOptions[0]!, null)).toEqual({ text: 'attached', tone: 'ok' });
    expect(modelBadge(sttOptions[1]!, 'stt-accurate-v2')).toEqual({ text: 'pinned', tone: 'active' });
    expect(modelBadge(sttOptions[2]!, null)).toEqual({ text: 'unpinned', tone: 'warn' });
    expect(modelBadge(sttOptions[3]!, null)).toEqual({ text: 'blocked: digest', tone: 'bad' });
    expect(modelBadge(sttOptions[4]!, null)).toEqual({ text: 'blocked: compat', tone: 'bad' });
  });
});

describe('HardpointTransitionSection: rendered operations and onboarding views', () => {
  test('renders 6 slots, candidate badges, dry-run preview, confirm phrase input, and rollback button', () => {
    let state = openHardpointSlot(createHardpointTransitionState(fullInventory()), 'stt').state;
    state = selectHardpointCandidate(state, 'stt-accurate-v2').state;
    state = previewHardpointTransition(state).state;
    state = requestHardpointConfirm(state).state;

    const confirmHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state }));
    for (const slot of HARDPOINT_SLOTS) {
      expect(confirmHtml).toContain(`data-slot="${slot}"`);
    }
    expect(confirmHtml).toContain('Hardpoint Model Transition');
    expect(confirmHtml).toContain('Dry-run transition preview');
    expect(confirmHtml).toContain('switch stt to stt-accurate-v2');
    expect(confirmHtml).toContain('blocked: digest');
    expect(confirmHtml).toContain('blocked: compat');
    expect(confirmHtml).toContain('apply transition');

    const inFlight = confirmHardpointTransition(state, 'switch stt to stt-accurate-v2').state;
    const lockedHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: inFlight }));
    expect(lockedHtml).toContain('data-phase="transitioning"');
    expect(lockedHtml).toContain('locked: transitioning');

    const committed = applyHardpointOutcome(inFlight, {
      kind: 'committed',
      appliedModelId: 'stt-accurate-v2',
      probeMs: 31,
    }).state;
    const committedHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: committed }));
    expect(committedHtml).toContain('rollback to stt-fast-v1');
    expect(committedHtml).toContain('probe 31 ms');

    const autoRb = applyHardpointOutcome(inFlight, {
      kind: 'auto_rolled_back',
      reason: 'probe checksum failed',
      restoredModelId: 'stt-fast-v1',
    }).state;
    const autoRbHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: autoRb }));
    expect(autoRbHtml).toContain('Auto-rollback triggered: probe checksum failed');
  });

  test('renders onboarding mode step strip across all 6 hardpoints', () => {
    const partialSlots: readonly HardpointSlotInventory[] = HARDPOINT_SLOTS.map((slot: HardpointSlotKind) => ({
      slot,
      options: slot === 'vision' ? [] : [sampleOption({ modelId: `${slot}-default-v1`, isAttached: true })],
    }));
    const state = createHardpointTransitionState(partialSlots, 'vision');
    const html = renderToStaticMarkup(
      createElement(HardpointTransitionSection, { state, mode: 'onboarding' }),
    );
    expect(html).toContain('Hardpoint Setup');
    expect(html).toContain('Hardpoint setup: 5 of 6 slots attached.');
    expect(html).toContain('needs model attachment');
  });
});
