import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HARDPOINT_SLOTS, type HardpointSlotKind } from '@voidfab/vulpine-voice-client';
import {
  applyRawHardpointReceipt,
  createEmptyHardpointBridgeState,
  dispatchHardpointBridgeAction,
  ingestRawHardpointSnapshots,
  openHardpointBridgeSlot,
  parseRawReceiptToOutcome,
  projectHardpointBridge,
  projectHardpointSectionProps,
  projectHardpointSlotInventory,
  type HardpointWireBridgeState,
} from '../src/operations/sections/hardpointTransitionAdapter';
import { HardpointTransitionSection } from '../src/operations/sections/HardpointTransitionSection';

interface RawOptionPayload {
  readonly model_id: string;
  readonly provider: string;
  readonly runtime: string;
  readonly pin_status: string;
  readonly pinned_digest: string | null;
  readonly compatible: boolean;
  readonly incompatibility_reason: string | null;
  readonly latency_p90_ms: number | null;
  readonly memory_peak_mb: number | null;
  readonly is_attached: boolean;
}

interface RawSnapshotPayload {
  readonly slot: HardpointSlotKind;
  readonly attached_model_id: string | null;
  readonly prior_working_model_id: string | null;
  readonly options: readonly RawOptionPayload[];
}

function rawOption(overrides: Partial<RawOptionPayload> & { readonly model_id: string }): RawOptionPayload {
  return {
    provider: 'built-in',
    runtime: 'in_process',
    pin_status: 'pinned',
    pinned_digest: 'pin-v1-a1b2',
    compatible: true,
    incompatibility_reason: null,
    latency_p90_ms: 82,
    memory_peak_mb: 380,
    is_attached: false,
    ...overrides,
  };
}

function rawSixSlotWirePayloads(): readonly string[] {
  const snapshots: readonly RawSnapshotPayload[] = [
    {
      slot: 'stt',
      attached_model_id: 'stt-fast-v1',
      prior_working_model_id: 'stt-fast-v1',
      options: [
        rawOption({ model_id: 'stt-fast-v1', is_attached: true }),
        rawOption({ model_id: 'stt-accurate-v2', pinned_digest: 'pin-v2-c3d4', latency_p90_ms: 95 }),
        rawOption({ model_id: 'stt-unpinned-v3', pin_status: 'unpinned', pinned_digest: null }),
        rawOption({ model_id: 'stt-tampered-v4', pin_status: 'digest_mismatch', pinned_digest: 'pin-bad' }),
        rawOption({ model_id: 'stt-broken-v5', compatible: false, incompatibility_reason: 'sample rate 8k unsupported' }),
      ],
    },
    {
      slot: 'tts',
      attached_model_id: 'tts-voice-v1',
      prior_working_model_id: 'tts-voice-v1',
      options: [
        rawOption({ model_id: 'tts-voice-v1', is_attached: true }),
        rawOption({ model_id: 'tts-voice-v2', provider: 'pack', runtime: 'sidecar', pinned_digest: 'pin-tts-v2' }),
      ],
    },
    {
      slot: 'brain',
      attached_model_id: 'brain-local-v1',
      prior_working_model_id: 'brain-local-v1',
      options: [
        rawOption({ model_id: 'brain-local-v1', is_attached: true }),
        rawOption({ model_id: 'brain-pro-v2', provider: 'user', runtime: 'http', pinned_digest: 'pin-brain-v2' }),
      ],
    },
    {
      slot: 'decision',
      attached_model_id: 'decision-head-v1',
      prior_working_model_id: 'decision-head-v1',
      options: [
        rawOption({ model_id: 'decision-head-v1', is_attached: true }),
        rawOption({ model_id: 'decision-head-v2', pinned_digest: 'pin-dec-v2' }),
      ],
    },
    {
      slot: 'wake',
      attached_model_id: 'wake-spot-v1',
      prior_working_model_id: 'wake-spot-v1',
      options: [
        rawOption({ model_id: 'wake-spot-v1', is_attached: true }),
        rawOption({ model_id: 'wake-spot-v2', pinned_digest: 'pin-wake-v2' }),
      ],
    },
    {
      slot: 'vision',
      attached_model_id: 'vision-frame-v1',
      prior_working_model_id: 'vision-frame-v1',
      options: [
        rawOption({ model_id: 'vision-frame-v1', is_attached: true }),
        rawOption({ model_id: 'vision-frame-v2', pinned_digest: 'pin-vis-v2' }),
      ],
    },
  ];
  return snapshots.map((entry) => JSON.stringify(entry));
}

