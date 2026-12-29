import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  HARDPOINT_ADVISOR_ACTIONS,
  HARDPOINT_HEALTH_STATUSES,
  HARDPOINT_SLOTS,
  type HardpointAdvisorAction,
  type HardpointHealthStatus,
  type HardpointSlotKind,
} from '@voidfab/vulpine-voice-client';
import {
  applyHardpointOutcome,
  confirmHardpointTransition,
  createHardpointTransitionState,
  openHardpointSlot,
  previewHardpointTransition,
  requestHardpointConfirm,
  requestHardpointRollback,
  selectHardpointCandidate,
  summarizeHardpointSlotsHealth,
  type HardpointModelOption,
  type HardpointSlotInventory,
} from '../src/operations/sections/hardpointTransitionModel';
import {
  applyRawHardpointReceipt,
  dispatchHardpointBridgeAction,
  ingestRawHardpointSnapshots,
  projectHardpointBridge,
} from '../src/operations/sections/hardpointTransitionAdapter';
import {
  createHardpointOnboardingWalkthrough,
  projectWalkthroughToOperationsProps,
} from '../src/operations/sections/hardpointOnboardingWalkthrough';
import { HardpointTransitionSection } from '../src/operations/sections/HardpointTransitionSection';

function option(overrides: Partial<HardpointModelOption> & { readonly modelId: string }): HardpointModelOption {
  return {
    provider: 'built-in',
    runtime: 'in_process',
    pinStatus: 'pinned',
    pinnedDigest: `sha256:${overrides.modelId}`,
    compatible: true,
    footprintSummary: '320 MB · 42 ms p90',
    latencyP90Ms: 42,
    memoryPeakMb: 320,
    isAttached: false,
    ...overrides,
  };
}

function healthyInventory(): readonly HardpointSlotInventory[] {
  return HARDPOINT_SLOTS.map((slot) => ({
    slot,
    options: [
      option({ modelId: `${slot}-v1`, isAttached: true }),
      option({ modelId: `${slot}-v2` }),
      option({ modelId: `${slot}-unpinned`, pinStatus: 'unpinned', pinnedDigest: undefined }),
    ],
  }));
}

function wireSnapshotsJson(): readonly string[] {
  return HARDPOINT_SLOTS.map((slot) =>
    JSON.stringify({
      slot,
      attached_model_id: `${slot}-v1`,
      prior_working_model_id: `${slot}-v1`,
      options: [
        {
          model_id: `${slot}-v1`,
          provider: 'built-in',
          runtime: 'in_process',
          pin_status: 'pinned',
          pinned_digest: `sha256:${slot}-v1`,
          compatible: true,
          incompatibility_reason: null,
          latency_p90_ms: 40,
          memory_peak_mb: 300,
          is_attached: true,
        },
        {
          model_id: `${slot}-v2`,
          provider: 'pack',
          runtime: 'sidecar',
          pin_status: 'pinned',
          pinned_digest: `sha256:${slot}-v2`,
          compatible: true,
          incompatibility_reason: null,
          latency_p90_ms: 55,
          memory_peak_mb: 420,
          is_attached: false,
        },
      ],
    }),
  );
}

