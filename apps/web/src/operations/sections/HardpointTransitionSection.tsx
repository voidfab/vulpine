import { useState, type FormEvent } from 'react';
import { cleanDisplayText } from '../../displaySanitize';
import type {
  HardpointAdvisorAction,
  HardpointSlotHealthOptions,
  HardpointSlotHealthSummary,
} from '@voidfab/vulpine-voice-client';
import {
  HARDPOINT_SLOTS,
  PHASE_LABELS,
  PHASE_TONES,
  PIN_STATUS_LABELS,
  SLOT_META,
  applyHardpointOutcome,
  attachedModelFor,
  buildOnboardingHardpointSteps,
  canRollbackSlot,
  cancelHardpointTransition,
  confirmHardpointTransition,
  confirmPhraseMatches,
  createHardpointTransitionState,
  isModelSelectable,
  modelBadge,
  openHardpointSlot,
  phaseSummaryLine,
  previewHardpointTransition,
  requestHardpointConfirm,
  requestHardpointRollback,
  rollbackTargetFor,
  selectHardpointCandidate,
  summarizeHardpointSlotsHealth,
  type HardpointModelOption,
  type HardpointSlotInventory,
  type HardpointSlotKind,
  type HardpointSlotReadiness,
  type HardpointTone,
  type HardpointTransitionOutcome,
  type HardpointTransitionPreview,
  type HardpointTransitionState,
} from './hardpointTransitionModel';

const ADVISOR_ACTION_TONES: Readonly<Record<HardpointAdvisorAction, HardpointTone>> = {
  stay: 'ok',
  retry: 'pending',
  rollback: 'warn',
  inspect: 'bad',
};

export interface HardpointTransitionSectionProps {
  readonly state?: HardpointTransitionState;
  readonly initialSlots?: readonly HardpointSlotInventory[];
  readonly initialSlot?: HardpointSlotKind | null;
  readonly mode?: 'operations' | 'onboarding';
  readonly slotReadiness?: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotReadiness>>>;
  readonly slotHealth?: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotHealthSummary>>>;
  readonly slotHealthOptions?: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotHealthOptions>>>;
  readonly onStateChange?: (next: HardpointTransitionState) => void;
  readonly onApplyTransition?: (
    preview: HardpointTransitionPreview,
  ) => HardpointTransitionOutcome | Promise<HardpointTransitionOutcome> | void;
}

