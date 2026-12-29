import type { ReactNode } from 'react';

import type { ConfirmationDecision } from './confirmation';
import { cleanUiText } from './textSanitize';

export type ConfirmationFrameProps = {
  id: string;
  planId?: string | null;
  activePlanId?: string | null;
  expired?: boolean;
  attempt?: number;
  previousError?: string | null;
  title?: string;
  children?: ReactNode;
  className?: string;
  actionsClassName?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmClassName?: string;
  showClose?: boolean;
  role?: 'dialog' | 'alertdialog';
  autoFocusCancel?: boolean;
  labelledBy?: string;
  describedBy?: string;
  onDecision: (decision: ConfirmationDecision, planId?: string) => void;
  onVisualClose?: () => void;
};

function finiteAttempt(attempt: number): number {
  if (typeof attempt !== 'number' || !Number.isFinite(attempt) || attempt < 1) return 1;
  return Math.min(Math.floor(attempt), Number.MAX_SAFE_INTEGER);
}

function isStalePlan(effectivePlanId: string, activePlanId?: string | null): boolean {
  if (activePlanId === undefined) return false;
  const active = cleanUiText(activePlanId, 64);
  return !effectivePlanId || active !== effectivePlanId;
}

type ConfirmationActionsProps = {
  blocked: boolean;
  safeTitle: string;
  safeConfirm: string;
  safeCancel: string;
  confirmClassName?: string;
  autoFocusCancel: boolean;
  showClose: boolean;
  onDecide: (decision: ConfirmationDecision) => void;
  onVisualClose?: () => void;
};

function renderConfirmationActions({
  blocked,
  safeTitle,
  safeConfirm,
  safeCancel,
  confirmClassName,
  autoFocusCancel,
  showClose,
  onDecide,
  onVisualClose,
}: ConfirmationActionsProps) {
  return (
    <>
      <button
        type="button"
        data-action="cancel"
        disabled={blocked}
        aria-label={`${safeCancel}: ${safeTitle}`}
        autoFocus={autoFocusCancel || undefined}
        onClick={() => onDecide('cancel')}
      >
        {safeCancel}
      </button>
      <button
        type="button"
        data-action="confirm"
        className={confirmClassName}
        disabled={blocked}
        aria-label={`${safeConfirm}: ${safeTitle}`}
        onClick={() => onDecide('confirm')}
      >
        {safeConfirm}
      </button>
      {showClose ? (
        <button
          type="button"
          data-action="close"
          aria-label={`Close: ${safeTitle}`}
          onClick={() => onVisualClose?.()}
        >
          Close
        </button>
      ) : null}
    </>
  );
}

function resolveFrameModel(props: ConfirmationFrameProps) {
  const safeId = cleanUiText(props.id, 64);
  const effectivePlanId = props.planId !== undefined ? cleanUiText(props.planId, 64) : safeId;
  const expired = props.expired === true;
  const stale = isStalePlan(effectivePlanId, props.activePlanId);
  return {
    safeId,
    effectivePlanId,
    expired,
    stale,
    blocked: expired || !effectivePlanId || stale,
    safeTitle: cleanUiText(props.title ?? 'Confirm', 120) || 'Confirm',
    safeConfirm: cleanUiText(props.confirmLabel ?? 'Confirm', 48) || 'Confirm',
    safeCancel: cleanUiText(props.cancelLabel ?? 'Cancel', 48) || 'Cancel',
    titleId: cleanUiText(props.labelledBy, 64) || `${safeId || 'confirmation'}-title`,
    safeDescribedBy: props.describedBy ? cleanUiText(props.describedBy, 64) || undefined : undefined,
    safeAttempt: finiteAttempt(props.attempt ?? 1),
    safePreviousError: cleanUiText(props.previousError ?? null, 240),
    safeRole: props.role === 'alertdialog' ? 'alertdialog' : 'dialog',
  } as const;
}

export function ConfirmationFrame(props: ConfirmationFrameProps) {
  const model = resolveFrameModel(props);
  const onDecide = (decision: ConfirmationDecision) => {
    if (!model.blocked && typeof props.onDecision === 'function') {
      props.onDecision(decision, model.effectivePlanId);
    }
  };
  const actions = renderConfirmationActions({
    blocked: model.blocked,
    safeTitle: model.safeTitle,
    safeConfirm: model.safeConfirm,
    safeCancel: model.safeCancel,
    confirmClassName: props.confirmClassName,
    autoFocusCancel: props.autoFocusCancel === true,
    showClose: props.showClose ?? true,
    onDecide,
    onVisualClose: typeof props.onVisualClose === 'function' ? props.onVisualClose : undefined,
  });

  return (
    <section
      className={props.className}
      data-chrome="confirmation"
      data-id={model.safeId}
      data-plan-id={model.effectivePlanId}
      data-expired={model.expired ? 'true' : 'false'}
      data-stale={model.stale ? 'true' : 'false'}
      data-attempt={model.safeAttempt}
      data-previous-error={model.safePreviousError}
      role={model.safeRole}
      aria-modal="true"
      aria-labelledby={model.titleId}
      aria-describedby={model.safeDescribedBy}
    >
      <h2 id={model.titleId}>{model.safeTitle}</h2>
      {props.children}
      {props.actionsClassName ? <div className={props.actionsClassName}>{actions}</div> : actions}
    </section>
  );
}