describe('Hardpoint slot health and rollback advisor UI wiring', () => {
  test('renders all 5 health states (healthy, transitioning, rollback_in_progress, degraded, unhealthy) with accessible badges', () => {
    const seenStatuses = new Set<HardpointHealthStatus>();

    const idleState = createHardpointTransitionState(healthyInventory());
    const idleHealth = summarizeHardpointSlotsHealth(idleState);
    for (const slot of HARDPOINT_SLOTS) {
      expect(idleHealth[slot].status).toBe('healthy');
      expect(idleHealth[slot].recommendedAction).toBe('stay');
    }
    const idleHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: idleState }));
    expect(idleHtml).toContain('data-health-badge="stt" data-health-status="healthy" data-state="ok"');
    expect(idleHtml).toContain('aria-label="Speech-to-Text health: healthy"');
    expect(idleHtml).not.toContain('data-hardpoint-advisor=');
    expect(idleHtml).not.toContain('data-flap-warning="true"');
    expect(idleHtml).not.toContain('data-advisor-inspect="true"');
    seenStatuses.add('healthy');

    let state = openHardpointSlot(idleState, 'stt').state;
    state = selectHardpointCandidate(state, 'stt-v2').state;
    state = previewHardpointTransition(state).state;
    state = requestHardpointConfirm(state).state;
    const inFlight = confirmHardpointTransition(state, 'switch stt to stt-v2').state;
    expect(summarizeHardpointSlotsHealth(inFlight).stt.status).toBe('transitioning');
    const inFlightHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: inFlight }));
    expect(inFlightHtml).toContain('data-hardpoint-advisor="stt" data-health-status="transitioning" data-recommended-action="stay"');
    expect(inFlightHtml).toContain('data-health-badge="stt" data-health-status="transitioning" data-state="pending"');
    expect(inFlightHtml).toContain('Wait for the in-flight Speech-to-Text transition to finish.');
    seenStatuses.add('transitioning');

    const committed = applyHardpointOutcome(inFlight, { kind: 'committed', appliedModelId: 'stt-v2', probeMs: 24 }).state;
    const rbReq = requestHardpointRollback(committed).state;
    const rbInFlight = confirmHardpointTransition(rbReq, 'rollback stt to stt-v1').state;
    expect(summarizeHardpointSlotsHealth(rbInFlight).stt.status).toBe('rollback_in_progress');
    const rbHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: rbInFlight }));
    expect(rbHtml).toContain('data-hardpoint-advisor="stt" data-health-status="rollback_in_progress" data-recommended-action="inspect"');
    expect(rbHtml).toContain('aria-label="Speech-to-Text health: rollback in progress"');
    expect(rbHtml).toContain('Wait for Speech-to-Text rollback to finish and inspect logs before retrying.');
    seenStatuses.add('rollback_in_progress');

    const singleFailed = applyHardpointOutcome(inFlight, { kind: 'failed', reason: 'sidecar startup timeout' }).state;
    expect(summarizeHardpointSlotsHealth(singleFailed).stt.status).toBe('degraded');
    const degradedHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: singleFailed }));
    expect(degradedHtml).toContain('data-hardpoint-advisor="stt" data-health-status="degraded" data-recommended-action="retry"');
    expect(degradedHtml).toContain('data-advisor-status="degraded" data-state="warn"');
    expect(degradedHtml).toContain('Single Speech-to-Text transition failed; retry after verifying candidate availability.');
    seenStatuses.add('degraded');

    const unhealthyHealth = summarizeHardpointSlotsHealth(committed, { stt: { slotUnhealthy: true } });
    expect(unhealthyHealth.stt.status).toBe('unhealthy');
    const unhealthyHtml = renderToStaticMarkup(
      createElement(HardpointTransitionSection, {
        state: committed,
        slotHealthOptions: { stt: { slotUnhealthy: true } },
      }),
    );
    expect(unhealthyHtml).toContain('data-hardpoint-advisor="stt" data-health-status="unhealthy" data-recommended-action="rollback"');
    expect(unhealthyHtml).toContain('data-advisor-status="unhealthy" data-state="bad"');
    expect(unhealthyHtml).toContain('Roll back Speech-to-Text to prior working model stt-v1.');
    seenStatuses.add('unhealthy');

    expect([...seenStatuses].sort()).toEqual([...HARDPOINT_HEALTH_STATUSES].sort());
  });

  test('renders flap warning alert callout when repeated failures or auto-rollbacks occur via wire bridge', () => {
    let bridge = ingestRawHardpointSnapshots(wireSnapshotsJson(), 'tts').state;

    bridge = dispatchHardpointBridgeAction(bridge, { type: 'SELECT_CANDIDATE', modelId: 'tts-v2' }).state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'PREVIEW' }).state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'CONFIRM', confirmPhrase: 'switch tts to tts-v2' }).state;
    bridge = applyRawHardpointReceipt(
      bridge,
      JSON.stringify({
        outcome: 'auto_rolled_back',
        slot: 'tts',
        reason: 'probe timeout #1',
        restored_model_id: 'tts-v1',
      }),
    ).state;

    const firstProj = projectHardpointBridge(bridge);
    expect(firstProj.activeSlotHealth?.status).toBe('degraded');
    expect(firstProj.activeSlotHealth?.flapping).toBe(false);
    const firstHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, firstProj.sectionProps));
    expect(firstHtml).not.toContain('data-flap-warning="true"');

    bridge = dispatchHardpointBridgeAction(bridge, { type: 'SELECT_CANDIDATE', modelId: 'tts-v2' }).state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'PREVIEW' }).state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'CONFIRM', confirmPhrase: 'switch tts to tts-v2' }).state;
    bridge = applyRawHardpointReceipt(
      bridge,
      JSON.stringify({
        outcome: 'auto_rolled_back',
        slot: 'tts',
        reason: 'probe timeout #2',
        restored_model_id: 'tts-v1',
      }),
    ).state;

    const flapProj = projectHardpointBridge(bridge);
    expect(flapProj.activeSlotHealth?.status).toBe('unhealthy');
    expect(flapProj.activeSlotHealth?.flapping).toBe(true);
    expect(flapProj.activeSlotHealth?.recommendedAction).toBe('inspect');
    expect(flapProj.activeSlotHealth?.recentRollbackCount).toBe(2);

    const flapHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, flapProj.sectionProps));
    expect(flapHtml).toContain('role="alert"');
    expect(flapHtml).toContain('data-flap-warning="true"');
    expect(flapHtml).toContain('data-flap-failures="2"');
    expect(flapHtml).toContain('data-flap-rollbacks="2"');
    expect(flapHtml).toContain('data-flap-badge="tts"');
    expect(flapHtml).toContain('Stop switching Text-to-Speech; inspect flapping transition receipts and model logs.');
    expect(flapHtml).toContain('data-advisor-inspect="true"');

    const idleFlapState = { ...flapProj.sectionProps.state!, activeSlot: null };
    const idleFlapHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: idleFlapState }));
    expect(idleFlapHtml).toContain('role="alert" data-flap-warning="true"');
    expect(idleFlapHtml).toContain('Text-to-Speech');
  });

  test('covers all 4 advisor recommended actions (stay, retry, rollback, inspect) and safe CTAs', () => {
    const seenActions = new Set<HardpointAdvisorAction>();

    const openHealthy = openHardpointSlot(createHardpointTransitionState(healthyInventory()), 'brain').state;
    const stayHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: openHealthy }));
    expect(stayHtml).toContain('data-recommended-action="stay"');
    expect(stayHtml).toContain('next: stay');
    expect(stayHtml).toContain('Brain is healthy; stay on the current model.');
    expect(stayHtml).not.toContain('data-advisor-cta=');
    seenActions.add('stay');

    let failing = selectHardpointCandidate(openHealthy, 'brain-v2').state;
    failing = previewHardpointTransition(failing).state;
    failing = confirmHardpointTransition(failing, 'switch brain to brain-v2').state;
    failing = applyHardpointOutcome(failing, { kind: 'failed', reason: 'transient connection reset' }).state;
    const retryHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: failing }));
    expect(retryHtml).toContain('data-recommended-action="retry"');
    expect(retryHtml).toContain('next: retry');
    expect(retryHtml).toContain('data-advisor-cta="retry"');
    expect(retryHtml).toContain('preview retry');
    seenActions.add('retry');

    let switched = selectHardpointCandidate(openHealthy, 'brain-v2').state;
    switched = previewHardpointTransition(switched).state;
    switched = confirmHardpointTransition(switched, 'switch brain to brain-v2').state;
    switched = applyHardpointOutcome(switched, { kind: 'committed', appliedModelId: 'brain-v2', probeMs: 18 }).state;
    const rollbackHtml = renderToStaticMarkup(
      createElement(HardpointTransitionSection, {
        state: switched,
        slotHealthOptions: { brain: { slotDegraded: true } },
      }),
    );
    expect(rollbackHtml).toContain('data-recommended-action="rollback"');
    expect(rollbackHtml).toContain('next: rollback');
    expect(rollbackHtml).toContain('data-advisor-cta="rollback"');
    expect(rollbackHtml).toContain('prepare rollback to brain-v1');
    seenActions.add('rollback');

    const unpinnedInventory: readonly HardpointSlotInventory[] = HARDPOINT_SLOTS.map((slot: HardpointSlotKind) => ({
      slot,
      options: [
        option({
          modelId: `${slot}-v1`,
          isAttached: true,
          pinStatus: slot === 'vision' ? 'unpinned' : 'pinned',
          pinnedDigest: slot === 'vision' ? undefined : `sha256:${slot}-v1`,
        }),
      ],
    }));
    const inspectState = openHardpointSlot(createHardpointTransitionState(unpinnedInventory), 'vision').state;
    const inspectHtml = renderToStaticMarkup(createElement(HardpointTransitionSection, { state: inspectState }));
    expect(inspectHtml).toContain('data-recommended-action="inspect"');
    expect(inspectHtml).toContain('next: inspect');
    expect(inspectHtml).toContain('Inspect health details');
    expect(inspectHtml).toContain('attached model digest is unpinned');
    expect(inspectHtml).not.toContain('data-advisor-cta=');
    seenActions.add('inspect');

    expect([...seenActions].sort()).toEqual([...HARDPOINT_ADVISOR_ACTIONS].sort());
  });

  test('projects per-slot health through onboarding walkthrough without disturbing healthy slot badges', () => {
    const wt = createHardpointOnboardingWalkthrough(wireSnapshotsJson(), { initialSlot: 'stt' });
    expect(wt.ok).toBe(true);
    const projected = projectWalkthroughToOperationsProps(wt.state, { mode: 'onboarding' });
    for (const slot of HARDPOINT_SLOTS) {
      expect(projected.slotHealth[slot].status).toBe('healthy');
      expect(projected.slotHealth[slot].recommendedAction).toBe('stay');
    }
    const html = renderToStaticMarkup(createElement(HardpointTransitionSection, projected.sectionProps));
    expect(html).toContain('data-mode="onboarding"');
    expect(html).toContain('data-hardpoint-advisor="stt" data-health-status="healthy" data-recommended-action="stay"');
  });
});
