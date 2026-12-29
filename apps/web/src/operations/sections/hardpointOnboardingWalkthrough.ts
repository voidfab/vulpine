import {
  HARDPOINT_SLOTS,
  isHardpointModelSelectable,
  stripUnsafeEscapesAndInvisibles,
  type HardpointModelOption as WireModelOption,
  type HardpointSlotHealthSummary,
  type HardpointSlotKind,
  type HardpointSlotSnapshot,
  type HardpointTransitionView,
} from '@voidfab/vulpine-voice-client';
import {
  PIN_STATUS_LABELS,
  SLOT_META,
  type HardpointPinStatus,
  type HardpointSlotReadiness,
  type HardpointTransitionPreview,
} from './hardpointTransitionModel';
import {
  applyRawHardpointReceipt,
  dispatchHardpointBridgeAction,
  ingestRawHardpointSnapshots,
  openHardpointBridgeSlot,
  projectHardpointBridge,
  type HardpointSectionProjectionOptions,
  type HardpointWireBridgeState,
  type HardpointWireError,
} from './hardpointTransitionAdapter';
import type { HardpointTransitionSectionProps } from './HardpointTransitionSection';

export const ONBOARDING_READINESS_SCHEMA = 'vulpine.onboarding-readiness.v1';

export type HardpointSlotChoice =
  | { readonly choice: 'keep_default' }
  | { readonly choice: 'stage_transition'; readonly targetModelId: string };

export type OnboardingMode = 'interactive' | 'non_interactive';

type OnboardingStepId = 'permissions' | 'hardpoints' | 'connections' | 'local_brain';
type OnboardingStepStatus = 'ready' | 'attention_needed' | 'blocked' | 'optional_pending' | 'skipped';
type OnboardingStepMarker = 'done' | 'current' | 'next' | 'skipped';
type ModelLocation = 'local' | 'remote';

type SlotPreflightIssue =
  | { readonly issue: 'unconfigured_required' }
  | { readonly issue: 'unconfigured_optional' }
  | { readonly issue: 'attached_digest_mismatch' }
  | { readonly issue: 'attached_incompatible' }
  | { readonly issue: 'attached_unpinned' }
  | { readonly issue: 'no_eligible_candidate' };

interface SlotPreflightFinding {
  readonly slot: HardpointSlotKind;
  readonly required: boolean;
  readonly detected: boolean;
  readonly attached_model_id?: string;
  readonly staged_model_id?: string;
  readonly issues: readonly SlotPreflightIssue[];
  readonly recommended_model_id?: string;
  readonly has_blocker: boolean;
}

interface HardpointPreflightReport {
  readonly all_required_ready: boolean;
  readonly has_blockers: boolean;
  readonly unconfigured_slots: readonly HardpointSlotKind[];
  readonly unpinned_slots: readonly HardpointSlotKind[];
  readonly mismatched_slots: readonly HardpointSlotKind[];
  readonly findings: readonly SlotPreflightFinding[];
}

interface AttachableModelRow {
  readonly model_id: string;
  readonly provider: string;
  readonly location: ModelLocation;
  readonly pin_badge: HardpointPinStatus;
  readonly footprint_summary: string;
  readonly attachable: boolean;
  readonly staged: boolean;
  readonly block_reason?: string;
}

interface HardpointOnboardingCard {
  readonly slot: HardpointSlotKind;
  readonly title: string;
  readonly purpose: string;
  readonly required: boolean;
  readonly detected: boolean;
  readonly step: OnboardingStepMarker;
  readonly badge: string;
  readonly attached_line: string;
  readonly staged_target?: string;
  readonly attachable_rows: readonly AttachableModelRow[];
  readonly action_label: string;
  readonly summary_line: string;
  readonly note?: string;
}

interface HardpointStepView {
  readonly app: string;
  readonly title: string;
  readonly lead: string;
  readonly summary: string;
  readonly all_required_ready: boolean;
  readonly staged_transitions: number;
  readonly restart_required: boolean;
  readonly cards: readonly HardpointOnboardingCard[];
}

interface OnboardingStepSummary {
  readonly id: OnboardingStepId;
  readonly order: number;
  readonly title: string;
  readonly required: boolean;
  readonly status: OnboardingStepStatus;
  readonly step: OnboardingStepMarker;
  readonly summary: string;
  readonly action_hint?: string;
}

export interface OnboardingReadinessSummary {
  readonly schema: string;
  readonly app: string;
  readonly mode: OnboardingMode;
  readonly all_required_ready: boolean;
  readonly permissions_ready: boolean;
  readonly hardpoints_ready: boolean;
  readonly restart_required: boolean;
  readonly relaunch_required: boolean;
  readonly current_step?: OnboardingStepId;
  readonly steps: readonly OnboardingStepSummary[];
  readonly hardpoint_preflight: HardpointPreflightReport;
  readonly hardpoint_view: HardpointStepView;
  readonly summary: string;
}

export interface HardpointWireDispatchPayload {
  readonly slot: HardpointSlotKind;
  readonly fromModelId: string;
  readonly toModelId: string;
  readonly confirmPhrase: string;
  readonly isRollback: boolean;
  readonly requiresRestart: boolean;
  readonly risk: 'standard' | 'elevated';
}

export interface HardpointTransitionAuditEntry {
  readonly slot: HardpointSlotKind;
  readonly fromModelId: string;
  readonly toModelId: string;
  readonly outcome: 'committed' | 'auto_rolled_back' | 'failed';
  readonly restoredModelId?: string;
  readonly probeMs?: number;
  readonly reason?: string;
}

export interface HardpointWalkthroughSlotSummary {
  readonly slot: HardpointSlotKind;
  readonly label: string;
  readonly required: boolean;
  readonly readiness: HardpointSlotReadiness;
  readonly attachedModelId: string | null;
  readonly stagedModelId: string | null;
  readonly priorWorkingModelId: string | null;
  readonly rollbackAvailable: boolean;
  readonly requiresRestart: boolean;
  readonly choice: HardpointSlotChoice;
}

