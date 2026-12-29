import {
  HARDPOINT_SLOTS,
  HardpointTransitionParseError,
  INITIAL_HARDPOINT_TRANSITION_STATE,
  actionFromTransitionReceipt,
  parseHardpointSlotSnapshot,
  parseHardpointTransitionReceipt,
  reduceHardpointTransition,
  selectHardpointTransitionView,
  type HardpointModelOption as WireModelOption,
  type HardpointParseErrorCode,
  type HardpointSlotHealthOptions,
  type HardpointSlotHealthSummary,
  type HardpointSlotKind,
  type HardpointSlotSnapshot,
  type HardpointTransitionAction,
  type HardpointTransitionError as WireTransitionError,
  type HardpointTransitionErrorCode as WireErrorCode,
  type HardpointTransitionPreview as WireTransitionPreview,
  type HardpointTransitionReceipt,
  type HardpointTransitionState as WireTransitionState,
  type HardpointTransitionView,
} from '@voidfab/vulpine-voice-client';
import {
  appendHardpointReceipt,
  summarizeHardpointSlotsHealth,
  type HardpointErrorCode,
  type HardpointModelOption as UiModelOption,
  type HardpointSlotInventory,
  type HardpointTransitionError as UiTransitionError,
  type HardpointTransitionOutcome,
  type HardpointTransitionPreview as UiTransitionPreview,
  type HardpointTransitionState as UiTransitionState,
} from './hardpointTransitionModel';
import type { HardpointTransitionSectionProps } from './HardpointTransitionSection';

export type HardpointTransitionMode = 'operations' | 'onboarding';

export interface HardpointWireError {
  readonly code: HardpointParseErrorCode | 'unexpected_wire_error';
  readonly field: string;
  readonly message: string;
}

export interface HardpointWireBridgeState {
  readonly snapshots: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotSnapshot>>>;
  readonly priorBySlot: Readonly<Partial<Record<HardpointSlotKind, string>>>;
  readonly clientState: WireTransitionState;
  readonly receipts: readonly HardpointTransitionReceipt[];
  readonly wireError: HardpointWireError | null;
}

export interface HardpointBridgeResult {
  readonly ok: boolean;
  readonly state: HardpointWireBridgeState;
  readonly wireError: HardpointWireError | null;
}

export interface HardpointSectionProjectionOptions {
  readonly mode?: HardpointTransitionMode;
  readonly confirmInput?: string;
  readonly slotHealthOptions?: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotHealthOptions>>>;
  readonly onStateChange?: HardpointTransitionSectionProps['onStateChange'];
  readonly onApplyTransition?: HardpointTransitionSectionProps['onApplyTransition'];
}

export interface HardpointProjectedBridge {
  readonly sectionProps: HardpointTransitionSectionProps;
  readonly clientView: HardpointTransitionView;
  readonly slotHealth: Readonly<Record<HardpointSlotKind, HardpointSlotHealthSummary>>;
  readonly activeSlotHealth: HardpointSlotHealthSummary | null;
  readonly wireError: HardpointWireError | null;
}

const UI_ERROR_CODE_MAP: Readonly<Partial<Record<WireErrorCode, HardpointErrorCode>>> = {
  transition_in_progress: 'transition_in_progress',
  slot_not_open: 'slot_not_open',
  invalid_model_id: 'invalid_model_id',
  unknown_model: 'unknown_model',
  same_model_no_op: 'same_model_no_op',
  digest_mismatch: 'digest_mismatch',
  incompatible_model: 'incompatible_model',
  invalid_phase: 'invalid_phase',
  confirm_phrase_mismatch: 'confirm_phrase_mismatch',
  no_rollback_target: 'no_rollback_target',
};

export function createEmptyHardpointBridgeState(): HardpointWireBridgeState {
  return Object.freeze({
    snapshots: Object.freeze({}),
    priorBySlot: Object.freeze({}),
    clientState: INITIAL_HARDPOINT_TRANSITION_STATE,
    receipts: Object.freeze([]),
    wireError: null,
  });
}

