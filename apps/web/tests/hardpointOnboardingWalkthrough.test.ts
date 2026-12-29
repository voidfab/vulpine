import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HARDPOINT_SLOTS, type HardpointSlotKind } from '@voidfab/vulpine-voice-client';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';
import { OperationsPanel, type OperationsPanelProps } from '../src/operations/OperationsPanel';
import { HardpointTransitionSection } from '../src/operations/sections/HardpointTransitionSection';
import {
  ONBOARDING_READINESS_SCHEMA,
  buildOnboardingReadinessSummary,
  createHardpointOnboardingWalkthrough,
  projectWalkthroughToOperationsProps,
  slotReadinessMap,
  walkthroughAdvanceSlot,
  walkthroughApplyWireReceipt,
  walkthroughConfirmAndDispatch,
  walkthroughKeepDefault,
  walkthroughRequestManualRollback,
  walkthroughSelectSlot,
  walkthroughSlotSummaries,
  walkthroughStageTransition,
  type HardpointOnboardingWalkthroughState,
  type HardpointSlotChoice,
  type HardpointTransitionAuditEntry,
  type HardpointWalkthroughSlotSummary,
  type HardpointWireDispatchPayload,
  type OnboardingMode,
  type OnboardingReadinessSummary,
  type WalkthroughInitOptions,
  type WalkthroughStepResult,
} from '../src/operations/sections/hardpointOnboardingWalkthrough';
import type { HardpointSlotReadiness } from '../src/operations/sections/hardpointTransitionModel';
import { NO_VOICE_PROFILES } from '../src/session/sessionChoices';
import type { VigilSession } from '../src/session/useVigilSession';
import { vigilVoiceChrome } from '../src/voiceChrome';
import { inertUiSession } from './dom/uiFixtureEvidence';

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

function makeOpt(id: string, patch: Partial<WireOpt> = {}): WireOpt {
  return {
    model_id: id,
    provider: 'local-pack',
    runtime: 'in_process',
    pin_status: 'pinned',
    pinned_digest: `sha256:${id}`,
    compatible: true,
    incompatibility_reason: null,
    latency_p90_ms: 48,
    memory_peak_mb: 256,
    is_attached: false,
    ...patch,
  };
}

function buildWalkthroughWireSnapshots(opts?: {
  readonly blockedBrain?: boolean;
  readonly unpinnedStt?: boolean;
}): readonly string[] {
  const specs: readonly { slot: HardpointSlotKind; attached: string | null; options: readonly WireOpt[] }[] = [
    {
      slot: 'stt',
      attached: 'whisper-base-v1',
      options: [
        makeOpt('whisper-base-v1', {
          is_attached: true,
          pin_status: opts?.unpinnedStt ? 'unpinned' : 'pinned',
          pinned_digest: opts?.unpinnedStt ? null : 'sha256:whisper-base-v1',
        }),
        makeOpt('whisper-large-v2', { latency_p90_ms: 74 }),
        makeOpt('whisper-corrupt-v3', { pin_status: 'digest_mismatch', pinned_digest: 'sha256:bad' }),
        makeOpt('whisper-incompat-v4', { compatible: false, incompatibility_reason: 'requires metal-4' }),
      ],
    },
    {
      slot: 'tts',
      attached: 'kokoro-v1',
      options: [
        makeOpt('kokoro-v1', { is_attached: true }),
        makeOpt('kokoro-hd-v2', { provider: 'voice-pack', runtime: 'sidecar', latency_p90_ms: 61 }),
      ],
    },
    {
      slot: 'brain',
      attached: 'qwen-local-v1',
      options: [
        makeOpt('qwen-local-v1', {
          is_attached: true,
          pin_status: opts?.blockedBrain ? 'digest_mismatch' : 'pinned',
        }),
        makeOpt('claude-remote-v2', { provider: 'frontier', runtime: 'http', memory_peak_mb: null }),
      ],
    },
    {
      slot: 'decision',
      attached: 'router-08b-v1',
      options: [
        makeOpt('router-08b-v1', { is_attached: true }),
        makeOpt('router-08b-v2', { latency_p90_ms: 18 }),
      ],
    },
    {
      slot: 'wake',
      attached: 'wake-spot-v1',
      options: [
        makeOpt('wake-spot-v1', { is_attached: true }),
        makeOpt('wake-spot-v2', { latency_p90_ms: 11 }),
      ],
    },
    {
      slot: 'vision',
      attached: null,
      options: [
        makeOpt('vision-vlm-v1', { provider: 'pack', runtime: 'sidecar' }),
        makeOpt('vision-vlm-v2', { provider: 'pack', runtime: 'http', pin_status: 'unpinned', pinned_digest: null }),
      ],
    },
  ];
  return specs.map((entry) =>
    JSON.stringify({
      slot: entry.slot,
      attached_model_id: entry.attached,
      prior_working_model_id: entry.attached,
      options: entry.options,
    }),
  );
}