export interface HardpointOnboardingWalkthroughState {
  readonly app: string;
  readonly mode: OnboardingMode;
  readonly permissionsReady: boolean;
  readonly relaunchRequired: boolean;
  readonly bridge: HardpointWireBridgeState;
  readonly requiredSlots: readonly HardpointSlotKind[];
  readonly currentSlotIndex: number;
  readonly visitedSlots: readonly HardpointSlotKind[];
  readonly choices: Readonly<Record<HardpointSlotKind, HardpointSlotChoice>>;
  readonly history: readonly HardpointTransitionAuditEntry[];
  readonly lastDispatch: HardpointWireDispatchPayload | null;
}

export interface WalkthroughStepResult<T> {
  readonly ok: boolean;
  readonly state: HardpointOnboardingWalkthroughState;
  readonly value?: T;
  readonly wireError: HardpointWireError | null;
  readonly errorCode?: string;
  readonly errorDetail?: string;
}

export interface WalkthroughInitOptions {
  readonly app?: string;
  readonly mode?: OnboardingMode;
  readonly initialSlot?: HardpointSlotKind;
  readonly requiredSlots?: readonly HardpointSlotKind[];
  readonly permissionsReady?: boolean;
  readonly relaunchRequired?: boolean;
}

const DEFAULT_REQUIRED_SLOTS: readonly HardpointSlotKind[] = ['stt', 'tts', 'brain', 'decision', 'wake'];
const HARDPOINT_SLOT_SET: ReadonlySet<string> = new Set(HARDPOINT_SLOTS);
const MAX_APP_NAME_CHARS = 64;

const SLOT_PURPOSE: Readonly<Record<HardpointSlotKind, string>> = {
  stt: 'Transcribes spoken turns into text.',
  tts: 'Speaks replies back in the active voice.',
  brain: 'Runs reasoning and tool execution for turns.',
  decision: 'Settles wake address, turn completion, and direct verbs.',
  wake: 'Detects wake cues from ambient audio.',
  vision: 'Inspects screen or camera frames when asked.',
};

const REMOTE_RUNTIMES = new Set(['http', 'https', 'remote', 'grpc', 'ws', 'wss']);

function isHardpointSlot(value: unknown): value is HardpointSlotKind {
  return typeof value === 'string' && HARDPOINT_SLOT_SET.has(value);
}

function sanitizeDisplayText(value: string): string {
  return stripUnsafeEscapesAndInvisibles(value, 'strip');
}

function normalizeAppName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Vigil';
  const cleaned = sanitizeDisplayText(raw).trim().slice(0, MAX_APP_NAME_CHARS);
  return cleaned || 'Vigil';
}

function normalizeMode(raw: unknown): OnboardingMode {
  return raw === 'non_interactive' ? 'non_interactive' : 'interactive';
}

function normalizeRequiredSlots(raw: unknown): readonly HardpointSlotKind[] {
  if (!Array.isArray(raw)) return DEFAULT_REQUIRED_SLOTS;
  const seen = new Set<HardpointSlotKind>();
  for (const item of raw) {
    if (isHardpointSlot(item)) seen.add(item);
  }
  return Object.freeze([...seen]);
}

function pinStatusLabel(status: HardpointPinStatus): string {
  return Object.hasOwn(PIN_STATUS_LABELS, status) ? PIN_STATUS_LABELS[status] : 'unknown';
}

function defaultChoices(): Readonly<Record<HardpointSlotKind, HardpointSlotChoice>> {
  return Object.freeze({
    stt: { choice: 'keep_default' },
    tts: { choice: 'keep_default' },
    brain: { choice: 'keep_default' },
    decision: { choice: 'keep_default' },
    wake: { choice: 'keep_default' },
    vision: { choice: 'keep_default' },
  });
}

function modelLocation(option: WireModelOption): ModelLocation {
  const runtime = typeof option.runtime === 'string' ? option.runtime.trim().toLowerCase() : '';
  return REMOTE_RUNTIMES.has(runtime) ? 'remote' : 'local';
}

function snapshotOptions(bridge: HardpointWireBridgeState, slot: HardpointSlotKind): readonly WireModelOption[] {
  if (bridge.clientState.slot === slot) return bridge.clientState.options;
  return bridge.snapshots[slot]?.options ?? [];
}

function attachedOption(bridge: HardpointWireBridgeState, slot: HardpointSlotKind): WireModelOption | undefined {
  const options = snapshotOptions(bridge, slot);
  const attachedId =
    bridge.clientState.slot === slot
      ? bridge.clientState.attachedModelId
      : (bridge.snapshots[slot]?.attached_model_id ?? null);
  if (attachedId !== null) {
    const exact = options.find((opt) => opt.model_id === attachedId);
    if (exact) return exact;
  }
  return options.find((opt) => opt.is_attached);
}

function attachedModelId(bridge: HardpointWireBridgeState, slot: HardpointSlotKind): string | null {
  return attachedOption(bridge, slot)?.model_id ?? null;
}

function stagedTargetFor(state: HardpointOnboardingWalkthroughState, slot: HardpointSlotKind): string | null {
  if (!Object.hasOwn(state.choices, slot)) return null;
  const entry = state.choices[slot];
  return entry.choice === 'stage_transition' ? entry.targetModelId : null;
}

function hasEligibleCandidate(bridge: HardpointWireBridgeState, slot: HardpointSlotKind): boolean {
  return snapshotOptions(bridge, slot).some((opt) => isHardpointModelSelectable(opt));
}

function pickRecommendedCandidate(bridge: HardpointWireBridgeState, slot: HardpointSlotKind): string | undefined {
  const eligible = snapshotOptions(bridge, slot).filter((opt) => isHardpointModelSelectable(opt));
  const pinned = eligible.find((opt) => opt.pin_status === 'pinned');
  return (pinned ?? eligible[0])?.model_id;
}

function isSlotStaged(state: HardpointOnboardingWalkthroughState, slot: HardpointSlotKind): boolean {
  if (stagedTargetFor(state, slot) !== null) return true;
  return state.bridge.clientState.phase === 'transitioning' && state.bridge.clientState.slot === slot;
}