function toWireError(err: unknown, fallbackField: string): HardpointWireError {
  if (err instanceof HardpointTransitionParseError) {
    return Object.freeze({ code: err.code, field: err.field, message: err.message });
  }
  const message = err instanceof Error ? err.message : String(err);
  return Object.freeze({ code: 'unexpected_wire_error', field: fallbackField, message });
}

function formatWireError(error: HardpointWireError): string {
  return `Malformed gateway payload (${error.code} at ${error.field}): ${error.message}`;
}

function mapWireOptionToUi(option: WireModelOption): UiModelOption {
  return {
    modelId: option.model_id,
    provider: option.provider,
    runtime: option.runtime,
    pinnedDigest: option.pinned_digest ?? undefined,
    pinStatus: option.pin_status,
    compatible: option.compatible,
    incompatibilityReason: option.incompatibility_reason ?? undefined,
    footprintSummary: option.footprint_summary,
    latencyP90Ms: option.latency_p90_ms ?? undefined,
    memoryPeakMb: option.memory_peak_mb ?? undefined,
    isAttached: option.is_attached,
  };
}

function mapWirePreviewToUi(preview: WireTransitionPreview | null): UiTransitionPreview | null {
  if (preview === null) return null;
  return {
    slot: preview.slot,
    currentModelId: preview.current_model_id,
    targetModelId: preview.target_model_id,
    targetProvider: preview.target_provider,
    targetRuntime: preview.target_runtime,
    pinStatus: preview.pin_status,
    pinnedDigest: preview.pinned_digest ?? undefined,
    pinCheckPassed: preview.pin_check_passed,
    risk: preview.risk,
    confirmPhrase: preview.confirm_phrase,
    rollbackTargetModelId: preview.rollback_target_model_id,
    requiresRestart: preview.requires_restart,
    takesEffect: preview.takes_effect,
    warnings: preview.warnings,
    diffLines: preview.diff_lines,
    isRollback: preview.confirm_phrase.startsWith('rollback '),
  };
}

function resolvePriorModel(
  existingPrior: string | undefined,
  snapshot: HardpointSlotSnapshot,
): string | undefined {
  const attached = snapshot.attached_model_id ?? undefined;
  if (existingPrior !== undefined && existingPrior !== attached) return existingPrior;
  if (snapshot.prior_working_model_id !== null && snapshot.prior_working_model_id !== attached) {
    return snapshot.prior_working_model_id;
  }
  return attached ?? existingPrior;
}

type ParsedBatchResult =
  | { readonly ok: true; readonly snapshots: Partial<Record<HardpointSlotKind, HardpointSlotSnapshot>> }
  | { readonly ok: false; readonly wireError: HardpointWireError };

function parseSnapshotBatch(rawSnapshots: readonly unknown[]): ParsedBatchResult {
  const parsed: Partial<Record<HardpointSlotKind, HardpointSlotSnapshot>> = {};
  for (let i = 0; i < rawSnapshots.length; i += 1) {
    try {
      const snapshot = parseHardpointSlotSnapshot(rawSnapshots[i]);
      if (parsed[snapshot.slot] !== undefined) {
        return {
          ok: false,
          wireError: Object.freeze({
            code: 'invalid_type',
            field: `snapshots[${i}].slot`,
            message: `duplicate hardpoint slot '${snapshot.slot}' in snapshot batch`,
          }),
        };
      }
      parsed[snapshot.slot] = snapshot;
    } catch (err) {
      return { ok: false, wireError: toWireError(err, `snapshots[${i}]`) };
    }
  }
  return { ok: true, snapshots: parsed };
}