function makeOperationsProps(overrides: Partial<OperationsPanelProps> = {}): OperationsPanelProps {
  const noop = () => {};
  const session: VigilSession = inertUiSession({
    phase: 'idle',
    connected: true,
    error: null,
    sessionId: 'walkthrough-sess',
    linkRow: 'linked',
    supportCharacter: 'operator',
    characters: [{ id: 'operator', displayName: 'The Operator', speakerName: 'Operator', frequency: '140.85' }],
    transcript: [],
    diagnostics: [],
    inputLevel: 0,
    sttStatus: 'Microphone off',
    micFault: '',
    pttActive: false,
    autoMicEnabled: false,
    micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false },
    micDevices: [],
    llmModel: 'qwen-local-v1',
    availableModels: ['qwen-local-v1'],
    pendingModel: '',
    voiceProfiles: NO_VOICE_PROFILES,
    observeSwitch: null,
    observing: null,
    room: 'studio',
    liveSessions: null,
    render: null,
    brainContext: null,
    directVerbs: null,
    startPushToTalk: async () => {},
    stopTalking: noop,
    retryMicrophone: async () => {},
    toggleAutoMic: noop,
    interrupt: noop,
    testCall: noop,
    chooseMic: noop,
    refreshMicDevices: async () => {},
    newCall: noop,
    reconnect: noop,
    switchModel: noop,
    switchVoice: () => true,
    clearDiagnostics: noop,
    offersControl: () => false,
    listSessions: () => true,
    showRender: noop,
    dismissRender: noop,
  });
  return {
    session,
    runtime: {
      gatewayUrl: 'ws://127.0.0.1:8787/voice',
      agent: 'operator',
      workspace: '',
      loadout: 'vigil',
      persona: '',
      model: '',
      debugTraces: false,
      bargeInMinimumLevel: 0.18,
    },
    chrome: vigilVoiceChrome({ session: 'idle' }),
    plugins: pluginReadingsFromCounts(),
    mirror: null,
    frameChoice: 'auto',
    activeFrame: 'minimal',
    onChooseFrame: noop,
    pinnedMood: '',
    shownMood: 'steady',
    onPinMood: noop,
    initialTab: 'session',
    onCopyTranscript: noop,
    onCopyDiagnostics: noop,
    onClose: noop,
    ...overrides,
  };
}

function renderWalkthroughSsr(
  state: HardpointOnboardingWalkthroughState,
  mode: 'onboarding' | 'operations' = 'onboarding',
): string {
  const projected = projectWalkthroughToOperationsProps(state, { mode });
  return renderToStaticMarkup(createElement(HardpointTransitionSection, projected.sectionProps));
}

function expectStepValue<T>(res: WalkthroughStepResult<T>): T {
  expect(res.ok).toBe(true);
  if (res.value === undefined) throw new Error('expected walkthrough step value');
  return res.value;
}