function computeAttachedReadiness(
  state: HardpointOnboardingWalkthroughState,
  slot: HardpointSlotKind,
): HardpointSlotReadiness {
  const attached = attachedOption(state.bridge, slot);
  if (attached) {
    if (attached.pin_status === 'digest_mismatch' || !attached.compatible) return 'blocked';
    return attached.pin_status === 'unpinned' ? 'needs_attention' : 'attached';
  }
  const blocked = state.requiredSlots.includes(slot) && !hasEligibleCandidate(state.bridge, slot);
  return blocked ? 'blocked' : 'needs_attention';
}

function computeSlotReadiness(
  state: HardpointOnboardingWalkthroughState,
  slot: HardpointSlotKind,
): HardpointSlotReadiness {
  return isSlotStaged(state, slot) ? 'staged' : computeAttachedReadiness(state, slot);
}

function withVisited(visited: readonly HardpointSlotKind[], slot: HardpointSlotKind): readonly HardpointSlotKind[] {
  return visited.includes(slot) ? visited : Object.freeze([...visited, slot]);
}

function isBridgeLocked(bridge: HardpointWireBridgeState): boolean {
  return bridge.clientState.phase === 'transitioning' || bridge.clientState.activeTransitionSlot !== null;
}

function safeSlotIndex(index: number): number {
  return Number.isInteger(index) && index >= 0 && index < HARDPOINT_SLOTS.length ? index : 0;
}

function activeSlotOf(state: HardpointOnboardingWalkthroughState): HardpointSlotKind {
  return HARDPOINT_SLOTS[safeSlotIndex(state.currentSlotIndex)] ?? 'stt';
}

function slotFailure<T>(
  state: HardpointOnboardingWalkthroughState,
  slot: unknown,
): WalkthroughStepResult<T> {
  const label = typeof slot === 'string' ? sanitizeDisplayText(slot).slice(0, 32) : String(slot);
  return {
    ok: false,
    state,
    wireError: null,
    errorCode: 'invalid_slot',
    errorDetail: `unknown hardpoint slot: ${label || '(empty)'}`,
  };
}

function resolveFailureDetail(
  wireError: HardpointWireError | null,
  clientErr: { readonly code: string; readonly message: string } | null,
): { readonly errorCode: string; readonly errorDetail: string } {
  const errorCode = wireError?.code ?? clientErr?.code ?? 'invalid_phase';
  const rawDetail = wireError?.message ?? clientErr?.message ?? 'Hardpoint transition refused.';
  return { errorCode, errorDetail: sanitizeDisplayText(rawDetail) };
}

function bridgeFailure<T>(
  state: HardpointOnboardingWalkthroughState,
  bridge: HardpointWireBridgeState,
  wireError: HardpointWireError | null,
): WalkthroughStepResult<T> {
  const nextState: HardpointOnboardingWalkthroughState = Object.freeze({ ...state, bridge });
  const detail = resolveFailureDetail(wireError, bridge.clientState.lastError);
  return { ok: false, state: nextState, wireError, ...detail };
}

function ensureSlotOpened(
  state: HardpointOnboardingWalkthroughState,
  slot: HardpointSlotKind,
): { readonly ok: true; readonly state: HardpointOnboardingWalkthroughState } | WalkthroughStepResult<never> {
  if (state.bridge.clientState.slot === slot && state.bridge.clientState.phase !== 'idle') {
    return { ok: true, state };
  }
  const opened = walkthroughSelectSlot(state, slot);
  if (!opened.ok) return { ...opened, ok: false, value: undefined };
  return { ok: true, state: opened.state };
}

function buildWalkthroughState(
  bridge: HardpointWireBridgeState,
  initialSlot: HardpointSlotKind,
  options: WalkthroughInitOptions,
): HardpointOnboardingWalkthroughState {
  return Object.freeze({
    app: normalizeAppName(options.app),
    mode: normalizeMode(options.mode),
    permissionsReady: Boolean(options.permissionsReady ?? true),
    relaunchRequired: Boolean(options.relaunchRequired ?? false),
    bridge,
    requiredSlots: normalizeRequiredSlots(options.requiredSlots),
    currentSlotIndex: HARDPOINT_SLOTS.indexOf(initialSlot),
    visitedSlots: Object.freeze([initialSlot]),
    choices: defaultChoices(),
    history: Object.freeze([]),
    lastDispatch: null,
  });
}

export function createHardpointOnboardingWalkthrough(
  rawSnapshots: readonly unknown[],
  options: WalkthroughInitOptions = {},
): WalkthroughStepResult<HardpointSlotKind> {
  const requestedSlot = options.initialSlot ?? 'stt';
  const validInitialSlot = isHardpointSlot(requestedSlot);
  const initialSlot: HardpointSlotKind = validInitialSlot ? requestedSlot : 'stt';
  if (!Array.isArray(rawSnapshots)) {
    const wireError: HardpointWireError = Object.freeze({
      code: 'invalid_type',
      field: 'snapshots',
      message: 'snapshots must be an array',
    });
    const empty = ingestRawHardpointSnapshots([], initialSlot);
    const state = buildWalkthroughState(Object.freeze({ ...empty.state, wireError }), initialSlot, options);
    return { ok: false, state, wireError, errorCode: wireError.code, errorDetail: wireError.message };
  }
  const ingested = ingestRawHardpointSnapshots(rawSnapshots, initialSlot);
  const state = buildWalkthroughState(ingested.state, initialSlot, options);
  if (!validInitialSlot) return slotFailure(state, requestedSlot);
  if (!ingested.ok) return bridgeFailure(state, ingested.state, ingested.wireError);
  return { ok: true, state, value: initialSlot, wireError: null };
}

