import {
  MAX_HARDPOINT_HEALTH_RECEIPTS,
  summarizeHardpointSlotHealth,
  type HardpointModelOption as WireModelOption,
  type HardpointSlotHealthOptions,
  type HardpointSlotHealthSummary,
  type HardpointTransitionError as WireTransitionError,
  type HardpointTransitionPreview as WireTransitionPreview,
  type HardpointTransitionReceipt,
  type HardpointTransitionState as WireTransitionState,
} from '@voidfab/vulpine-voice-client';

export const MAX_MODEL_ID_LEN = 128;

export const HARDPOINT_SLOTS = ['stt', 'tts', 'brain', 'decision', 'wake', 'vision'] as const;

export type HardpointSlotKind = (typeof HARDPOINT_SLOTS)[number];

export type HardpointPinStatus = 'pinned' | 'unpinned' | 'digest_mismatch';

export type HardpointTransitionPhase =
  | 'idle'
  | 'selecting_model'
  | 'previewing'
  | 'confirm_pending'
  | 'transitioning'
  | 'committed'
  | 'rolled_back'
  | 'failed';

export type HardpointTransitionRisk = 'standard' | 'elevated';

export type HardpointTone = 'idle' | 'active' | 'pending' | 'ok' | 'warn' | 'bad';

export type HardpointSlotReadiness = 'attached' | 'staged' | 'needs_attention' | 'blocked';

export type HardpointErrorCode =
  | 'transition_in_progress'
  | 'slot_not_open'
  | 'invalid_model_id'
  | 'unknown_model'
  | 'same_model_no_op'
  | 'digest_mismatch'
  | 'incompatible_model'
  | 'invalid_phase'
  | 'confirm_phrase_mismatch'
  | 'no_rollback_target';

export interface HardpointSlotMeta {
  readonly slot: HardpointSlotKind;
  readonly label: string;
  readonly requiresRestart: boolean;
  readonly takesEffect: string;
}

export interface HardpointModelOption {
  readonly modelId: string;
  readonly provider: string;
  readonly runtime: string;
  readonly pinnedDigest?: string;
  readonly pinStatus: HardpointPinStatus;
  readonly compatible: boolean;
  readonly incompatibilityReason?: string;
  readonly footprintSummary: string;
  readonly latencyP90Ms?: number;
  readonly memoryPeakMb?: number;
  readonly isAttached: boolean;
}

export interface HardpointSlotInventory {
  readonly slot: HardpointSlotKind;
  readonly options: readonly HardpointModelOption[];
  readonly priorWorkingModelId?: string;
}

export interface HardpointTransitionError {
  readonly code: HardpointErrorCode;
  readonly detail: string;
  readonly slot?: HardpointSlotKind;
  readonly modelId?: string;
  readonly expected?: string;
}

export interface HardpointTransitionPreview {
  readonly slot: HardpointSlotKind;
  readonly currentModelId: string;
  readonly targetModelId: string;
  readonly targetProvider: string;
  readonly targetRuntime: string;
  readonly pinStatus: HardpointPinStatus;
  readonly pinnedDigest?: string;
  readonly pinCheckPassed: boolean;
  readonly risk: HardpointTransitionRisk;
  readonly confirmPhrase: string;
  readonly rollbackTargetModelId: string;
  readonly requiresRestart: boolean;
  readonly takesEffect: string;
  readonly warnings: readonly string[];
  readonly diffLines: readonly string[];
  readonly isRollback: boolean;
}

export type HardpointTransitionOutcome =
  | { readonly kind: 'committed'; readonly appliedModelId: string; readonly probeMs?: number; readonly note?: string }
  | { readonly kind: 'auto_rolled_back'; readonly reason: string; readonly restoredModelId: string }
  | { readonly kind: 'failed'; readonly reason: string };

export interface HardpointTransitionState {
  readonly inventory: Record<HardpointSlotKind, readonly HardpointModelOption[]>;
  readonly priorBySlot: Partial<Record<HardpointSlotKind, string>>;
  readonly activeSlot: HardpointSlotKind | null;
  readonly lockedSlot: HardpointSlotKind | null;
  readonly phase: HardpointTransitionPhase;
  readonly selectedModelId: string | null;
  readonly preview: HardpointTransitionPreview | null;
  readonly lastError: HardpointTransitionError | null;
  readonly lastNotice: string | null;
  readonly autoRolledBackReason: string | null;
  readonly lastProbeMs: number | null;
  readonly transitionCount: number;
  readonly receipts: readonly HardpointTransitionReceipt[];
}