function syncBridgeAfterReduce(
  bridge: HardpointWireBridgeState,
  nextClient: WireTransitionState,
  wireError: HardpointWireError | null,
  receipts: readonly HardpointTransitionReceipt[] = bridge.receipts,
): HardpointWireBridgeState {
  if (nextClient.slot === null) {
    return Object.freeze({ ...bridge, clientState: nextClient, receipts, wireError });
  }
  const slot = nextClient.slot;
  const updatedSnapshot: HardpointSlotSnapshot = Object.freeze({
    slot,
    attached_model_id: nextClient.attachedModelId,
    prior_working_model_id: nextClient.priorWorkingModelId,
    options: nextClient.options,
  });
  const nextPrior: Partial<Record<HardpointSlotKind, string>> = { ...bridge.priorBySlot };
  if (nextClient.priorWorkingModelId !== null) {
    nextPrior[slot] = nextClient.priorWorkingModelId;
  }
  return Object.freeze({
    snapshots: Object.freeze({ ...bridge.snapshots, [slot]: updatedSnapshot }),
    priorBySlot: Object.freeze(nextPrior),
    clientState: nextClient,
    receipts,
    wireError,
  });
}

function selectInitialClientState(
  baseClient: WireTransitionState,
  snapshots: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotSnapshot>>>,
  initialSlot: HardpointSlotKind | null,
): WireTransitionState {
  if (baseClient.phase === 'transitioning') return baseClient;
  const targetSlot = initialSlot ?? baseClient.slot;
  if (targetSlot === null) return baseClient;
  const targetSnapshot = snapshots[targetSlot];
  if (targetSnapshot === undefined) return baseClient;
  return reduceHardpointTransition(baseClient, { type: 'OPEN_SLOT', snapshot: targetSnapshot });
}

export function ingestRawHardpointSnapshots(
  rawSnapshots: readonly unknown[],
  initialSlot: HardpointSlotKind | null = null,
  previous?: HardpointWireBridgeState,
): HardpointBridgeResult {
  const base = previous ?? createEmptyHardpointBridgeState();
  const batch = parseSnapshotBatch(rawSnapshots);
  if (!batch.ok) {
    const failedState = Object.freeze({ ...base, wireError: batch.wireError });
    return { ok: false, state: failedState, wireError: batch.wireError };
  }
  const mergedSnapshots: Partial<Record<HardpointSlotKind, HardpointSlotSnapshot>> = {
    ...base.snapshots,
    ...batch.snapshots,
  };
  const nextPrior: Partial<Record<HardpointSlotKind, string>> = { ...base.priorBySlot };
  for (const slot of HARDPOINT_SLOTS) {
    const snap = batch.snapshots[slot];
    if (snap === undefined) continue;
    const prior = resolvePriorModel(base.priorBySlot[slot], snap);
    if (prior !== undefined) nextPrior[slot] = prior;
  }
  const nextClient = selectInitialClientState(base.clientState, mergedSnapshots, initialSlot);
  const nextState = syncBridgeAfterReduce(
    Object.freeze({
      snapshots: Object.freeze(mergedSnapshots),
      priorBySlot: Object.freeze(nextPrior),
      clientState: base.clientState,
      receipts: base.receipts,
      wireError: null,
    }),
    nextClient,
    null,
  );
  return { ok: nextClient.lastError === null, state: nextState, wireError: null };
}

export function openHardpointBridgeSlot(
  bridge: HardpointWireBridgeState,
  slot: HardpointSlotKind,
): HardpointBridgeResult {
  const existing = bridge.snapshots[slot];
  const snapshot: HardpointSlotSnapshot = existing ?? Object.freeze({
    slot,
    attached_model_id: null,
    prior_working_model_id: bridge.priorBySlot[slot] ?? null,
    options: Object.freeze([]),
  });
  return dispatchHardpointBridgeAction(bridge, { type: 'OPEN_SLOT', snapshot });
}

export function dispatchHardpointBridgeAction(
  bridge: HardpointWireBridgeState,
  action: HardpointTransitionAction,
): HardpointBridgeResult {
  const nextClient = reduceHardpointTransition(bridge.clientState, action);
  const clearWireError = nextClient.lastError === null || action.type === 'CANCEL';
  const wireError = clearWireError ? null : bridge.wireError;
  const nextState = syncBridgeAfterReduce(bridge, nextClient, wireError);
  return { ok: nextClient.lastError === null, state: nextState, wireError };
}