export function slotReadinessMap(
  state: HardpointOnboardingWalkthroughState,
): Readonly<Record<HardpointSlotKind, HardpointSlotReadiness>> {
  return Object.freeze({
    stt: computeSlotReadiness(state, 'stt'),
    tts: computeSlotReadiness(state, 'tts'),
    brain: computeSlotReadiness(state, 'brain'),
    decision: computeSlotReadiness(state, 'decision'),
    wake: computeSlotReadiness(state, 'wake'),
    vision: computeSlotReadiness(state, 'vision'),
  });
}

export function walkthroughSlotSummaries(
  state: HardpointOnboardingWalkthroughState,
): readonly HardpointWalkthroughSlotSummary[] {
  const readinessBySlot = slotReadinessMap(state);
  return HARDPOINT_SLOTS.map((slot) => {
    const attached = attachedModelId(state.bridge, slot);
    const prior = state.bridge.priorBySlot[slot] ?? null;
    return {
      slot,
      label: SLOT_META[slot].label,
      required: state.requiredSlots.includes(slot),
      readiness: readinessBySlot[slot],
      attachedModelId: attached,
      stagedModelId: stagedTargetFor(state, slot),
      priorWorkingModelId: prior,
      rollbackAvailable: !isBridgeLocked(state.bridge) && prior !== null && prior !== attached,
      requiresRestart: SLOT_META[slot].requiresRestart,
      choice: state.choices[slot],
    };
  });
}

export function walkthroughSelectSlot(
  state: HardpointOnboardingWalkthroughState,
  slot: HardpointSlotKind,
): WalkthroughStepResult<HardpointSlotKind> {
  if (!isHardpointSlot(slot)) return slotFailure(state, slot);
  const opened = openHardpointBridgeSlot(state.bridge, slot);
  if (!opened.ok) return bridgeFailure(state, opened.state, opened.wireError);
  const nextState: HardpointOnboardingWalkthroughState = Object.freeze({
    ...state,
    bridge: opened.state,
    currentSlotIndex: HARDPOINT_SLOTS.indexOf(slot),
    visitedSlots: withVisited(state.visitedSlots, slot),
  });
  return { ok: true, state: nextState, value: slot, wireError: null };
}

export function walkthroughAdvanceSlot(
  state: HardpointOnboardingWalkthroughState,
): WalkthroughStepResult<HardpointSlotKind | null> {
  if (isBridgeLocked(state.bridge)) {
    const lockedSlot = state.bridge.clientState.activeTransitionSlot ?? activeSlotOf(state);
    return {
      ok: false,
      state,
      wireError: null,
      errorCode: 'transition_in_progress',
      errorDetail: `transition already in progress for hardpoint ${lockedSlot}`,
    };
  }
  const nextSlot = HARDPOINT_SLOTS[safeSlotIndex(state.currentSlotIndex) + 1];
  if (!nextSlot) return { ok: true, state, value: null, wireError: null };
  return walkthroughSelectSlot(state, nextSlot);
}

function validateKeepDefaultAllowed(
  state: HardpointOnboardingWalkthroughState,
  slot: HardpointSlotKind,
): WalkthroughStepResult<HardpointSlotKind> | null {
  const attachedReadiness = computeAttachedReadiness(state, slot);
  const attached = attachedModelId(state.bridge, slot);
  if (attachedReadiness !== 'blocked' && (!state.requiredSlots.includes(slot) || attached !== null)) {
    return null;
  }
  return {
    ok: false,
    state,
    wireError: null,
    errorCode: attachedReadiness === 'blocked' ? 'slot_blocked' : 'missing_attached_required',
    errorDetail: `hardpoint slot ${slot} cannot keep default until an eligible model is attached`,
  };
}

function cancelPreviewIfActive(bridge: HardpointWireBridgeState, slot: HardpointSlotKind): HardpointWireBridgeState {
  if (bridge.clientState.slot !== slot || bridge.clientState.preview === null) return bridge;
  return dispatchHardpointBridgeAction(bridge, { type: 'CANCEL' }).state;
}

export function walkthroughKeepDefault(
  state: HardpointOnboardingWalkthroughState,
  slot: HardpointSlotKind = activeSlotOf(state),
  advance = false,
): WalkthroughStepResult<HardpointSlotKind> {
  if (!isHardpointSlot(slot)) return slotFailure(state, slot);
  if (isBridgeLocked(state.bridge)) return walkthroughSelectSlot(state, slot);
  const refusal = validateKeepDefaultAllowed(state, slot);
  if (refusal) return refusal;
  const nextState: HardpointOnboardingWalkthroughState = Object.freeze({
    ...state,
    bridge: cancelPreviewIfActive(state.bridge, slot),
    visitedSlots: withVisited(state.visitedSlots, slot),
    choices: Object.freeze({ ...state.choices, [slot]: { choice: 'keep_default' } }),
  });
  if (!advance) return { ok: true, state: nextState, value: slot, wireError: null };
  const advanced = walkthroughAdvanceSlot(nextState);
  return { ok: advanced.ok, state: advanced.state, value: slot, wireError: advanced.wireError, errorCode: advanced.errorCode, errorDetail: advanced.errorDetail };
}

export function walkthroughStageTransition(
  state: HardpointOnboardingWalkthroughState,
  modelId: string,
  slot: HardpointSlotKind = activeSlotOf(state),
): WalkthroughStepResult<HardpointTransitionPreview> {
  if (!isHardpointSlot(slot)) return slotFailure(state, slot);
  if (typeof modelId !== 'string' || modelId.trim().length === 0) {
    return { ok: false, state, wireError: null, errorCode: 'invalid_model_id', errorDetail: 'model id must be a non-empty string' };
  }
  const opened = ensureSlotOpened(state, slot);
  if (!opened.ok) return opened;
  const selected = dispatchHardpointBridgeAction(opened.state.bridge, { type: 'SELECT_CANDIDATE', modelId });
  if (!selected.ok) return bridgeFailure(opened.state, selected.state, selected.wireError);
  const previewed = dispatchHardpointBridgeAction(selected.state, { type: 'PREVIEW' });
  if (!previewed.ok) return bridgeFailure(opened.state, previewed.state, previewed.wireError);
  const confirmReq = dispatchHardpointBridgeAction(previewed.state, { type: 'REQUEST_CONFIRM' });
  if (!confirmReq.ok) return bridgeFailure(opened.state, confirmReq.state, confirmReq.wireError);
  const preview = projectHardpointBridge(confirmReq.state, { mode: 'onboarding' }).sectionProps.state?.preview;
  if (!preview) return bridgeFailure(opened.state, confirmReq.state, confirmReq.wireError);
  const nextState: HardpointOnboardingWalkthroughState = Object.freeze({
    ...opened.state,
    bridge: confirmReq.state,
    choices: Object.freeze({
      ...opened.state.choices,
      [slot]: { choice: 'stage_transition', targetModelId: modelId },
    }),
  });
  return { ok: true, state: nextState, value: preview, wireError: null };
}