export type TransitionResult<T> =
  | { readonly ok: true; readonly state: HardpointTransitionState; readonly value: T }
  | { readonly ok: false; readonly state: HardpointTransitionState; readonly error: HardpointTransitionError };

export interface HardpointBadge {
  readonly text: string;
  readonly tone: HardpointTone;
}

export interface OnboardingHardpointStep {
  readonly slot: HardpointSlotKind;
  readonly label: string;
  readonly attachedModelId: string | null;
  readonly candidateCount: number;
  readonly ready: boolean;
  readonly statusText: string;
}

export const SLOT_META: Record<HardpointSlotKind, HardpointSlotMeta> = {
  stt: { slot: 'stt', label: 'Speech-to-Text', requiresRestart: false, takesEffect: 'next turn' },
  tts: { slot: 'tts', label: 'Text-to-Speech', requiresRestart: false, takesEffect: 'next turn' },
  brain: { slot: 'brain', label: 'Brain', requiresRestart: false, takesEffect: 'next turn' },
  decision: { slot: 'decision', label: 'Decision Router', requiresRestart: true, takesEffect: 'after the gateway restarts' },
  wake: { slot: 'wake', label: 'Wake Detector', requiresRestart: true, takesEffect: 'after the gateway restarts' },
  vision: { slot: 'vision', label: 'Vision', requiresRestart: false, takesEffect: 'next turn' },
};

export const PIN_STATUS_LABELS: Record<HardpointPinStatus, string> = {
  pinned: 'pinned',
  unpinned: 'unpinned',
  digest_mismatch: 'digest mismatch',
};

export const PHASE_LABELS: Record<HardpointTransitionPhase, string> = {
  idle: 'idle',
  selecting_model: 'selecting model',
  previewing: 'previewing',
  confirm_pending: 'confirm pending',
  transitioning: 'transitioning',
  committed: 'committed',
  rolled_back: 'rolled back',
  failed: 'failed',
};

export const PHASE_TONES: Record<HardpointTransitionPhase, HardpointTone> = {
  idle: 'idle',
  selecting_model: 'active',
  previewing: 'active',
  confirm_pending: 'pending',
  transitioning: 'pending',
  committed: 'ok',
  rolled_back: 'warn',
  failed: 'bad',
};

const HARDPOINT_SLOT_SET: ReadonlySet<string> = new Set(HARDPOINT_SLOTS);
// oxlint-disable-next-line no-control-regex
const MODEL_ID_CONTROL_RE = /[\x00-\x1f\x7f]/;

function isHardpointSlot(slot: unknown): slot is HardpointSlotKind {
  return typeof slot === 'string' && HARDPOINT_SLOT_SET.has(slot);
}

function isHardpointPinStatus(status: unknown): status is HardpointPinStatus {
  return typeof status === 'string' && Object.hasOwn(PIN_STATUS_LABELS, status);
}

function isHardpointPhase(phase: unknown): phase is HardpointTransitionPhase {
  return typeof phase === 'string' && Object.hasOwn(PHASE_SUMMARY_TEMPLATES, phase);
}

function sanitizeNonNegativeMetric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function readPriorForSlot(
  priorBySlot: Partial<Record<HardpointSlotKind, string>>,
  slot: HardpointSlotKind,
): string | null {
  return Object.hasOwn(priorBySlot, slot) ? (priorBySlot[slot] ?? null) : null;
}

function withPriorModel(
  priorBySlot: Partial<Record<HardpointSlotKind, string>>,
  slot: HardpointSlotKind,
  modelId: string | null | undefined,
): Partial<Record<HardpointSlotKind, string>> {
  if (!modelId) return { ...priorBySlot };
  return { ...priorBySlot, [slot]: modelId };
}

function validateModelId(modelId: string): HardpointTransitionError | null {
  if (
    typeof modelId !== 'string' ||
    modelId.length === 0 ||
    modelId.length > MAX_MODEL_ID_LEN ||
    modelId.trim() !== modelId ||
    MODEL_ID_CONTROL_RE.test(modelId)
  ) {
    return { code: 'invalid_model_id', detail: `invalid model id: ${String(modelId)}`, modelId: typeof modelId === 'string' ? modelId : '' };
  }
  return null;
}