describe('hardpointOnboardingWalkthrough: 6-slot sequential onboarding & live Vigil operations', () => {
  test('walks sequentially stt -> tts -> brain -> decision -> wake -> vision via wire JSON to Vigil SSR & readiness summary', () => {
    const mode: OnboardingMode = 'interactive';
    const initOpts: WalkthroughInitOptions = { app: 'Vigil', mode, initialSlot: 'stt' };
    const created: WalkthroughStepResult<HardpointSlotKind> = createHardpointOnboardingWalkthrough(
      buildWalkthroughWireSnapshots(),
      initOpts,
    );
    expect(expectStepValue(created)).toBe('stt');

    let state = created.state;
    const initialReadiness: Readonly<Record<HardpointSlotKind, HardpointSlotReadiness>> = slotReadinessMap(state);
    expect(initialReadiness).toEqual({
      stt: 'attached',
      tts: 'attached',
      brain: 'attached',
      decision: 'attached',
      wake: 'attached',
      vision: 'needs_attention',
    });

    const keptStt = walkthroughKeepDefault(state, 'stt', true);
    expect(keptStt.ok).toBe(true);
    state = keptStt.state;
    const sttChoice: HardpointSlotChoice = state.choices.stt;
    expect(sttChoice).toEqual({ choice: 'keep_default' });
    expect(HARDPOINT_SLOTS[state.currentSlotIndex]).toBe('tts');

    const stagedTts = walkthroughStageTransition(state, 'kokoro-hd-v2');
    const ttsPreview = expectStepValue(stagedTts);
    expect(ttsPreview.confirmPhrase).toBe('switch tts to kokoro-hd-v2');
    expect(ttsPreview.risk).toBe('standard');
    expect(slotReadinessMap(stagedTts.state).tts).toBe('staged');
    const stagedHtml = renderWalkthroughSsr(stagedTts.state, 'onboarding');
    expect(stagedHtml).toContain('data-step="tts" data-ready="true" data-readiness="staged"');
    expect(stagedHtml).toContain('switch tts to kokoro-hd-v2');

    const dispatchedTts = walkthroughConfirmAndDispatch(stagedTts.state, 'switch tts to kokoro-hd-v2');
    const dispatchPayload: HardpointWireDispatchPayload = expectStepValue(dispatchedTts);
    expect(dispatchPayload.slot).toBe('tts');
    expect(dispatchPayload.toModelId).toBe('kokoro-hd-v2');
    expect(dispatchPayload.isRollback).toBe(false);

    const committedTts = walkthroughApplyWireReceipt(
      dispatchedTts.state,
      JSON.stringify({
        outcome: 'committed',
        slot: 'tts',
        applied_model_id: 'kokoro-hd-v2',
        probe_ms: 28,
        note: 'TTS warmup ok.',
      }),
      { advanceOnCommit: true },
    );
    const auditTts: HardpointTransitionAuditEntry = expectStepValue(committedTts);
    expect(auditTts.outcome).toBe('committed');
    expect(auditTts.probeMs).toBe(28);
    state = committedTts.state;
    expect(HARDPOINT_SLOTS[state.currentSlotIndex]).toBe('brain');

    const stagedBrain = walkthroughStageTransition(state, 'claude-remote-v2');
    expect(stagedBrain.ok).toBe(true);
    const dispatchedBrain = walkthroughConfirmAndDispatch(stagedBrain.state, 'switch brain to claude-remote-v2');
    expect(dispatchedBrain.ok).toBe(true);
    state = walkthroughApplyWireReceipt(
      dispatchedBrain.state,
      JSON.stringify({ outcome: 'committed', slot: 'brain', applied_model_id: 'claude-remote-v2', probe_ms: 52 }),
      { advanceOnCommit: true },
    ).state;
    expect(HARDPOINT_SLOTS[state.currentSlotIndex]).toBe('decision');

    const stagedDecision = walkthroughStageTransition(state, 'router-08b-v2');
    const decisionPreview = expectStepValue(stagedDecision);
    expect(decisionPreview.risk).toBe('elevated');
    expect(decisionPreview.requiresRestart).toBe(true);
    expect(decisionPreview.warnings).toContain('Applying this slot requires a gateway restart.');
    const decisionPreviewHtml = renderWalkthroughSsr(stagedDecision.state, 'onboarding');
    expect(decisionPreviewHtml).toContain('data-risk="elevated"');
    expect(decisionPreviewHtml).toContain('Applying this slot requires a gateway restart.');

    const dispatchedDecision = walkthroughConfirmAndDispatch(
      stagedDecision.state,
      'switch decision to router-08b-v2',
    );
    expect(expectStepValue(dispatchedDecision).requiresRestart).toBe(true);
    state = walkthroughApplyWireReceipt(
      dispatchedDecision.state,
      JSON.stringify({ outcome: 'committed', slot: 'decision', applied_model_id: 'router-08b-v2', probe_ms: 19 }),
      { advanceOnCommit: true },
    ).state;
    expect(HARDPOINT_SLOTS[state.currentSlotIndex]).toBe('wake');

    const stagedWake = walkthroughStageTransition(state, 'wake-spot-v2');
    const wakePreview = expectStepValue(stagedWake);
    expect(wakePreview.risk).toBe('elevated');
    expect(wakePreview.requiresRestart).toBe(true);
    const dispatchedWake = walkthroughConfirmAndDispatch(stagedWake.state, 'switch wake to wake-spot-v2');
    expect(dispatchedWake.ok).toBe(true);
    state = walkthroughApplyWireReceipt(
      dispatchedWake.state,
      JSON.stringify({ outcome: 'committed', slot: 'wake', applied_model_id: 'wake-spot-v2', probe_ms: 14 }),
      { advanceOnCommit: true },
    ).state;
    expect(HARDPOINT_SLOTS[state.currentSlotIndex]).toBe('vision');

    const stagedVision = walkthroughStageTransition(state, 'vision-vlm-v1');
    expect(stagedVision.ok).toBe(true);
    const dispatchedVision = walkthroughConfirmAndDispatch(stagedVision.state, 'switch vision to vision-vlm-v1');
    expect(dispatchedVision.ok).toBe(true);
    state = walkthroughApplyWireReceipt(
      dispatchedVision.state,
      JSON.stringify({ outcome: 'committed', slot: 'vision', applied_model_id: 'vision-vlm-v1', probe_ms: 33 }),
      { advanceOnCommit: true },
    ).state;
    expect(walkthroughAdvanceSlot(state).value).toBeNull();

    const summaries: readonly HardpointWalkthroughSlotSummary[] = walkthroughSlotSummaries(state);
    expect(summaries).toHaveLength(6);
    expect(summaries.every((entry) => entry.readiness === 'attached')).toBe(true);
    const ttsSummary = summaries.find((entry) => entry.slot === 'tts');
    expect(ttsSummary?.rollbackAvailable).toBe(true);
    expect(state.history).toHaveLength(5);

    const readiness: OnboardingReadinessSummary = buildOnboardingReadinessSummary(state);
    expect(JSON.parse(JSON.stringify(readiness))).toEqual(readiness);
    expect(readiness.schema).toBe(ONBOARDING_READINESS_SCHEMA);
    expect(readiness.app).toBe('Vigil');
    expect(readiness.mode).toBe('interactive');
    expect(readiness.all_required_ready).toBe(true);
    expect(readiness.permissions_ready).toBe(true);
    expect(readiness.hardpoints_ready).toBe(true);
    expect(readiness.restart_required).toBe(true);
    expect(readiness.relaunch_required).toBe(false);
    expect(readiness.current_step).toBeUndefined();
    expect(readiness.steps.map((s) => s.id)).toEqual(['permissions', 'hardpoints', 'connections', 'local_brain']);
    expect(readiness.hardpoint_preflight.has_blockers).toBe(false);
    expect(readiness.hardpoint_preflight.findings).toHaveLength(6);
    expect(readiness.hardpoint_view.cards).toHaveLength(6);
    expect(readiness.hardpoint_view.all_required_ready).toBe(true);
    expect(readiness.summary).toBe('Vigil: onboarding ready.');

    const finalHtml = renderWalkthroughSsr(state, 'onboarding');
    expect(finalHtml).toContain('Hardpoint setup: 6 of 6 slots attached.');
    for (const slot of HARDPOINT_SLOTS) {
      expect(finalHtml).toContain(`data-step="${slot}" data-ready="true" data-readiness="attached"`);
    }
  });

  test('enforces digest-mismatch blocking, confirm phrase, concurrent-slot lock, auto-rollback, and one-click manual rollback', () => {
    const blockedInit = createHardpointOnboardingWalkthrough(
      buildWalkthroughWireSnapshots({ blockedBrain: true, unpinnedStt: true }),
      { initialSlot: 'stt' },
    );
    expect(blockedInit.ok).toBe(true);
    const blockedReadiness = slotReadinessMap(blockedInit.state);
    expect(blockedReadiness.brain).toBe('blocked');
    expect(blockedReadiness.stt).toBe('needs_attention');

    const refusedDefault = walkthroughKeepDefault(blockedInit.state, 'brain');
    expect(refusedDefault.ok).toBe(false);
    expect(refusedDefault.errorCode).toBe('slot_blocked');

    const blockedSummary = buildOnboardingReadinessSummary(blockedInit.state);
    expect(blockedSummary.all_required_ready).toBe(false);
    expect(blockedSummary.hardpoints_ready).toBe(false);
    expect(blockedSummary.current_step).toBe('hardpoints');
    expect(blockedSummary.hardpoint_preflight.has_blockers).toBe(true);
    expect(blockedSummary.hardpoint_preflight.mismatched_slots).toEqual(['brain']);
    expect(blockedSummary.hardpoint_preflight.unpinned_slots).toEqual(['stt']);

    const digestBlocked = walkthroughStageTransition(blockedInit.state, 'whisper-corrupt-v3', 'stt');
    expect(digestBlocked.ok).toBe(false);
    expect(digestBlocked.errorCode).toBe('digest_mismatch');
    const digestHtml = renderWalkthroughSsr(digestBlocked.state, 'onboarding');
    expect(digestHtml).toContain('data-error-code="digest_mismatch"');
    expect(digestHtml).toContain('blocked: digest');

    const incompatBlocked = walkthroughStageTransition(blockedInit.state, 'whisper-incompat-v4', 'stt');
    expect(incompatBlocked.ok).toBe(false);
    expect(incompatBlocked.errorCode).toBe('incompatible_model');

    const staged = walkthroughStageTransition(blockedInit.state, 'whisper-large-v2', 'stt');
    expect(staged.ok).toBe(true);
    const badPhrase = walkthroughConfirmAndDispatch(staged.state, 'switch stt to wrong-model');
    expect(badPhrase.ok).toBe(false);
    expect(badPhrase.errorCode).toBe('confirm_phrase_mismatch');

    const externalLock = walkthroughConfirmAndDispatch(staged.state, 'switch stt to whisper-large-v2', {
      inFlightSlot: 'tts',
    });
    expect(externalLock.ok).toBe(false);
    expect(externalLock.errorCode).toBe('transition_in_progress');

    const locked = walkthroughConfirmAndDispatch(staged.state, '  switch stt to whisper-large-v2  ');
    expect(locked.ok).toBe(true);
    expect(walkthroughSelectSlot(locked.state, 'tts').errorCode).toBe('transition_in_progress');
    expect(walkthroughAdvanceSlot(locked.state).errorCode).toBe('transition_in_progress');
    expect(walkthroughKeepDefault(locked.state, 'tts').errorCode).toBe('transition_in_progress');
    expect(walkthroughRequestManualRollback(locked.state, 'stt').errorCode).toBe('transition_in_progress');

    const autoRb = walkthroughApplyWireReceipt(
      locked.state,
      JSON.stringify({
        outcome: 'auto_rolled_back',
        slot: 'stt',
        reason: 'warmup audio probe timed out',
        restored_model_id: 'whisper-base-v1',
      }),
    );
    expect(autoRb.ok).toBe(false);
    expect(autoRb.value?.outcome).toBe('auto_rolled_back');
    expect(autoRb.value?.restoredModelId).toBe('whisper-base-v1');
    const autoRbHtml = renderWalkthroughSsr(autoRb.state, 'onboarding');
    expect(autoRbHtml).toContain('data-phase="rolled_back"');
    expect(autoRbHtml).toContain('Auto-rollback triggered: warmup audio probe timed out');

    const retryStage = walkthroughStageTransition(autoRb.state, 'whisper-large-v2', 'stt');
    const retryDispatch = walkthroughConfirmAndDispatch(retryStage.state, 'switch stt to whisper-large-v2');
    const committed = walkthroughApplyWireReceipt(
      retryDispatch.state,
      JSON.stringify({ outcome: 'committed', slot: 'stt', applied_model_id: 'whisper-large-v2', probe_ms: 41 }),
    );
    expect(committed.ok).toBe(true);

    const manualRbReq = walkthroughRequestManualRollback(committed.state, 'stt');
    expect(manualRbReq.ok).toBe(true);
    expect(manualRbReq.value?.isRollback).toBe(true);
    expect(manualRbReq.value?.confirmPhrase).toBe('rollback stt to whisper-base-v1');

    const manualRbDispatch = walkthroughConfirmAndDispatch(
      manualRbReq.state,
      'rollback stt to whisper-base-v1',
    );
    expect(manualRbDispatch.ok).toBe(true);
    expect(manualRbDispatch.value?.isRollback).toBe(true);

    const manualRbDone = walkthroughApplyWireReceipt(
      manualRbDispatch.state,
      JSON.stringify({ outcome: 'committed', slot: 'stt', applied_model_id: 'whisper-base-v1', probe_ms: 21 }),
    );
    expect(manualRbDone.ok).toBe(true);
    expect(walkthroughSlotSummaries(manualRbDone.state).find((s) => s.slot === 'stt')?.attachedModelId).toBe(
      'whisper-base-v1',
    );

    const badInit = createHardpointOnboardingWalkthrough(['{corrupt-json']);
    expect(badInit.ok).toBe(false);
    expect(badInit.wireError?.code).toBe('invalid_json');
  });

  test('keeps Vigil Operations baseline render 100% unchanged when hardpoint props are absent, and mounts cleanly when supplied', () => {
    for (const activeFrame of ['minimal', 'restored'] as const) {
      const baseline = renderToStaticMarkup(createElement(OperationsPanel, makeOperationsProps({ activeFrame })));
      const explicitUndefined = renderToStaticMarkup(
        createElement(OperationsPanel, makeOperationsProps({ activeFrame, hardpointTransition: undefined })),
      );
      expect(baseline).toBe(explicitUndefined);
      expect(baseline).not.toContain('data-options="hardpoint-transition"');
      expect(baseline).not.toContain('Hardpoint Setup');
      expect(baseline).not.toContain('Hardpoint Model Transition');

      const wt = createHardpointOnboardingWalkthrough(buildWalkthroughWireSnapshots()).state;
      const projected = projectWalkthroughToOperationsProps(wt, { mode: 'onboarding' });
      const withHardpoints = renderToStaticMarkup(
        createElement(
          OperationsPanel,
          makeOperationsProps({ activeFrame, hardpointTransition: projected.sectionProps }),
        ),
      );
      expect(withHardpoints).toContain('data-options="hardpoint-transition"');
      expect(withHardpoints).toContain('Hardpoint Setup');
      expect(withHardpoints).toContain('data-step="vision" data-ready="false" data-readiness="needs_attention"');
      for (const slot of HARDPOINT_SLOTS) {
        expect(withHardpoints).toContain(`data-slot="${slot}"`);
      }
    }
  });
});