export function applyRawHardpointReceipt(
  bridge: HardpointWireBridgeState,
  rawReceipt: unknown,
): HardpointBridgeResult {
  try {
    const receipt = parseHardpointTransitionReceipt(rawReceipt);
    const normalizedSlot = receipt.slot ?? bridge.clientState.slot;
    const recordedReceipt: HardpointTransitionReceipt =
      receipt.slot === normalizedSlot ? receipt : Object.freeze({ ...receipt, slot: normalizedSlot });
    const nextReceipts = appendHardpointReceipt(bridge.receipts, recordedReceipt);
    const action = actionFromTransitionReceipt(receipt);
    const nextClient = reduceHardpointTransition(bridge.clientState, action);
    const nextState = syncBridgeAfterReduce(bridge, nextClient, null, nextReceipts);
    const ok = nextClient.phase === 'committed' && nextClient.lastError === null;
    return { ok, state: nextState, wireError: null };
  } catch (err) {
    const wireError = toWireError(err, 'transition_receipt');
    const detail = formatWireError(wireError);
    const nextClient =
      bridge.clientState.phase === 'transitioning'
        ? reduceHardpointTransition(bridge.clientState, { type: 'APPLY_FAILED', reason: detail })
        : bridge.clientState;
    const nextState = syncBridgeAfterReduce(bridge, nextClient, wireError);
    return { ok: false, state: nextState, wireError };
  }
}

export function parseRawReceiptToOutcome(rawReceipt: unknown): HardpointTransitionOutcome {
  try {
    const receipt = parseHardpointTransitionReceipt(rawReceipt);
    if (receipt.outcome === 'committed') {
      return {
        kind: 'committed',
        appliedModelId: receipt.applied_model_id,
        probeMs: receipt.probe_ms ?? undefined,
        note: receipt.note ?? undefined,
      };
    }
    if (receipt.outcome === 'auto_rolled_back') {
      return {
        kind: 'auto_rolled_back',
        reason: receipt.reason,
        restoredModelId: receipt.restored_model_id,
      };
    }
    return { kind: 'failed', reason: receipt.reason };
  } catch (err) {
    return { kind: 'failed', reason: formatWireError(toWireError(err, 'transition_receipt')) };
  }
}

function buildUiInventory(
  bridge: HardpointWireBridgeState,
): Record<HardpointSlotKind, readonly UiModelOption[]> {
  const inventory: Record<HardpointSlotKind, readonly UiModelOption[]> = {
    stt: [],
    tts: [],
    brain: [],
    decision: [],
    wake: [],
    vision: [],
  };
  for (const slot of HARDPOINT_SLOTS) {
    const options =
      bridge.clientState.slot === slot
        ? bridge.clientState.options
        : (bridge.snapshots[slot]?.options ?? []);
    inventory[slot] = options.map(mapWireOptionToUi);
  }
  return inventory;
}

export function projectHardpointSlotInventory(
  bridge: HardpointWireBridgeState,
): readonly HardpointSlotInventory[] {
  const inventory = buildUiInventory(bridge);
  return HARDPOINT_SLOTS.map((slot) => ({
    slot,
    options: inventory[slot],
    priorWorkingModelId: bridge.priorBySlot[slot],
  }));
}

function resolveErrorSlot(
  clientError: WireTransitionError | null,
  viewSlot: HardpointSlotKind | null,
): HardpointSlotKind | undefined {
  if (clientError !== null && clientError.slot !== undefined) return clientError.slot;
  return viewSlot === null ? undefined : viewSlot;
}

function projectClientError(
  clientError: WireTransitionError | null,
  clientView: HardpointTransitionView,
  errorCode: WireErrorCode,
): UiTransitionError {
  const mappedCode = UI_ERROR_CODE_MAP[errorCode] ?? 'invalid_phase';
  const detail = clientView.errorMessage ?? 'Hardpoint transition refused.';
  const slot = resolveErrorSlot(clientError, clientView.slot);
  if (clientError === null) {
    return { code: mappedCode, detail, slot };
  }
  return {
    code: mappedCode,
    detail,
    slot,
    modelId: clientError.model_id,
    expected: clientError.expected,
  };
}