export function isModelSelectable(option: HardpointModelOption): boolean {
  return option.compatible && (option.pinStatus === 'pinned' || option.pinStatus === 'unpinned') && !option.isAttached;
}

export function modelBadge(option: HardpointModelOption, selectedId: string | null): HardpointBadge {
  if (option.isAttached) return { text: 'attached', tone: 'ok' };
  if (!isHardpointPinStatus(option.pinStatus) || option.pinStatus === 'digest_mismatch') {
    return { text: 'blocked: digest', tone: 'bad' };
  }
  if (!option.compatible) return { text: 'blocked: compat', tone: 'bad' };
  if (selectedId === option.modelId) return { text: PIN_STATUS_LABELS[option.pinStatus], tone: 'active' };
  const tone: HardpointTone = option.pinStatus === 'unpinned' ? 'warn' : 'idle';
  return { text: PIN_STATUS_LABELS[option.pinStatus], tone };
}

export function createHardpointTransitionState(
  slots: readonly HardpointSlotInventory[],
  initialSlot: HardpointSlotKind | null = null,
): HardpointTransitionState {
  const inventory: Record<HardpointSlotKind, readonly HardpointModelOption[]> = {
    stt: [],
    tts: [],
    brain: [],
    decision: [],
    wake: [],
    vision: [],
  };
  const priorBySlot: Partial<Record<HardpointSlotKind, string>> = {};
  const entries: readonly HardpointSlotInventory[] = Array.isArray(slots) ? slots : [];
  for (const entry of entries) {
    if (!entry || !isHardpointSlot(entry.slot) || !Array.isArray(entry.options)) continue;
    const slot: HardpointSlotKind = entry.slot;
    const options = [...entry.options];
    inventory[slot] = options;
    const attached = options.find((opt) => opt.isAttached)?.modelId;
    const prior = entry.priorWorkingModelId ?? attached;
    if (prior !== undefined) priorBySlot[slot] = prior;
  }
  const activeSlot = isHardpointSlot(initialSlot) ? initialSlot : null;
  return {
    inventory,
    priorBySlot,
    activeSlot,
    lockedSlot: null,
    phase: activeSlot ? 'selecting_model' : 'idle',
    selectedModelId: null,
    preview: null,
    lastError: null,
    lastNotice: null,
    autoRolledBackReason: null,
    lastProbeMs: null,
    transitionCount: 0,
    receipts: [],
  };
}

export function attachedModelFor(state: HardpointTransitionState, slot: HardpointSlotKind): string | null {
  if (!isHardpointSlot(slot)) return null;
  return state.inventory[slot].find((opt) => opt.isAttached)?.modelId ?? null;
}

export function rollbackTargetFor(state: HardpointTransitionState, slot: HardpointSlotKind): string | null {
  if (!isHardpointSlot(slot)) return null;
  return readPriorForSlot(state.priorBySlot, slot);
}

export function canRollbackSlot(state: HardpointTransitionState, slot: HardpointSlotKind | null): boolean {
  if (!isHardpointSlot(slot) || state.phase === 'transitioning' || state.lockedSlot !== null) return false;
  const prior = rollbackTargetFor(state, slot);
  const attached = attachedModelFor(state, slot);
  return prior !== null && prior !== attached;
}

export function confirmPhraseMatches(preview: HardpointTransitionPreview | null, draft: string): boolean {
  return preview !== null && typeof draft === 'string' && draft.trim() === preview.confirmPhrase;
}

function fail<T>(state: HardpointTransitionState, error: HardpointTransitionError): TransitionResult<T> {
  return { ok: false, state: { ...state, lastError: error }, error };
}

function guardUnlocked(state: HardpointTransitionState): HardpointTransitionError | null {
  if (state.phase === 'transitioning' || state.lockedSlot !== null) {
    const slot = isHardpointSlot(state.lockedSlot)
      ? state.lockedSlot
      : isHardpointSlot(state.activeSlot)
        ? state.activeSlot
        : 'stt';
    return {
      code: 'transition_in_progress',
      detail: `transition already in progress for hardpoint ${slot}`,
      slot,
    };
  }
  return null;
}