function renderBridge(
  bridge: HardpointWireBridgeState,
  mode: 'operations' | 'onboarding' = 'operations',
  confirmInput = '',
): string {
  const props = projectHardpointSectionProps(bridge, { mode, confirmInput });
  return renderToStaticMarkup(createElement(HardpointTransitionSection, props));
}

const EXPECTED_INITIAL_MODELS: Readonly<Record<HardpointSlotKind, string>> = {
  stt: 'stt-fast-v1',
  tts: 'tts-voice-v1',
  brain: 'brain-local-v1',
  decision: 'decision-head-v1',
  wake: 'wake-spot-v1',
  vision: 'vision-frame-v1',
};

describe('hardpointTransitionAdapter: end-to-end wire JSON -> gateway-client-ts -> Vigil SSR', () => {
  test('parses raw wire JSON and renders all 6 hardpoint slots in operations and onboarding modes', () => {
    const ingested = ingestRawHardpointSnapshots(rawSixSlotWirePayloads(), 'stt');
    expect(ingested.ok).toBe(true);
    expect(ingested.wireError).toBeNull();
    expect(projectHardpointSlotInventory(ingested.state)).toHaveLength(6);

    for (const slot of HARDPOINT_SLOTS) {
      const opened = openHardpointBridgeSlot(ingested.state, slot);
      expect(opened.ok).toBe(true);
      const { sectionProps, clientView } = projectHardpointBridge(opened.state, { mode: 'operations' });
      expect(clientView.slot).toBe(slot);
      expect(clientView.attachedModelId).toBe(EXPECTED_INITIAL_MODELS[slot]);
      const html = renderToStaticMarkup(createElement(HardpointTransitionSection, sectionProps));
      expect(html).toContain('Hardpoint Model Transition');
      expect(html).toContain(`data-hardpoint-candidates="${slot}"`);
      for (const s of HARDPOINT_SLOTS) {
        expect(html).toContain(`data-slot="${s}"`);
      }
    }

    const partialWire: readonly string[] = HARDPOINT_SLOTS.map((slot: HardpointSlotKind) =>
      JSON.stringify({
        slot,
        attached_model_id: slot === 'vision' ? null : `${slot}-base-v1`,
        prior_working_model_id: null,
        options:
          slot === 'vision'
            ? [rawOption({ model_id: 'vision-frame-v1', is_attached: false })]
            : [rawOption({ model_id: `${slot}-base-v1`, is_attached: true })],
      }),
    );
    const onboarding = ingestRawHardpointSnapshots(partialWire, 'vision');
    expect(onboarding.ok).toBe(true);
    const onboardingHtml = renderBridge(onboarding.state, 'onboarding');
    expect(onboardingHtml).toContain('data-mode="onboarding"');
    expect(onboardingHtml).toContain('Hardpoint Setup');
    expect(onboardingHtml).toContain('Hardpoint setup: 5 of 6 slots attached.');
    expect(onboardingHtml).toContain('data-step="vision" data-ready="false"');
    expect(onboardingHtml).toContain('needs model attachment');
  });

  test('blocks digest-mismatch and incompatible candidates and renders blocked badges and errors', () => {
    const ingested = ingestRawHardpointSnapshots(rawSixSlotWirePayloads(), 'stt');
    expect(ingested.ok).toBe(true);

    const mismatch = dispatchHardpointBridgeAction(ingested.state, {
      type: 'SELECT_CANDIDATE',
      modelId: 'stt-tampered-v4',
    });
    expect(mismatch.ok).toBe(false);
    const mismatchProj = projectHardpointBridge(mismatch.state);
    expect(mismatchProj.clientView.errorCode).toBe('digest_mismatch');
    const mismatchHtml = renderToStaticMarkup(
      createElement(HardpointTransitionSection, mismatchProj.sectionProps),
    );
    expect(mismatchHtml).toContain('data-error-code="digest_mismatch"');
    expect(mismatchHtml).toContain('blocked: digest');
    expect(mismatchHtml).toContain('blocked: compat');
    expect(mismatchHtml).toContain('sample rate 8k unsupported');

    const incompat = dispatchHardpointBridgeAction(ingested.state, {
      type: 'SELECT_CANDIDATE',
      modelId: 'stt-broken-v5',
    });
    expect(incompat.ok).toBe(false);
    const incompatHtml = renderBridge(incompat.state);
    expect(incompatHtml).toContain('data-error-code="incompatible_model"');
  });

  test('enforces confirm phrase, concurrent-slot blocking, commit receipt, and one-click manual rollback', () => {
    let bridge = ingestRawHardpointSnapshots(rawSixSlotWirePayloads(), 'tts').state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'SELECT_CANDIDATE', modelId: 'tts-voice-v2' }).state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'PREVIEW' }).state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'REQUEST_CONFIRM' }).state;

    const previewProj = projectHardpointBridge(bridge, { confirmInput: 'switch tts to wrong' });
    expect(previewProj.clientView.confirmPhrase).toBe('switch tts to tts-voice-v2');
    expect(previewProj.clientView.confirmInputMatches).toBe(false);
    expect(previewProj.clientView.buttons.confirm.enabled).toBe(false);

    const wrongPhrase = dispatchHardpointBridgeAction(bridge, {
      type: 'CONFIRM',
      confirmPhrase: 'switch tts to wrong',
    });
    expect(wrongPhrase.ok).toBe(false);
    const wrongPhraseHtml = renderBridge(wrongPhrase.state);
    expect(wrongPhraseHtml).toContain('data-error-code="confirm_phrase_mismatch"');
    expect(wrongPhraseHtml).toContain('switch tts to tts-voice-v2');

    const externalInFlight = dispatchHardpointBridgeAction(bridge, {
      type: 'CONFIRM',
      confirmPhrase: 'switch tts to tts-voice-v2',
      inFlightSlot: 'brain',
    });
    expect(externalInFlight.ok).toBe(false);
    expect(renderBridge(externalInFlight.state)).toContain('data-error-code="transition_in_progress"');

    const confirmed = dispatchHardpointBridgeAction(bridge, {
      type: 'CONFIRM',
      confirmPhrase: '  switch tts to tts-voice-v2  ',
    });
    expect(confirmed.ok).toBe(true);
    const lockedHtml = renderBridge(confirmed.state);
    expect(lockedHtml).toContain('data-phase="transitioning"');
    expect(lockedHtml).toContain('locked: transitioning');

    const blockedSwitch = openHardpointBridgeSlot(confirmed.state, 'brain');
    expect(blockedSwitch.ok).toBe(false);
    expect(renderBridge(blockedSwitch.state)).toContain('data-error-code="transition_in_progress"');

    const rawCommitReceipt = JSON.stringify({
      outcome: 'committed',
      slot: 'tts',
      applied_model_id: 'tts-voice-v2',
      probe_ms: 37,
      note: 'Sidecar probe green.',
    });
    const committed = applyRawHardpointReceipt(confirmed.state, rawCommitReceipt);
    expect(committed.ok).toBe(true);
    const committedProj = projectHardpointBridge(committed.state);
    expect(committedProj.clientView.phase).toBe('committed');
    expect(committedProj.clientView.attachedModelId).toBe('tts-voice-v2');
    expect(committedProj.clientView.buttons.rollback.enabled).toBe(true);
    const committedHtml = renderToStaticMarkup(
      createElement(HardpointTransitionSection, committedProj.sectionProps),
    );
    expect(committedHtml).toContain('data-phase="committed"');
    expect(committedHtml).toContain('Sidecar probe green.');
    expect(committedHtml).toContain('probe 37 ms');
    expect(committedHtml).toContain('rollback to tts-voice-v1');

    const rbRequested = dispatchHardpointBridgeAction(committed.state, { type: 'REQUEST_ROLLBACK' });
    expect(rbRequested.ok).toBe(true);
    const rbConfirmHtml = renderBridge(rbRequested.state);
    expect(rbConfirmHtml).toContain('rollback tts to tts-voice-v1');
    expect(rbConfirmHtml).toContain('apply rollback');

    const rbConfirmed = dispatchHardpointBridgeAction(rbRequested.state, {
      type: 'CONFIRM',
      confirmPhrase: 'rollback tts to tts-voice-v1',
    });
    expect(rbConfirmed.ok).toBe(true);

    const rbCommitted = applyRawHardpointReceipt(
      rbConfirmed.state,
      JSON.stringify({
        outcome: 'committed',
        slot: 'tts',
        applied_model_id: 'tts-voice-v1',
        probe_ms: 19,
        note: null,
      }),
    );
    expect(rbCommitted.ok).toBe(true);
    const rbDoneHtml = renderBridge(rbCommitted.state);
    expect(rbDoneHtml).toContain('Attached tts-voice-v1 to Text-to-Speech.');
    expect(rbDoneHtml).toContain('probe 19 ms');
  });

  test('renders auto-rollback banner and restores prior working model from raw receipt JSON', () => {
    let bridge = ingestRawHardpointSnapshots(rawSixSlotWirePayloads(), 'decision').state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'SELECT_CANDIDATE', modelId: 'decision-head-v2' }).state;
    bridge = dispatchHardpointBridgeAction(bridge, { type: 'PREVIEW' }).state;

    const previewHtml = renderBridge(bridge);
    expect(previewHtml).toContain('data-risk="elevated"');
    expect(previewHtml).toContain('Applying this slot requires a gateway restart.');

    bridge = dispatchHardpointBridgeAction(bridge, {
      type: 'CONFIRM',
      confirmPhrase: 'switch decision to decision-head-v2',
    }).state;

    const rawAutoRollback = JSON.stringify({
      outcome: 'auto_rolled_back',
      slot: 'decision',
      reason: 'startup health probe failed after 3 retries',
      restored_model_id: 'decision-head-v1',
    });
    const rolledBack = applyRawHardpointReceipt(bridge, rawAutoRollback);
    expect(rolledBack.ok).toBe(false);
    expect(rolledBack.wireError).toBeNull();
    expect(rolledBack.state.clientState.attachedModelId).toBe('decision-head-v1');
    expect(rolledBack.state.snapshots.decision?.attached_model_id).toBe('decision-head-v1');

    const html = renderBridge(rolledBack.state);
    expect(html).toContain('data-phase="rolled_back"');
    expect(html).toContain('data-line="auto-rollback"');
    expect(html).toContain('Auto-rollback triggered: startup health probe failed after 3 retries');
    expect(html).toContain('Restored prior working model automatically.');
    expect(html).toContain('Decision Router rolled back to decision-head-v1.');
  });

  test('fails closed on malformed snapshot JSON, malformed receipt JSON, and refused receipt outcome', () => {
    const badJson = ingestRawHardpointSnapshots(['{not-valid-json']);
    expect(badJson.ok).toBe(false);
    expect(badJson.wireError?.code).toBe('invalid_json');
    const badJsonHtml = renderBridge(badJson.state);
    expect(badJsonHtml).toContain('data-phase="failed"');
    expect(badJsonHtml).toContain('data-line="transition-error"');
    expect(badJsonHtml).toContain('invalid_json');

    const good = ingestRawHardpointSnapshots(rawSixSlotWirePayloads(), 'brain');
    const badSlot = ingestRawHardpointSnapshots(
      [JSON.stringify({ slot: 'bogus_slot', options: [] })],
      null,
      good.state,
    );
    expect(badSlot.ok).toBe(false);
    expect(badSlot.wireError?.code).toBe('unknown_slot');
    expect(badSlot.state.snapshots.brain?.attached_model_id).toBe('brain-local-v1');
    expect(renderBridge(badSlot.state)).toContain('unknown_slot');

    let inFlight = dispatchHardpointBridgeAction(good.state, {
      type: 'SELECT_CANDIDATE',
      modelId: 'brain-pro-v2',
    }).state;
    inFlight = dispatchHardpointBridgeAction(inFlight, { type: 'PREVIEW' }).state;
    inFlight = dispatchHardpointBridgeAction(inFlight, {
      type: 'CONFIRM',
      confirmPhrase: 'switch brain to brain-pro-v2',
    }).state;

    const corruptReceipt = applyRawHardpointReceipt(
      inFlight,
      JSON.stringify({ outcome: 'unknown_outcome', slot: 'brain' }),
    );
    expect(corruptReceipt.ok).toBe(false);
    expect(corruptReceipt.wireError?.code).toBe('invalid_enum');
    expect(corruptReceipt.state.clientState.phase).toBe('failed');
    expect(corruptReceipt.state.clientState.attachedModelId).toBe('brain-local-v1');
    const corruptReceiptHtml = renderBridge(corruptReceipt.state);
    expect(corruptReceiptHtml).toContain('data-phase="failed"');
    expect(corruptReceiptHtml).toContain('invalid_enum');

    const refusedReceipt = applyRawHardpointReceipt(
      inFlight,
      JSON.stringify({ outcome: 'failed', slot: 'brain', reason: 'policy denied unapproved endpoint' }),
    );
    expect(refusedReceipt.ok).toBe(false);
    expect(refusedReceipt.wireError).toBeNull();
    const refusedHtml = renderBridge(refusedReceipt.state);
    expect(refusedHtml).toContain('data-phase="failed"');
    expect(refusedHtml).toContain('policy denied unapproved endpoint');

    const badOutcome = parseRawReceiptToOutcome('{broken');
    expect(badOutcome.kind).toBe('failed');
    const goodOutcome = parseRawReceiptToOutcome(
      JSON.stringify({ outcome: 'committed', slot: 'wake', applied_model_id: 'wake-spot-v2', probe_ms: 12 }),
    );
    expect(goodOutcome).toEqual({
      kind: 'committed',
      appliedModelId: 'wake-spot-v2',
      probeMs: 12,
      note: undefined,
    });

    const emptyHtml = renderBridge(createEmptyHardpointBridgeState());
    expect(emptyHtml).toContain('data-phase="idle"');
  });
});