export function walkthroughRequestManualRollback(
  state: HardpointOnboardingWalkthroughState,
  slot: HardpointSlotKind = activeSlotOf(state),
): WalkthroughStepResult<HardpointTransitionPreview> {
  if (!isHardpointSlot(slot)) return slotFailure(state, slot);
  const opened = ensureSlotOpened(state, slot);
  if (!opened.ok) return opened;
  const requested = dispatchHardpointBridgeAction(opened.state.bridge, { type: 'REQUEST_ROLLBACK' });
  if (!requested.ok) return bridgeFailure(opened.state, requested.state, requested.wireError);
  const preview = projectHardpointBridge(requested.state, { mode: 'operations' }).sectionProps.state?.preview;
  if (!preview) return bridgeFailure(opened.state, requested.state, requested.wireError);
  const nextState: HardpointOnboardingWalkthroughState = Object.freeze({
    ...opened.state,
    bridge: requested.state,
    choices: Object.freeze({
      ...opened.state.choices,
      [slot]: { choice: 'stage_transition', targetModelId: preview.targetModelId },
    }),
  });
  return { ok: true, state: nextState, value: preview, wireError: null };
}

export function walkthroughConfirmAndDispatch(
  state: HardpointOnboardingWalkthroughState,
  confirmPhrase: string,
  options: { readonly inFlightSlot?: HardpointSlotKind } = {},
): WalkthroughStepResult<HardpointWireDispatchPayload> {
  if (typeof confirmPhrase !== 'string') {
    return { ok: false, state, wireError: null, errorCode: 'confirm_phrase_mismatch', errorDetail: 'confirm phrase must be a string' };
  }
  if (options.inFlightSlot !== undefined && !isHardpointSlot(options.inFlightSlot)) {
    return slotFailure(state, options.inFlightSlot);
  }
  const pendingPreview = projectHardpointBridge(state.bridge, { confirmInput: confirmPhrase }).sectionProps.state?.preview;
  const confirmed = dispatchHardpointBridgeAction(state.bridge, {
    type: 'CONFIRM',
    confirmPhrase,
    inFlightSlot: options.inFlightSlot,
  });
  if (!confirmed.ok || !pendingPreview) {
    return bridgeFailure(state, confirmed.state, confirmed.wireError);
  }
  const payload: HardpointWireDispatchPayload = Object.freeze({
    slot: pendingPreview.slot,
    fromModelId: pendingPreview.currentModelId,
    toModelId: pendingPreview.targetModelId,
    confirmPhrase: pendingPreview.confirmPhrase,
    isRollback: pendingPreview.isRollback,
    requiresRestart: pendingPreview.requiresRestart,
    risk: pendingPreview.risk,
  });
  const nextState: HardpointOnboardingWalkthroughState = Object.freeze({
    ...state,
    bridge: confirmed.state,
    lastDispatch: payload,
  });
  return { ok: true, state: nextState, value: payload, wireError: null };
}

type AuditBase = { readonly slot: HardpointSlotKind; readonly fromModelId: string; readonly toModelId: string };

function resolveAuditBase(
  prevState: HardpointOnboardingWalkthroughState,
  nextBridge: HardpointWireBridgeState,
): AuditBase {
  const dispatch = prevState.lastDispatch;
  const slot = dispatch ? dispatch.slot : (nextBridge.clientState.slot ?? activeSlotOf(prevState));
  const fromModelId = dispatch ? dispatch.fromModelId : (attachedModelId(prevState.bridge, slot) ?? 'none');
  const toModelId = dispatch ? dispatch.toModelId : (nextBridge.clientState.attachedModelId ?? 'none');
  return { slot, fromModelId, toModelId };
}

function sanitizeProbeMs(raw: number | null): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
}

function buildCommittedAudit(base: AuditBase, client: HardpointWireBridgeState['clientState']): HardpointTransitionAuditEntry {
  const appliedId = client.attachedModelId ?? base.toModelId;
  const probeMs = sanitizeProbeMs(client.lastProbeMs);
  return Object.freeze({ ...base, toModelId: appliedId, outcome: 'committed', probeMs });
}

function buildRolledBackAudit(
  base: AuditBase,
  client: HardpointWireBridgeState['clientState'],
  errMsg: string | undefined,
): HardpointTransitionAuditEntry {
  const restoredId = client.attachedModelId ?? base.fromModelId;
  return Object.freeze({ ...base, outcome: 'auto_rolled_back', restoredModelId: restoredId, reason: errMsg });
}

function buildAuditEntry(
  prevState: HardpointOnboardingWalkthroughState,
  nextBridge: HardpointWireBridgeState,
  wireError: HardpointWireError | null,
): HardpointTransitionAuditEntry {
  const base = resolveAuditBase(prevState, nextBridge);
  const client = nextBridge.clientState;
  const errMsg = client.lastError ? sanitizeDisplayText(client.lastError.message) : undefined;
  if (wireError === null && client.phase === 'committed') return buildCommittedAudit(base, client);
  if (wireError === null && client.phase === 'rolled_back') return buildRolledBackAudit(base, client, errMsg);
  const reason = sanitizeDisplayText(wireError ? wireError.message : (errMsg ?? 'transition failed'));
  return Object.freeze({ ...base, outcome: 'failed', reason });
}