function validateOptionEligibility(
  option: HardpointModelOption,
  attached: string | null,
  slot: HardpointSlotKind,
  modelId: string,
): HardpointTransitionError | null {
  if (option.isAttached || attached === modelId) {
    return { code: 'same_model_no_op', detail: `model ${modelId} is already attached to hardpoint ${slot}`, slot, modelId };
  }
  if (!isHardpointPinStatus(option.pinStatus) || option.pinStatus === 'digest_mismatch') {
    return { code: 'digest_mismatch', detail: `model ${modelId} failed digest pin verification`, slot, modelId };
  }
  if (!option.compatible) {
    const reason = option.incompatibilityReason ?? 'incompatible with hardpoint contract';
    return { code: 'incompatible_model', detail: `model ${modelId} is incompatible: ${reason}`, slot, modelId };
  }
  return null;
}

function validateCandidate(
  state: HardpointTransitionState,
  slot: HardpointSlotKind,
  modelId: string,
): { readonly ok: true; readonly option: HardpointModelOption } | { readonly ok: false; readonly error: HardpointTransitionError } {
  const idError = validateModelId(modelId);
  if (idError) return { ok: false, error: idError };
  const option = state.inventory[slot].find((opt) => opt.modelId === modelId);
  if (!option) {
    return { ok: false, error: { code: 'unknown_model', detail: `model ${modelId} is not available for ${slot}`, slot, modelId } };
  }
  const eligibilityError = validateOptionEligibility(option, attachedModelFor(state, slot), slot, modelId);
  if (eligibilityError) return { ok: false, error: eligibilityError };
  return { ok: true, option };
}

function buildPreviewWarnings(pinStatus: HardpointPinStatus, requiresRestart: boolean): readonly string[] {
  const warnings: string[] = [];
  if (pinStatus === 'unpinned') {
    warnings.push('Target model digest is unpinned; verify provenance before applying.');
  }
  if (requiresRestart) {
    warnings.push('Applying this slot requires a gateway restart.');
  }
  return warnings;
}

function buildPreviewDiffLines(
  meta: HardpointSlotMeta,
  currentModelId: string,
  target: HardpointModelOption,
  rollbackTargetModelId: string,
): readonly string[] {
  const diffLines = [
    `slot: ${meta.slot}`,
    `model: ${currentModelId} -> ${target.modelId}`,
    `provider/runtime: ${target.provider} / ${target.runtime}`,
    `pin status: ${PIN_STATUS_LABELS[target.pinStatus]}`,
    `footprint: ${target.footprintSummary}`,
    `rollback target: ${rollbackTargetModelId}`,
    `takes effect: ${meta.takesEffect}`,
  ];
  if (target.pinnedDigest) diffLines.push(`digest: ${target.pinnedDigest}`);
  return diffLines;
}

function buildPreview(
  state: HardpointTransitionState,
  slot: HardpointSlotKind,
  target: HardpointModelOption,
  isRollback: boolean,
): HardpointTransitionPreview {
  const meta = SLOT_META[slot];
  const attached = attachedModelFor(state, slot);
  const currentModelId = attached ?? 'none';
  const rollbackTargetModelId = attached ?? rollbackTargetFor(state, slot) ?? 'none';
  const pinCheckPassed = target.pinStatus === 'pinned';
  const risk: HardpointTransitionRisk = !pinCheckPassed || meta.requiresRestart ? 'elevated' : 'standard';
  const confirmPhrase = `${isRollback ? 'rollback' : 'switch'} ${slot} to ${target.modelId}`;
  return {
    slot,
    currentModelId,
    targetModelId: target.modelId,
    targetProvider: target.provider,
    targetRuntime: target.runtime,
    pinStatus: target.pinStatus,
    pinnedDigest: target.pinnedDigest,
    pinCheckPassed,
    risk,
    confirmPhrase,
    rollbackTargetModelId,
    requiresRestart: meta.requiresRestart,
    takesEffect: meta.takesEffect,
    warnings: buildPreviewWarnings(target.pinStatus, meta.requiresRestart),
    diffLines: buildPreviewDiffLines(meta, currentModelId, target, rollbackTargetModelId),
    isRollback,
  };
}

function validateInventoryModelIds(options: readonly HardpointModelOption[]): HardpointTransitionError | null {
  for (const opt of options) {
    const err = validateModelId(opt.modelId);
    if (err) return err;
  }
  return null;
}

function resolveOpenedPrior(existingPrior: string | null, attached: string | null): string | null {
  if (existingPrior && existingPrior !== attached) return existingPrior;
  return attached ?? existingPrior;
}