function projectUiError(
  wireError: HardpointWireError | null,
  clientError: WireTransitionError | null,
  clientView: HardpointTransitionView,
): UiTransitionError | null {
  if (wireError !== null) {
    return {
      code: 'invalid_phase',
      detail: formatWireError(wireError),
      slot: clientView.slot === null ? undefined : clientView.slot,
    };
  }
  if (clientView.errorCode === null || clientView.errorCode === 'auto_rolled_back') {
    return null;
  }
  return projectClientError(clientError, clientView, clientView.errorCode);
}

function projectNotice(
  wireError: HardpointWireError | null,
  clientView: HardpointTransitionView,
): string | null {
  if (wireError !== null) return null;
  if (clientView.note !== null) return clientView.note;
  if (clientView.phase === 'committed' && clientView.attachedModelId !== null) {
    return `Attached ${clientView.attachedModelId} to ${clientView.slotLabel}.`;
  }
  return null;
}

function projectHardpointTransitionState(
  bridge: HardpointWireBridgeState,
  confirmInput = '',
): { readonly uiState: UiTransitionState; readonly clientView: HardpointTransitionView } {
  const clientView = selectHardpointTransitionView(bridge.clientState, confirmInput);
  const lockedSlot = clientView.isLocked
    ? (bridge.clientState.activeTransitionSlot ?? clientView.slot)
    : null;
  const phase = bridge.wireError !== null && !clientView.isLocked ? 'failed' : clientView.phase;
  const autoRolledBackReason =
    bridge.wireError === null && clientView.errorCode === 'auto_rolled_back'
      ? clientView.errorMessage
      : null;
  const uiState: UiTransitionState = {
    inventory: buildUiInventory(bridge),
    priorBySlot: bridge.priorBySlot,
    activeSlot: clientView.slot,
    lockedSlot,
    phase,
    selectedModelId: clientView.selectedModelId,
    preview: mapWirePreviewToUi(bridge.clientState.preview),
    lastError: projectUiError(bridge.wireError, bridge.clientState.lastError, clientView),
    lastNotice: projectNotice(bridge.wireError, clientView),
    autoRolledBackReason,
    lastProbeMs: bridge.clientState.lastProbeMs,
    transitionCount: bridge.clientState.transitionCount,
    receipts: bridge.receipts,
  };
  return { uiState, clientView };
}

export function projectHardpointSectionProps(
  bridge: HardpointWireBridgeState,
  options: HardpointSectionProjectionOptions = {},
): HardpointTransitionSectionProps {
  const { uiState } = projectHardpointTransitionState(bridge, options.confirmInput ?? '');
  const slotHealth = summarizeHardpointSlotsHealth(uiState, options.slotHealthOptions);
  return {
    state: uiState,
    mode: options.mode ?? 'operations',
    slotHealth,
    slotHealthOptions: options.slotHealthOptions,
    onStateChange: options.onStateChange,
    onApplyTransition: options.onApplyTransition,
  };
}

export function projectHardpointBridge(
  bridge: HardpointWireBridgeState,
  options: HardpointSectionProjectionOptions = {},
): HardpointProjectedBridge {
  const { uiState, clientView } = projectHardpointTransitionState(bridge, options.confirmInput ?? '');
  const slotHealth = summarizeHardpointSlotsHealth(uiState, options.slotHealthOptions);
  return {
    sectionProps: {
      state: uiState,
      mode: options.mode ?? 'operations',
      slotHealth,
      slotHealthOptions: options.slotHealthOptions,
      onStateChange: options.onStateChange,
      onApplyTransition: options.onApplyTransition,
    },
    clientView,
    slotHealth,
    activeSlotHealth: uiState.activeSlot ? slotHealth[uiState.activeSlot] : null,
    wireError: bridge.wireError,
  };
}