function updateChoicesAfterReceipt(
  choices: Readonly<Record<HardpointSlotKind, HardpointSlotChoice>>,
  entry: HardpointTransitionAuditEntry,
): Readonly<Record<HardpointSlotKind, HardpointSlotChoice>> {
  if (entry.outcome !== 'committed' && entry.outcome !== 'auto_rolled_back') return choices;
  return Object.freeze({ ...choices, [entry.slot]: { choice: 'keep_default' } });
}

function receiptFailureResult(
  updated: HardpointOnboardingWalkthroughState,
  applied: { readonly state: HardpointWireBridgeState; readonly wireError: HardpointWireError | null },
  entry: HardpointTransitionAuditEntry,
): WalkthroughStepResult<HardpointTransitionAuditEntry> {
  const errorCode = applied.wireError?.code ?? applied.state.clientState.lastError?.code ?? entry.outcome;
  return { ok: false, state: updated, value: entry, wireError: applied.wireError, errorCode, errorDetail: entry.reason };
}

export function walkthroughApplyWireReceipt(
  state: HardpointOnboardingWalkthroughState,
  rawReceipt: unknown,
  options: { readonly advanceOnCommit?: boolean } = {},
): WalkthroughStepResult<HardpointTransitionAuditEntry> {
  const applied = applyRawHardpointReceipt(state.bridge, rawReceipt);
  const entry = buildAuditEntry(state, applied.state, applied.wireError);
  const updated: HardpointOnboardingWalkthroughState = Object.freeze({
    ...state,
    bridge: applied.state,
    choices: updateChoicesAfterReceipt(state.choices, entry),
    history: Object.freeze([...state.history, entry]),
    lastDispatch: isBridgeLocked(applied.state) ? state.lastDispatch : null,
  });
  if (!applied.ok) return receiptFailureResult(updated, applied, entry);
  if (!options.advanceOnCommit || entry.outcome !== 'committed') {
    return { ok: true, state: updated, value: entry, wireError: null };
  }
  const advanced = walkthroughAdvanceSlot(updated);
  return { ok: advanced.ok, state: advanced.state, value: entry, wireError: advanced.wireError, errorCode: advanced.errorCode, errorDetail: advanced.errorDetail };
}

function isBlockingIssue(issue: SlotPreflightIssue): boolean {
  return (
    issue.issue === 'unconfigured_required' ||
    issue.issue === 'attached_digest_mismatch' ||
    issue.issue === 'attached_incompatible' ||
    issue.issue === 'no_eligible_candidate'
  );
}

function collectAttachedIssues(
  slot: HardpointSlotKind,
  attached: WireModelOption,
  issues: SlotPreflightIssue[],
  unpinned: HardpointSlotKind[],
  mismatched: HardpointSlotKind[],
): boolean {
  let needsRemediation = false;
  if (attached.pin_status === 'digest_mismatch') {
    issues.push({ issue: 'attached_digest_mismatch' });
    mismatched.push(slot);
    needsRemediation = true;
  }
  if (!attached.compatible) {
    issues.push({ issue: 'attached_incompatible' });
    needsRemediation = true;
  }
  if (attached.pin_status === 'unpinned') {
    issues.push({ issue: 'attached_unpinned' });
    unpinned.push(slot);
  }
  return needsRemediation;
}

function collectSlotIssues(
  slot: HardpointSlotKind,
  required: boolean,
  attached: WireModelOption | undefined,
  staged: string | null,
  unconfigured: HardpointSlotKind[],
  unpinned: HardpointSlotKind[],
  mismatched: HardpointSlotKind[],
): { readonly issues: SlotPreflightIssue[]; readonly needsRemediation: boolean } {
  const issues: SlotPreflightIssue[] = [];
  if (staged !== null) return { issues, needsRemediation: false };
  if (attached) {
    const needsRemediation = collectAttachedIssues(slot, attached, issues, unpinned, mismatched);
    return { issues, needsRemediation };
  }
  unconfigured.push(slot);
  issues.push({ issue: required ? 'unconfigured_required' : 'unconfigured_optional' });
  return { issues, needsRemediation: required };
}

function isSlotDetected(snapshot: HardpointSlotSnapshot | undefined): boolean {
  return Boolean(snapshot && (snapshot.attached_model_id !== null || snapshot.options.length > 0));
}

function pickSlotRecommendation(
  bridge: HardpointWireBridgeState,
  slot: HardpointSlotKind,
  issues: SlotPreflightIssue[],
  needsRemediation: boolean,
): string | undefined {
  const hasSoftIssue = issues.some((item) => item.issue === 'attached_unpinned' || item.issue === 'unconfigured_optional');
  if (!needsRemediation && !hasSoftIssue) return undefined;
  const recommended = pickRecommendedCandidate(bridge, slot);
  if (needsRemediation && recommended === undefined) issues.push({ issue: 'no_eligible_candidate' });
  return recommended;
}

function collectSlotFinding(
  state: HardpointOnboardingWalkthroughState,
  slot: HardpointSlotKind,
  unconfigured: HardpointSlotKind[],
  unpinned: HardpointSlotKind[],
  mismatched: HardpointSlotKind[],
): SlotPreflightFinding {
  const required = state.requiredSlots.includes(slot);
  const attached = attachedOption(state.bridge, slot);
  const staged = stagedTargetFor(state, slot);
  const { issues, needsRemediation } = collectSlotIssues(
    slot,
    required,
    attached,
    staged,
    unconfigured,
    unpinned,
    mismatched,
  );
  const recommended = pickSlotRecommendation(state.bridge, slot, issues, needsRemediation);
  return {
    slot,
    required,
    detected: isSlotDetected(state.bridge.snapshots[slot]),
    ...(attached ? { attached_model_id: attached.model_id } : {}),
    ...(staged !== null ? { staged_model_id: staged } : {}),
    issues,
    ...(recommended !== undefined ? { recommended_model_id: recommended } : {}),
    has_blocker: issues.some(isBlockingIssue),
  };
}