export function openHardpointSlot(
  state: HardpointTransitionState,
  slot: HardpointSlotKind,
): TransitionResult<HardpointSlotKind> {
  const locked = guardUnlocked(state);
  if (locked) return fail(state, locked);
  if (!isHardpointSlot(slot)) {
    return fail(state, { code: 'slot_not_open', detail: `unknown hardpoint slot: ${String(slot)}` });
  }
  const idError = validateInventoryModelIds(state.inventory[slot]);
  if (idError) return fail(state, idError);
  const preservedPrior = resolveOpenedPrior(readPriorForSlot(state.priorBySlot, slot), attachedModelFor(state, slot));
  const nextState: HardpointTransitionState = {
    ...state,
    priorBySlot: withPriorModel(state.priorBySlot, slot, preservedPrior),
    activeSlot: slot,
    phase: 'selecting_model',
    selectedModelId: null,
    preview: null,
    lastError: null,
    lastNotice: null,
    autoRolledBackReason: null,
    lastProbeMs: null,
  };
  return { ok: true, state: nextState, value: slot };
}

function requireUnlockedSlot(
  state: HardpointTransitionState,
): { readonly ok: true; readonly slot: HardpointSlotKind } | { readonly ok: false; readonly error: HardpointTransitionError } {
  const locked = guardUnlocked(state);
  if (locked) return { ok: false, error: locked };
  if (!isHardpointSlot(state.activeSlot)) {
    return { ok: false, error: { code: 'slot_not_open', detail: 'no hardpoint slot is open' } };
  }
  return { ok: true, slot: state.activeSlot };
}

export function selectHardpointCandidate(
  state: HardpointTransitionState,
  modelId: string,
): TransitionResult<HardpointModelOption> {
  const open = requireUnlockedSlot(state);
  if (!open.ok) return fail(state, open.error);
  const check = validateCandidate(state, open.slot, modelId);
  if (!check.ok) return fail(state, check.error);
  const nextState: HardpointTransitionState = {
    ...state,
    selectedModelId: modelId,
    preview: null,
    lastError: null,
    phase: 'selecting_model',
  };
  return { ok: true, state: nextState, value: check.option };
}

export function previewHardpointTransition(
  state: HardpointTransitionState,
): TransitionResult<HardpointTransitionPreview> {
  const open = requireUnlockedSlot(state);
  if (!open.ok) return fail(state, open.error);
  if (state.phase === 'idle' || !state.selectedModelId) {
    return fail(state, {
      code: 'invalid_phase',
      detail: 'select an eligible model candidate before previewing',
      expected: 'candidate selected',
    });
  }
  const check = validateCandidate(state, open.slot, state.selectedModelId);
  if (!check.ok) return fail(state, check.error);
  const preview = buildPreview(state, open.slot, check.option, false);
  const nextState: HardpointTransitionState = {
    ...state,
    preview,
    phase: 'previewing',
    lastError: null,
  };
  return { ok: true, state: nextState, value: preview };
}

export function requestHardpointConfirm(
  state: HardpointTransitionState,
): TransitionResult<HardpointTransitionPreview> {
  const locked = guardUnlocked(state);
  if (locked) return fail(state, locked);
  if ((state.phase !== 'previewing' && state.phase !== 'confirm_pending') || !state.preview) {
    return fail(state, {
      code: 'invalid_phase',
      detail: 'dry-run preview must be generated before confirmation',
      expected: 'previewing',
    });
  }
  const nextState: HardpointTransitionState = {
    ...state,
    phase: 'confirm_pending',
    lastError: null,
  };
  return { ok: true, state: nextState, value: state.preview };
}

function hasConfirmablePreview(
  state: HardpointTransitionState,
  slot: HardpointSlotKind,
): state is HardpointTransitionState & { readonly preview: HardpointTransitionPreview } {
  return (state.phase === 'previewing' || state.phase === 'confirm_pending')
    && state.preview !== null
    && state.preview.slot === slot;
}