function OnboardingProgressStrip({
  state,
  slotReadiness,
}: {
  readonly state: HardpointTransitionState;
  readonly slotReadiness?: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotReadiness>>>;
}) {
  const steps = buildOnboardingHardpointSteps(state);
  const readyCount = steps.filter((step) => step.ready).length;
  return (
    <div className="hardpointOnboarding" data-hardpoint-onboarding="true">
      <p className="operationsHint" data-line="onboarding-progress">
        Hardpoint setup: {readyCount} of {steps.length} slots attached.
      </p>
      <ol className="operationsGrid" aria-label="Hardpoint onboarding steps">
        {steps.map((step) => {
          const readiness = slotReadiness?.[step.slot];
          const isReady = readiness ? readiness === 'attached' || readiness === 'staged' : step.ready;
          return (
            <li
              key={step.slot}
              data-step={step.slot}
              data-ready={isReady ? 'true' : 'false'}
              data-readiness={readiness}
            >
              <strong>{cleanDisplayText(step.label)}</strong>
              <span>{readiness ? `${cleanDisplayText(step.statusText)} (${cleanDisplayText(readiness)})` : cleanDisplayText(step.statusText)}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function cleanOptionalText(value: string | null | undefined): string {
  return value ? cleanDisplayText(value) : '';
}

function SlotSelectorTile({
  slot,
  state,
  health,
  locked,
  onSelectSlot,
}: {
  readonly slot: HardpointSlotKind;
  readonly state: HardpointTransitionState;
  readonly health: HardpointSlotHealthSummary;
  readonly locked: boolean;
  readonly onSelectSlot: (slot: HardpointSlotKind) => void;
}) {
  const meta = SLOT_META[slot];
  const attached = cleanOptionalText(attachedModelFor(state, slot)) || 'unassigned';
  const healthBadgeLabel = cleanDisplayText(health.statusBadge.label);
  const isSelected = state.activeSlot === slot;
  const isSlotLocked = state.lockedSlot === slot;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={isSelected}
      className={isSelected ? 'armed' : ''}
      data-slot={slot}
      data-health-status={health.status}
      data-flapping={health.flapping ? 'true' : undefined}
      data-locked={isSlotLocked ? 'true' : undefined}
      disabled={locked}
      onClick={() => onSelectSlot(slot)}
    >
      <b>{meta.label}</b>
      <span>{attached}</span>
      <span>{isSlotLocked ? 'locked: transitioning' : meta.takesEffect}</span>
      <span className="hardpointSlotBadges">
        <span
          className="optionBadge"
          data-health-badge={slot}
          data-health-status={health.status}
          data-state={health.statusBadge.tone}
          aria-label={`${meta.label} health: ${healthBadgeLabel}`}
        >
          {healthBadgeLabel}
        </span>
        {health.flapping && (
          <span
            className="optionBadge"
            data-flap-badge={slot}
            data-state="bad"
            aria-label={`${meta.label} flapping warning`}
          >
            flapping
          </span>
        )}
      </span>
    </button>
  );
}

function SlotSelectorGrid({
  state,
  slotHealth,
  onSelectSlot,
}: {
  readonly state: HardpointTransitionState;
  readonly slotHealth: Readonly<Record<HardpointSlotKind, HardpointSlotHealthSummary>>;
  readonly onSelectSlot: (slot: HardpointSlotKind) => void;
}) {
  const locked = state.lockedSlot !== null;
  return (
    <div className="frameTiles" role="radiogroup" aria-label="Hardpoint slots" data-hardpoint-slots="true">
      {HARDPOINT_SLOTS.map((slot) => (
        <SlotSelectorTile
          key={slot}
          slot={slot}
          state={state}
          health={slotHealth[slot]}
          locked={locked}
          onSelectSlot={onSelectSlot}
        />
      ))}
    </div>
  );
}

function candidateButtonLabel(option: HardpointModelOption, isPicked: boolean): string {
  if (option.isAttached) return 'attached';
  return isPicked ? 'selected' : 'select';
}

function CandidateRow({
  option,
  selectedId,
  locked,
  onPick,
}: {
  readonly option: HardpointModelOption;
  readonly selectedId: string | null;
  readonly locked: boolean;
  readonly onPick: (modelId: string) => void;
}) {
  const badge = modelBadge(option, selectedId);
  const selectable = isModelSelectable(option) && !locked;
  const isPicked = selectedId === option.modelId;
  const modelId = cleanDisplayText(option.modelId);
  const provider = cleanDisplayText(option.provider);
  const runtime = cleanDisplayText(option.runtime);
  const footprintSummary = cleanDisplayText(option.footprintSummary);
  const incompatibilityReason = cleanOptionalText(option.incompatibilityReason);
  return (
    <div data-candidate={modelId} data-pin={option.pinStatus} data-compatible={option.compatible ? 'true' : 'false'}>
      <dt>{modelId}</dt>
      <dd>
        <span>{provider} / {runtime} · {footprintSummary}</span>
        {' '}
        <span className="optionBadge" data-state={badge.tone}>{cleanDisplayText(badge.text)}</span>
        {incompatibilityReason && (
          <span className="operationsHint" data-tone="blocked"> ({incompatibilityReason})</span>
        )}
        {' '}
        <button
          type="button"
          className={isPicked ? 'armed' : ''}
          disabled={!selectable}
          aria-pressed={isPicked}
          onClick={() => onPick(option.modelId)}
        >
          {candidateButtonLabel(option, isPicked)}
        </button>
      </dd>
    </div>
  );
}

function CandidatePicker({
  state,
  onPick,
  onPreview,
}: {
  readonly state: HardpointTransitionState;
  readonly onPick: (modelId: string) => void;
  readonly onPreview: () => void;
}) {
  if (!state.activeSlot) return null;
  const options = state.inventory[state.activeSlot];
  const locked = state.lockedSlot !== null;
  const canPreview = !locked && state.selectedModelId !== null && (state.phase === 'selecting_model' || state.phase === 'failed');
  return (
    <div data-hardpoint-candidates={state.activeSlot}>
      <p className="operationsHint">
        Slot <code>{state.activeSlot}</code> ({SLOT_META[state.activeSlot].label}) — {SLOT_META[state.activeSlot].takesEffect}.
      </p>
      <dl className="operationsGrid">
        {options.map((opt) => (
          <CandidateRow
            key={opt.modelId}
            option={opt}
            selectedId={state.selectedModelId}
            locked={locked}
            onPick={onPick}
          />
        ))}
      </dl>
      <div className="operationsActions">
        <button type="button" data-action="preview" disabled={!canPreview} onClick={onPreview}>
          preview transition
        </button>
      </div>
    </div>
  );
}

function ConfirmTransitionForm({
  preview,
  confirmDraft,
  locked,
  onConfirmDraftChange,
  onApply,
  onCancel,
}: {
  readonly preview: HardpointTransitionPreview;
  readonly confirmDraft: string;
  readonly locked: boolean;
  readonly onConfirmDraftChange: (value: string) => void;
  readonly onApply: () => void;
  readonly onCancel: () => void;
}) {
  const phraseValid = confirmPhraseMatches(preview, confirmDraft);
  const cleanConfirmPhrase = cleanDisplayText(preview.confirmPhrase);
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!locked) onApply();
  };
  return (
    <form className="opsModel" onSubmit={handleSubmit}>
      <label htmlFor="hardpoint-confirm-phrase">
        <span>Type <code>{cleanConfirmPhrase}</code> to apply</span>
      </label>
      <input
        id="hardpoint-confirm-phrase"
        type="text"
        value={confirmDraft}
        placeholder={cleanConfirmPhrase}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="none"
        disabled={locked}
        onChange={(event) => onConfirmDraftChange(event.target.value)}
      />
      <div className="operationsActions">
        <button type="submit" data-action="apply" disabled={locked || !phraseValid}>
          {preview.isRollback ? 'apply rollback' : 'apply transition'}
        </button>
        <button type="button" data-action="cancel" disabled={locked} onClick={onCancel}>
          cancel
        </button>
      </div>
    </form>
  );
}

function TransitionPreviewCard({
  state,
  confirmDraft,
  onConfirmDraftChange,
  onRequestConfirm,
  onApply,
  onCancel,
}: {
  readonly state: HardpointTransitionState;
  readonly confirmDraft: string;
  readonly onConfirmDraftChange: (value: string) => void;
  readonly onRequestConfirm: () => void;
  readonly onApply: () => void;
  readonly onCancel: () => void;
}) {
  const preview = state.preview;
  if (!preview) return null;
  const locked = state.lockedSlot !== null;
  const cleanWarnings = preview.warnings.map(cleanDisplayText).filter(Boolean);
  return (
    <div className="hardpointPreviewCard" data-hardpoint-preview="true" data-risk={preview.risk}>
      <h4>Dry-run transition preview</h4>
      <p className="operationsHint">
        Risk: <span className="optionBadge" data-state={preview.risk === 'elevated' ? 'warn' : 'ok'}>{preview.risk}</span>
        {' · '}Pin: <span className="optionBadge" data-state={preview.pinCheckPassed ? 'ok' : 'warn'}>{PIN_STATUS_LABELS[preview.pinStatus]}</span>
      </p>
      <ul data-preview-diff="true">
        {preview.diffLines.map((line) => (
          <li key={line}><code>{cleanDisplayText(line)}</code></li>
        ))}
      </ul>
      {cleanWarnings.length > 0 && (
        <ul data-preview-warnings="true">
          {cleanWarnings.map((warning) => (
            <li key={warning} className="operationsHint" data-tone="blocked">{warning}</li>
          ))}
        </ul>
      )}
      {state.phase === 'previewing' && (
        <div className="operationsActions">
          <button type="button" data-action="request-confirm" disabled={locked} onClick={onRequestConfirm}>
            continue to confirm
          </button>
          <button type="button" data-action="cancel" disabled={locked} onClick={onCancel}>
            cancel
          </button>
        </div>
      )}
      {state.phase === 'confirm_pending' && (
        <ConfirmTransitionForm
          preview={preview}
          confirmDraft={confirmDraft}
          locked={locked}
          onConfirmDraftChange={onConfirmDraftChange}
          onApply={onApply}
          onCancel={onCancel}
        />
      )}
    </div>
  );
}

function PhaseBannerNotices({ state }: { readonly state: HardpointTransitionState }) {
  const cleanAutoRollback = cleanOptionalText(state.autoRolledBackReason);
  const cleanNotice = cleanOptionalText(state.lastNotice);
  const cleanErrorDetail = cleanOptionalText(state.lastError?.detail);
  const probeSuffix = state.lastProbeMs !== null ? ` (probe ${state.lastProbeMs} ms)` : '';
  return (
    <>
      {cleanAutoRollback && (
        <p className="operationsHint" data-line="auto-rollback" data-tone="blocked">
          Auto-rollback triggered: {cleanAutoRollback}
        </p>
      )}
      {cleanNotice && (
        <p className="operationsHint" data-line="transition-notice">
          {cleanNotice}
          {probeSuffix}
        </p>
      )}
      {state.lastError && cleanErrorDetail && (
        <p className="operationsHint" data-line="transition-error" data-tone="blocked" data-error-code={cleanDisplayText(state.lastError.code)}>
          {cleanErrorDetail}
        </p>
      )}
    </>
  );
}

function PhaseBannerActions({
  state,
  onRollback,
  onCancel,
}: {
  readonly state: HardpointTransitionState;
  readonly onRollback: () => void;
  readonly onCancel: () => void;
}) {
  const rollbackReady = canRollbackSlot(state, state.activeSlot);
  const cleanRollbackTarget = cleanOptionalText(state.activeSlot ? rollbackTargetFor(state, state.activeSlot) : null);
  const locked = state.lockedSlot !== null;
  return (
    <div className="operationsActions">
      {rollbackReady && cleanRollbackTarget && (
        <button type="button" data-action="rollback" disabled={locked} onClick={onRollback}>
          rollback to {cleanRollbackTarget}
        </button>
      )}
      {state.phase !== 'idle' && !state.preview && (
        <button type="button" data-action="cancel" disabled={locked} onClick={onCancel}>
          reset
        </button>
      )}
    </div>
  );
}

function PhaseStatusBanner({
  state,
  onRollback,
  onCancel,
}: {
  readonly state: HardpointTransitionState;
  readonly onRollback: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <div className="hardpointPhaseBanner" role="status" aria-live="polite" data-phase={state.phase}>
      <p>
        <span className="optionBadge" data-state={PHASE_TONES[state.phase]}>
          {PHASE_LABELS[state.phase]}
        </span>
        {' '}
        <span data-line="phase-summary">{cleanDisplayText(phaseSummaryLine(state))}</span>
      </p>
      <PhaseBannerNotices state={state} />
      <PhaseBannerActions state={state} onRollback={onRollback} onCancel={onCancel} />
    </div>
  );
}

function GlobalFlapCallout({
  slotHealth,
}: {
  readonly slotHealth: Readonly<Record<HardpointSlotKind, HardpointSlotHealthSummary>>;
}) {
  const flappingSlots = HARDPOINT_SLOTS.map((slot) => slotHealth[slot]).filter((summary) => summary.flapping);
  if (flappingSlots.length === 0) return null;
  const labels = flappingSlots.map((item) => cleanDisplayText(item.slotLabel)).filter(Boolean).join(', ');
  return (
    <div className="hardpointFlapCallout" role="alert" data-flap-warning="true">
      <strong>Flap warning:</strong> Repeated transition failures detected on {labels}. Select a slot to inspect receipts before switching.
    </div>
  );
}

function SlotFlapCallout({
  health,
  slotLabel,
}: {
  readonly health: HardpointSlotHealthSummary;
  readonly slotLabel: string;
}) {
  if (!health.flapping) return null;
  return (
    <div
      className="hardpointFlapCallout"
      role="alert"
      data-flap-warning="true"
      data-flap-failures={health.recentFailureCount}
      data-flap-rollbacks={health.recentRollbackCount}
    >
      <strong>Flap warning:</strong> Repeated failures or auto-rollbacks detected for {slotLabel} (
      {health.recentFailureCount} failure(s), {health.recentRollbackCount} auto-rollback(s) in last{' '}
      {health.recentReceiptCount} receipt(s)). Pause transitions and inspect logs.
    </div>
  );
}

function canShowRetryCta(health: HardpointSlotHealthSummary, state: HardpointTransitionState): boolean {
  if (health.recommendedAction !== 'retry' || state.lockedSlot !== null || state.selectedModelId === null) {
    return false;
  }
  return state.phase === 'failed' || state.phase === 'selecting_model';
}

function AdvisorActions({
  health,
  state,
  onRollback,
  onRetry,
}: {
  readonly health: HardpointSlotHealthSummary;
  readonly state: HardpointTransitionState;
  readonly onRollback: () => void;
  readonly onRetry: () => void;
}) {
  const showRollbackCta = health.recommendedAction === 'rollback' && health.rollbackAvailable && state.lockedSlot === null;
  const showRetryCta = canShowRetryCta(health, state);
  if (!showRollbackCta && !showRetryCta) return null;
  const rollbackTargetId = cleanOptionalText(health.rollbackTargetModelId);
  return (
    <div className="operationsActions" data-advisor-actions="true">
      {showRollbackCta && (
        <button type="button" data-advisor-cta="rollback" onClick={onRollback}>
          {rollbackTargetId ? `prepare rollback to ${rollbackTargetId}` : 'prepare rollback'}
        </button>
      )}
      {showRetryCta && (
        <button type="button" data-advisor-cta="retry" onClick={onRetry}>
          preview retry
        </button>
      )}
    </div>
  );
}

function AdvisorInspectDetails({
  health,
  cleanReasons,
}: {
  readonly health: HardpointSlotHealthSummary;
  readonly cleanReasons: readonly string[];
}) {
  if (health.status === 'healthy' && cleanReasons.length === 0 && health.recentReceiptCount === 0) return null;
  const summaryHeading = health.recommendedAction === 'inspect' ? 'Inspect health details' : 'Health details';
  return (
    <details className="hardpointInspectDetails" data-advisor-inspect="true">
      <summary>
        {summaryHeading} ({cleanReasons.length} finding(s), {health.recentReceiptCount} receipt(s))
      </summary>
      {cleanReasons.length > 0 && (
        <ul className="hardpointHealthReasons" data-health-reasons="true" aria-label="Health findings">
          {cleanReasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      <p className="operationsHint" data-line="advisor-metrics">
        Recent receipts: {health.recentReceiptCount} · failures: {health.recentFailureCount} · auto-rollbacks:{' '}
        {health.recentRollbackCount} · consecutive failures: {health.consecutiveFailureCount}
      </p>
    </details>
  );
}

function SlotHealthAdvisor({
  state,
  slotHealth,
  onRollback,
  onRetry,
}: {
  readonly state: HardpointTransitionState;
  readonly slotHealth: Readonly<Record<HardpointSlotKind, HardpointSlotHealthSummary>>;
  readonly onRollback: () => void;
  readonly onRetry: () => void;
}) {
  if (!state.activeSlot) return <GlobalFlapCallout slotHealth={slotHealth} />;
  const health = slotHealth[state.activeSlot];
  const slotLabel = cleanDisplayText(health.slotLabel);
  const badgeLabel = cleanDisplayText(health.statusBadge.label);
  const advice = cleanDisplayText(health.advice);
  const cleanReasons = health.reasons.map(cleanDisplayText).filter(Boolean);
  return (
    <div
      className="hardpointHealthAdvisor"
      role="region"
      aria-label={`${slotLabel} health and rollback advisor`}
      data-hardpoint-advisor={state.activeSlot}
      data-health-status={health.status}
      data-recommended-action={health.recommendedAction}
      data-flapping={health.flapping ? 'true' : 'false'}
    >
      <p className="hardpointHealthMeta">
        <span
          className="optionBadge"
          data-advisor-status={health.status}
          data-state={health.statusBadge.tone}
          aria-label={`Slot health: ${badgeLabel}`}
        >
          {badgeLabel}
        </span>
        <span
          className="optionBadge"
          data-advisor-action={health.recommendedAction}
          data-state={ADVISOR_ACTION_TONES[health.recommendedAction]}
          aria-label={`Recommended action: ${health.recommendedAction}`}
        >
          next: {health.recommendedAction}
        </span>
        <span className="operationsHint" data-line="advisor-advice">
          {advice}
        </span>
      </p>
      <SlotFlapCallout health={health} slotLabel={slotLabel} />
      <AdvisorActions health={health} state={state} onRollback={onRollback} onRetry={onRetry} />
      <AdvisorInspectDetails health={health} cleanReasons={cleanReasons} />
    </div>
  );
}

function resolveSlotHealthMap(
  state: HardpointTransitionState,
  overrides: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotHealthSummary>>> | undefined,
  options: Readonly<Partial<Record<HardpointSlotKind, HardpointSlotHealthOptions>>> | undefined,
): Readonly<Record<HardpointSlotKind, HardpointSlotHealthSummary>> {
  const derived = summarizeHardpointSlotsHealth(state, options);
  if (!overrides) return derived;
  const pick = (slot: HardpointSlotKind) => overrides[slot] ?? derived[slot];
  return Object.freeze({
    stt: pick('stt'),
    tts: pick('tts'),
    brain: pick('brain'),
    decision: pick('decision'),
    wake: pick('wake'),
    vision: pick('vision'),
  });
}

export function HardpointTransitionSection({
  state: controlledState,
  initialSlots = [],
  initialSlot = null,
  mode = 'operations',
  slotReadiness,
  slotHealth: slotHealthOverrides,
  slotHealthOptions,
  onStateChange,
  onApplyTransition,
}: HardpointTransitionSectionProps) {
  const [internalState, setInternalState] = useState<HardpointTransitionState>(() =>
    createHardpointTransitionState(initialSlots, initialSlot),
  );
  const [confirmDraft, setConfirmDraft] = useState('');
  const state = controlledState ?? internalState;
  const slotHealth = resolveSlotHealthMap(state, slotHealthOverrides, slotHealthOptions);

  const commitState = (next: HardpointTransitionState) => {
    if (controlledState === undefined) setInternalState(next);
    onStateChange?.(next);
  };

  const handleSelectSlot = (slot: HardpointSlotKind) => {
    setConfirmDraft('');
    commitState(openHardpointSlot(state, slot).state);
  };

  const handlePickCandidate = (modelId: string) => {
    setConfirmDraft('');
    commitState(selectHardpointCandidate(state, modelId).state);
  };

  const handlePreview = () => {
    setConfirmDraft('');
    commitState(previewHardpointTransition(state).state);
  };

  const handleRequestConfirm = () => {
    commitState(requestHardpointConfirm(state).state);
  };

  const handleApply = () => {
    const result = confirmHardpointTransition(state, confirmDraft);
    commitState(result.state);
    if (!result.ok || !onApplyTransition) return;
    setConfirmDraft('');
    const maybeOutcome = onApplyTransition(result.value);
    if (!maybeOutcome) return;
    void Promise.resolve(maybeOutcome).then(
      (outcome) => commitState(applyHardpointOutcome(result.state, outcome).state),
      (err: unknown) => {
        const reason = err instanceof Error ? err.message : 'transition executor failed';
        commitState(applyHardpointOutcome(result.state, { kind: 'failed', reason }).state);
      },
    );
  };

  const handleRollback = () => {
    setConfirmDraft('');
    commitState(requestHardpointRollback(state).state);
  };

  const handleCancel = () => {
    setConfirmDraft('');
    commitState(cancelHardpointTransition(state).state);
  };

  return (
    <section
      className="operationsSection vigilOptions"
      data-options="hardpoint-transition"
      data-mode={mode}
      data-phase={state.phase}
    >
      <h3>{mode === 'onboarding' ? 'Hardpoint Setup' : 'Hardpoint Model Transition'}</h3>
      {mode === 'onboarding' && <OnboardingProgressStrip state={state} slotReadiness={slotReadiness} />}
      <PhaseStatusBanner state={state} onRollback={handleRollback} onCancel={handleCancel} />
      <SlotHealthAdvisor
        state={state}
        slotHealth={slotHealth}
        onRollback={handleRollback}
        onRetry={handlePreview}
      />
      <SlotSelectorGrid state={state} slotHealth={slotHealth} onSelectSlot={handleSelectSlot} />
      <CandidatePicker state={state} onPick={handlePickCandidate} onPreview={handlePreview} />
      <TransitionPreviewCard
        state={state}
        confirmDraft={confirmDraft}
        onConfirmDraftChange={setConfirmDraft}
        onRequestConfirm={handleRequestConfirm}
        onApply={handleApply}
        onCancel={handleCancel}
      />
    </section>
  );
}