function buildPreflightReport(state: HardpointOnboardingWalkthroughState): HardpointPreflightReport {
  const unconfigured: HardpointSlotKind[] = [];
  const unpinned: HardpointSlotKind[] = [];
  const mismatched: HardpointSlotKind[] = [];
  const findings = HARDPOINT_SLOTS.map((slot) =>
    collectSlotFinding(state, slot, unconfigured, unpinned, mismatched),
  );
  const hasBlockers = findings.some((f) => f.has_blocker);
  return {
    all_required_ready: !hasBlockers,
    has_blockers: hasBlockers,
    unconfigured_slots: unconfigured,
    unpinned_slots: unpinned,
    mismatched_slots: mismatched,
    findings,
  };
}

function optionBlockReason(option: WireModelOption): string | undefined {
  if (option.pin_status === 'digest_mismatch') return 'blocked: digest mismatch';
  if (!option.compatible) {
    const reason = option.incompatibility_reason ? sanitizeDisplayText(option.incompatibility_reason) : '';
    return reason || 'blocked: incompatible';
  }
  return undefined;
}

function buildCardNote(
  slot: HardpointSlotKind,
  staged: string | null,
  attachedId: string | null,
  options: readonly WireModelOption[],
): string | undefined {
  if (staged === null) return undefined;
  const target = options.find((opt) => opt.model_id === staged);
  if (!target) return undefined;
  const parts: string[] = [];
  if (target.pin_status === 'unpinned') parts.push('Target digest is unpinned.');
  if (SLOT_META[slot].requiresRestart) parts.push('Gateway restart required after applying.');
  if (attachedId !== null) parts.push('Rollback returns to prior attached model.');
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function cardStepMarker(
  finding: SlotPreflightFinding,
  firstAttentionSlot: HardpointSlotKind | undefined,
  attached: WireModelOption | undefined,
  staged: string | null,
): OnboardingStepMarker {
  if (finding.has_blocker) return firstAttentionSlot === finding.slot ? 'current' : 'next';
  if (attached || staged !== null) return 'done';
  return 'skipped';
}

function cardBadge(finding: SlotPreflightFinding, attached: WireModelOption | undefined, staged: string | null): string {
  if (staged !== null) return 'transition staged';
  if (attached) return pinStatusLabel(attached.pin_status);
  return finding.required ? 'action needed' : 'optional';
}

function cardAttachedLine(finding: SlotPreflightFinding, attached: WireModelOption | undefined): string {
  if (attached) {
    return `Attached: ${attached.model_id} (${attached.provider}, ${modelLocation(attached)}, ${pinStatusLabel(attached.pin_status)})`;
  }
  return finding.detected ? 'Attached: none (select a model)' : 'Not detected on this host';
}

function mapAttachableRows(options: readonly WireModelOption[], staged: string | null): readonly AttachableModelRow[] {
  return options
    .filter((opt) => !opt.is_attached)
    .map((opt) => {
      const reason = optionBlockReason(opt);
      return {
        model_id: opt.model_id,
        provider: opt.provider,
        location: modelLocation(opt),
        pin_badge: opt.pin_status,
        footprint_summary: opt.footprint_summary,
        attachable: isHardpointModelSelectable(opt),
        staged: staged === opt.model_id,
        ...(reason !== undefined ? { block_reason: reason } : {}),
      };
    });
}

function cardActionLabel(staged: string | null, attachableRows: readonly AttachableModelRow[]): string {
  if (staged !== null) return 'Keep default instead';
  return attachableRows.some((r) => r.attachable) ? 'Choose model' : 'Keep default';
}

function cardSummaryLine(label: string, currentLabel: string, staged: string | null): string {
  return staged !== null ? `${label}: staged switch from ${currentLabel} to ${staged}.` : `${label}: keeping default (${currentLabel}).`;
}

function buildSlotCard(
  state: HardpointOnboardingWalkthroughState,
  finding: SlotPreflightFinding,
  firstAttentionSlot: HardpointSlotKind | undefined,
): HardpointOnboardingCard {
  const slot = finding.slot;
  const options = snapshotOptions(state.bridge, slot);
  const attached = attachedOption(state.bridge, slot);
  const staged = stagedTargetFor(state, slot);
  const attachableRows = mapAttachableRows(options, staged);
  const attachedId = attached ? attached.model_id : null;
  const note = buildCardNote(slot, staged, attachedId, options);
  const label = SLOT_META[slot].label;
  return {
    slot,
    title: label,
    purpose: SLOT_PURPOSE[slot],
    required: finding.required,
    detected: finding.detected,
    step: cardStepMarker(finding, firstAttentionSlot, attached, staged),
    badge: cardBadge(finding, attached, staged),
    attached_line: cardAttachedLine(finding, attached),
    ...(staged !== null ? { staged_target: staged } : {}),
    attachable_rows: attachableRows,
    action_label: cardActionLabel(staged, attachableRows),
    summary_line: cardSummaryLine(label, attachedId ?? 'none', staged),
    ...(note !== undefined ? { note } : {}),
  };
}

function buildHardpointStepView(
  state: HardpointOnboardingWalkthroughState,
  preflight: HardpointPreflightReport,
): HardpointStepView {
  const firstAttention = preflight.findings.find((finding) => finding.has_blocker)?.slot;
  const cards = preflight.findings.map((finding) => buildSlotCard(state, finding, firstAttention));
  const stagedTransitions = HARDPOINT_SLOTS.filter((slot) => stagedTargetFor(state, slot) !== null).length;
  const restartRequired = HARDPOINT_SLOTS.some(
    (slot) =>
      SLOT_META[slot].requiresRestart &&
      (stagedTargetFor(state, slot) !== null || state.history.some((item) => item.slot === slot && item.outcome === 'committed')),
  );
  const summary = !preflight.all_required_ready
    ? 'Select a model for every required hardpoint slot before continuing.'
    : stagedTransitions === 0
      ? `All ${HARDPOINT_SLOTS.length} hardpoint slots ready; keeping current defaults.`
      : `${stagedTransitions} hardpoint transition(s) staged across ${HARDPOINT_SLOTS.length} slots.`;
  return {
    app: state.app,
    title: 'Configure Hardpoints',
    lead: 'Review attached models or stage a verified local or remote model per hardpoint slot.',
    summary,
    all_required_ready: preflight.all_required_ready,
    staged_transitions: stagedTransitions,
    restart_required: restartRequired,
    cards,
  };
}

function resolveHardpointStepMeta(
  preflight: HardpointPreflightReport,
  hardpointView: HardpointStepView,
): { readonly status: OnboardingStepStatus; readonly action_hint?: string } {
  if (preflight.has_blockers) {
    return { status: 'blocked', action_hint: 'Resolve blocked or unconfigured hardpoint slots.' };
  }
  if (!hardpointView.all_required_ready || preflight.unpinned_slots.length > 0) {
    return { status: 'attention_needed', action_hint: 'Consider staging pinned models for unpinned slots.' };
  }
  return { status: 'ready' };
}

function stepMarkerFor(
  status: OnboardingStepStatus,
  id: OnboardingStepId,
  currentStep: OnboardingStepId | undefined,
): OnboardingStepMarker {
  if (status === 'ready') return 'done';
  if (status === 'skipped') return 'skipped';
  return currentStep === id ? 'current' : 'next';
}

function readinessHeadline(
  app: string,
  allRequiredReady: boolean,
  permissionsReady: boolean,
  stagedTransitions: number,
): string {
  if (allRequiredReady) {
    return stagedTransitions > 0
      ? `${app}: onboarding ready with ${stagedTransitions} staged hardpoint transition(s).`
      : `${app}: onboarding ready.`;
  }
  return permissionsReady
    ? `${app}: required hardpoint slots need attention.`
    : `${app}: required permissions need attention.`;
}

function buildPermissionsStep(permissionsReady: boolean): Omit<OnboardingStepSummary, 'step'> {
  return {
    id: 'permissions',
    order: 1,
    title: 'Permissions',
    required: true,
    status: permissionsReady ? 'ready' : 'attention_needed',
    summary: permissionsReady ? 'Required permissions granted.' : 'Required permissions need attention.',
    ...(permissionsReady ? {} : { action_hint: 'Complete required privacy grants.' }),
  };
}

function buildHardpointsStep(
  preflight: HardpointPreflightReport,
  hardpointView: HardpointStepView,
): Omit<OnboardingStepSummary, 'step'> {
  const hpMeta = resolveHardpointStepMeta(preflight, hardpointView);
  return {
    id: 'hardpoints',
    order: 2,
    title: 'Hardpoints',
    required: true,
    status: hpMeta.status,
    summary: hardpointView.summary,
    ...(hpMeta.action_hint !== undefined ? { action_hint: hpMeta.action_hint } : {}),
  };
}

function buildOnboardingSteps(
  permissionsReady: boolean,
  preflight: HardpointPreflightReport,
  hardpointView: HardpointStepView,
): { readonly currentStep: OnboardingStepId | undefined; readonly steps: readonly OnboardingStepSummary[] } {
  const rawSteps: readonly Omit<OnboardingStepSummary, 'step'>[] = [
    buildPermissionsStep(permissionsReady),
    buildHardpointsStep(preflight, hardpointView),
    {
      id: 'connections',
      order: 3,
      title: 'Connections',
      required: false,
      status: 'skipped',
      summary: 'Optional connectors skipped for browser walkthrough.',
    },
    {
      id: 'local_brain',
      order: 4,
      title: 'Local Brain',
      required: false,
      status: 'skipped',
      summary: 'Optional local brain step skipped.',
    },
  ];
  const currentStep =
    rawSteps.find((item) => item.required && item.status !== 'ready')?.id ??
    rawSteps.find((item) => item.status === 'optional_pending')?.id;
  const steps: readonly OnboardingStepSummary[] = rawSteps.map((item) => ({
    ...item,
    step: stepMarkerFor(item.status, item.id, currentStep),
  }));
  return { currentStep, steps };
}

export function buildOnboardingReadinessSummary(
  state: HardpointOnboardingWalkthroughState,
): OnboardingReadinessSummary {
  const preflight = buildPreflightReport(state);
  const hardpointView = buildHardpointStepView(state, preflight);
  const hardpointsReady = !preflight.has_blockers && hardpointView.all_required_ready;
  const allRequiredReady = state.permissionsReady && hardpointsReady;
  const { currentStep, steps } = buildOnboardingSteps(state.permissionsReady, preflight, hardpointView);
  return {
    schema: ONBOARDING_READINESS_SCHEMA,
    app: state.app,
    mode: state.mode,
    all_required_ready: allRequiredReady,
    permissions_ready: state.permissionsReady,
    hardpoints_ready: hardpointsReady,
    restart_required: hardpointView.restart_required,
    relaunch_required: state.relaunchRequired,
    ...(currentStep !== undefined ? { current_step: currentStep } : {}),
    steps,
    hardpoint_preflight: preflight,
    hardpoint_view: hardpointView,
    summary: readinessHeadline(state.app, allRequiredReady, state.permissionsReady, hardpointView.staged_transitions),
  };
}

export function projectWalkthroughToOperationsProps(
  state: HardpointOnboardingWalkthroughState,
  options: HardpointSectionProjectionOptions = {},
): {
  readonly sectionProps: HardpointTransitionSectionProps;
  readonly clientView: HardpointTransitionView;
  readonly slotHealth: Readonly<Record<HardpointSlotKind, HardpointSlotHealthSummary>>;
  readonly slotReadiness: Readonly<Record<HardpointSlotKind, HardpointSlotReadiness>>;
  readonly wireError: HardpointWireError | null;
} {
  const projected = projectHardpointBridge(state.bridge, options);
  const slotReadiness = slotReadinessMap(state);
  return {
    sectionProps: { ...projected.sectionProps, slotReadiness },
    clientView: projected.clientView,
    slotHealth: projected.slotHealth,
    slotReadiness,
    wireError: projected.wireError,
  };
}