export function confirmHardpointTransition(
  state: HardpointTransitionState,
  confirmPhrase: string,
): TransitionResult<HardpointTransitionPreview> {
  const open = requireUnlockedSlot(state);
  if (!open.ok) return fail(state, open.error);
  if (!hasConfirmablePreview(state, open.slot)) {
    return fail(state, {
      code: 'invalid_phase',
      detail: 'preview must be active before confirming',
      expected: 'previewing or confirm_pending',
    });
  }
  const check = validateCandidate(state, open.slot, state.preview.targetModelId);
  if (!check.ok) return fail(state, check.error);
  if (!confirmPhraseMatches(state.preview, confirmPhrase)) {
    const error: HardpointTransitionError = {
      code: 'confirm_phrase_mismatch',
      detail: `confirmation phrase must match '${state.preview.confirmPhrase}'`,
      expected: state.preview.confirmPhrase,
    };
    return fail({ ...state, phase: 'confirm_pending' }, error);
  }
  const nextState: HardpointTransitionState = {
    ...state,
    priorBySlot: withPriorModel(state.priorBySlot, open.slot, attachedModelFor(state, open.slot)),
    lockedSlot: open.slot,
    phase: 'transitioning',
    lastError: null,
    autoRolledBackReason: null,
  };
  return { ok: true, state: nextState, value: state.preview };
}

function rebindSlotOptions(
  options: readonly HardpointModelOption[],
  attachedId: string,
): readonly HardpointModelOption[] {
  return options.map((opt) => ({ ...opt, isAttached: opt.modelId === attachedId }));
}

export function appendHardpointReceipt(
  receipts: readonly HardpointTransitionReceipt[],
  receipt: HardpointTransitionReceipt,
): readonly HardpointTransitionReceipt[] {
  const next = [...receipts, receipt];
  return Object.freeze(
    next.length > MAX_HARDPOINT_HEALTH_RECEIPTS
      ? next.slice(next.length - MAX_HARDPOINT_HEALTH_RECEIPTS)
      : next,
  );
}

function applyCommitted(
  state: HardpointTransitionState,
  slot: HardpointSlotKind,
  outcome: Extract<HardpointTransitionOutcome, { readonly kind: 'committed' }>,
): TransitionResult<HardpointTransitionPhase> {
  const idErr = validateModelId(outcome.appliedModelId);
  if (idErr) return fail(state, idErr);
  const prev = attachedModelFor(state, slot);
  const nextPrior = prev && prev !== outcome.appliedModelId
    ? withPriorModel(state.priorBySlot, slot, prev)
    : { ...state.priorBySlot };
  const probeMs = sanitizeNonNegativeMetric(outcome.probeMs);
  const receipt: HardpointTransitionReceipt = Object.freeze({
    outcome: 'committed',
    slot,
    applied_model_id: outcome.appliedModelId,
    probe_ms: probeMs,
    note: outcome.note ?? null,
  });
  const nextState: HardpointTransitionState = {
    ...state,
    inventory: { ...state.inventory, [slot]: rebindSlotOptions(state.inventory[slot], outcome.appliedModelId) },
    priorBySlot: nextPrior,
    lockedSlot: null,
    phase: 'committed',
    selectedModelId: null,
    preview: null,
    lastError: null,
    lastNotice: outcome.note ?? `Attached ${outcome.appliedModelId} to ${SLOT_META[slot].label}.`,
    autoRolledBackReason: null,
    lastProbeMs: probeMs,
    transitionCount: state.transitionCount + 1,
    receipts: appendHardpointReceipt(state.receipts, receipt),
  };
  return { ok: true, state: nextState, value: 'committed' };
}

function applyAutoRollback(
  state: HardpointTransitionState,
  slot: HardpointSlotKind,
  outcome: Extract<HardpointTransitionOutcome, { readonly kind: 'auto_rolled_back' }>,
): TransitionResult<HardpointTransitionPhase> {
  const idErr = validateModelId(outcome.restoredModelId);
  if (idErr) return fail(state, idErr);
  const nextPrior: Partial<Record<HardpointSlotKind, string>> = {
    ...state.priorBySlot,
    [slot]: outcome.restoredModelId,
  };
  const receipt: HardpointTransitionReceipt = Object.freeze({
    outcome: 'auto_rolled_back',
    slot,
    reason: outcome.reason,
    restored_model_id: outcome.restoredModelId,
  });
  const nextState: HardpointTransitionState = {
    ...state,
    inventory: { ...state.inventory, [slot]: rebindSlotOptions(state.inventory[slot], outcome.restoredModelId) },
    priorBySlot: nextPrior,
    lockedSlot: null,
    phase: 'rolled_back',
    preview: null,
    lastError: null,
    lastNotice: 'Restored prior working model automatically.',
    autoRolledBackReason: outcome.reason,
    receipts: appendHardpointReceipt(state.receipts, receipt),
  };
  return { ok: true, state: nextState, value: 'rolled_back' };
}

export function applyHardpointOutcome(
  state: HardpointTransitionState,
  outcome: HardpointTransitionOutcome,
): TransitionResult<HardpointTransitionPhase> {
  if (state.phase !== 'transitioning' || !isHardpointSlot(state.lockedSlot)) {
    return fail(state, {
      code: 'invalid_phase',
      detail: 'transition outcome can only apply while transitioning',
      expected: 'transitioning',
    });
  }
  const slot = state.lockedSlot;
  if (outcome.kind === 'committed') return applyCommitted(state, slot, outcome);
  if (outcome.kind === 'auto_rolled_back') return applyAutoRollback(state, slot, outcome);
  const reason = typeof outcome.reason === 'string' && outcome.reason.length > 0 ? outcome.reason : 'transition failed';
  const receipt: HardpointTransitionReceipt = Object.freeze({
    outcome: 'failed',
    slot,
    reason,
  });
  const nextState: HardpointTransitionState = {
    ...state,
    lockedSlot: null,
    phase: 'failed',
    lastError: { code: 'invalid_phase', detail: reason, slot },
    lastNotice: null,
    autoRolledBackReason: null,
    receipts: appendHardpointReceipt(state.receipts, receipt),
  };
  return { ok: true, state: nextState, value: 'failed' };
}

export function requestHardpointRollback(
  state: HardpointTransitionState,
): TransitionResult<HardpointTransitionPreview> {
  const open = requireUnlockedSlot(state);
  if (!open.ok) return fail(state, open.error);
  const slot = open.slot;
  const targetId = rollbackTargetFor(state, slot);
  const attached = attachedModelFor(state, slot);
  if (!targetId || targetId === attached) {
    return fail(state, {
      code: 'no_rollback_target',
      detail: `no prior working model recorded to roll back ${slot}`,
      slot,
    });
  }
  const check = validateCandidate(state, slot, targetId);
  if (!check.ok) return fail(state, check.error);
  const preview = buildPreview(state, slot, check.option, true);
  const nextState: HardpointTransitionState = {
    ...state,
    selectedModelId: targetId,
    preview,
    phase: 'confirm_pending',
    lastError: null,
  };
  return { ok: true, state: nextState, value: preview };
}

export function cancelHardpointTransition(
  state: HardpointTransitionState,
): TransitionResult<HardpointTransitionPhase> {
  const locked = guardUnlocked(state);
  if (locked) return fail(state, locked);
  const nextState: HardpointTransitionState = {
    ...state,
    selectedModelId: null,
    preview: null,
    lastError: null,
    lastNotice: null,
    autoRolledBackReason: null,
    phase: 'idle',
  };
  return { ok: true, state: nextState, value: 'idle' };
}

const PHASE_SUMMARY_TEMPLATES: Record<
  HardpointTransitionPhase,
  (label: string, attached: string, target: string) => string
> = {
  idle: (label, attached) => `${label} is idle on ${attached}.`,
  selecting_model: (label, attached) => `${label} is attached to ${attached}; choose an eligible model.`,
  previewing: (label, attached, target) => `Previewing ${label} switch from ${attached} to ${target}.`,
  confirm_pending: (label, attached, target) => `Confirmation required to move ${label} from ${attached} to ${target}.`,
  transitioning: (label, _attached, target) => `Transitioning ${label} to ${target}; slot locked.`,
  committed: (label, attached) => `${label} now uses ${attached}; rollback target preserved.`,
  rolled_back: (label, attached) => `${label} rolled back to ${attached}.`,
  failed: (label, attached) => `${label} transition failed; ${attached} remains attached.`,
};

export function phaseSummaryLine(state: HardpointTransitionState): string {
  if (!isHardpointSlot(state.activeSlot)) {
    return 'Select a hardpoint slot to inspect and transition its attached model.';
  }
  const label = SLOT_META[state.activeSlot].label;
  const attached = attachedModelFor(state, state.activeSlot) ?? 'none';
  const target = state.preview?.targetModelId ?? 'candidate';
  const phase = isHardpointPhase(state.phase) ? state.phase : 'idle';
  return PHASE_SUMMARY_TEMPLATES[phase](label, attached, target);
}

export function buildOnboardingHardpointSteps(
  state: HardpointTransitionState,
): readonly OnboardingHardpointStep[] {
  return HARDPOINT_SLOTS.map((slot) => {
    const options = state.inventory[slot];
    const attachedModelId = attachedModelFor(state, slot);
    const ready = attachedModelId !== null;
    const statusText = ready ? `attached: ${attachedModelId}` : 'needs model attachment';
    return {
      slot,
      label: SLOT_META[slot].label,
      attachedModelId,
      candidateCount: options.length,
      ready,
      statusText,
    };
  });
}

function toWireOption(option: HardpointModelOption): WireModelOption {
  return {
    model_id: option.modelId,
    provider: option.provider,
    runtime: option.runtime,
    pinned_digest: option.pinnedDigest ?? null,
    pin_status: option.pinStatus,
    compatible: option.compatible,
    incompatibility_reason: option.incompatibilityReason ?? null,
    footprint_summary: option.footprintSummary,
    latency_p90_ms: sanitizeNonNegativeMetric(option.latencyP90Ms),
    memory_peak_mb: sanitizeNonNegativeMetric(option.memoryPeakMb),
    is_attached: option.isAttached,
  };
}

function toWirePreview(preview: HardpointTransitionPreview | null): WireTransitionPreview | null {
  if (preview === null) return null;
  return {
    slot: preview.slot,
    current_model_id: preview.currentModelId,
    target_model_id: preview.targetModelId,
    target_provider: preview.targetProvider,
    target_runtime: preview.targetRuntime,
    pin_status: preview.pinStatus,
    pinned_digest: preview.pinnedDigest ?? null,
    pin_check_passed: preview.pinCheckPassed,
    risk: preview.risk,
    confirm_phrase: preview.confirmPhrase,
    rollback_target_model_id: preview.rollbackTargetModelId,
    requires_restart: preview.requiresRestart,
    takes_effect: preview.takesEffect,
    warnings: preview.warnings,
    diff_lines: preview.diffLines,
  };
}

function toWireError(
  error: HardpointTransitionError | null,
  phase: HardpointTransitionPhase,
): WireTransitionError | null {
  if (error === null) return null;
  const code = phase === 'failed' && error.code === 'invalid_phase' ? 'transition_failed' : error.code;
  return {
    code,
    message: error.detail,
    slot: error.slot,
    model_id: error.modelId,
    expected: error.expected,
  };
}

function resolveWireSlotPhase(
  state: HardpointTransitionState,
  slot: HardpointSlotKind,
  isActive: boolean,
): HardpointTransitionPhase {
  if (isActive) return isHardpointPhase(state.phase) ? state.phase : 'idle';
  return state.lockedSlot === slot ? 'transitioning' : 'idle';
}

function toWireSlotState(state: HardpointTransitionState, slot: HardpointSlotKind): WireTransitionState {
  const isActive = state.activeSlot === slot;
  const phase = resolveWireSlotPhase(state, slot, isActive);
  const transitionCount = Number.isFinite(state.transitionCount) && state.transitionCount >= 0
    ? Math.trunc(state.transitionCount)
    : 0;
  return {
    slot,
    phase,
    attachedModelId: attachedModelFor(state, slot),
    priorWorkingModelId: rollbackTargetFor(state, slot),
    options: state.inventory[slot].map(toWireOption),
    selectedModelId: isActive ? state.selectedModelId : null,
    preview: isActive ? toWirePreview(state.preview) : null,
    lastError: isActive ? toWireError(state.lastError, phase) : null,
    lastNote: isActive ? state.lastNotice : null,
    lastProbeMs: isActive ? sanitizeNonNegativeMetric(state.lastProbeMs) : null,
    transitionCount,
    activeTransitionSlot: isHardpointSlot(state.lockedSlot) ? state.lockedSlot : null,
  };
}

export function summarizeHardpointSlotsHealth(
  state: HardpointTransitionState,
  slotHealthOptions?: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotHealthOptions>>>,
): Readonly<Record<HardpointSlotKind, HardpointSlotHealthSummary>> {
  const summarize = (slot: HardpointSlotKind) => {
    const opts = slotHealthOptions && Object.hasOwn(slotHealthOptions, slot) ? slotHealthOptions[slot] : undefined;
    return summarizeHardpointSlotHealth(toWireSlotState(state, slot), state.receipts, opts);
  };
  return Object.freeze({
    stt: summarize('stt'),
    tts: summarize('tts'),
    brain: summarize('brain'),
    decision: summarize('decision'),
    wake: summarize('wake'),
    vision: summarize('vision'),
  });
}
