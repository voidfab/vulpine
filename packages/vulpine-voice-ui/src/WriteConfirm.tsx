import { useEffect, useRef, useState } from 'react';

import {
  nextWriteStep,
  planWords,
  refusedReceipt,
  WRITE_IDLE,
  writeOpen,
  type WritePlan,
  type WriteReceipt,
  type WriteStep,
} from '@voidfab/vulpine-voice-ui-state';
import { cleanUiText, ownProp } from './textSanitize';

// One confirm step for every write control. A press asks with the plan in words; Keep
// sends nothing; Confirm sends, one write at a time across the page; the answer settles the card with a receipt.
// The view-model is `writeConfirm.ts` in @voidfab/vulpine-voice-ui-state; the GPUI twin is native-kit's `confirm`.

/** A write in flight anywhere on the page: a second Confirm waits for its answer instead of sending. */
let inFlight = 0;

export type WriteSend = () => Promise<WriteReceipt>;

/** The control that asked, so focus goes back to it (this package does not assume a DOM). */
type Focusable = { focus: () => void; isConnected?: boolean };

function focused(): Focusable | null {
  try {
    const doc: unknown = Reflect.get(globalThis, 'document');
    if (typeof doc !== 'object' || doc === null || !('activeElement' in doc)) return null;
    const el: unknown = doc.activeElement;
    if (typeof el !== 'object' || el === null || !('focus' in el)) return null;
    const focusFn: unknown = Reflect.get(el, 'focus');
    if (typeof focusFn !== 'function') return null;
    return {
      focus() {
        Reflect.apply(focusFn, el, []);
      },
      get isConnected() {
        const connected: unknown = 'isConnected' in el ? Reflect.get(el, 'isConnected') : undefined;
        return typeof connected === 'boolean' ? connected : undefined;
      },
    };
  } catch {
    // REASON: Detached or cross-origin DOM getters must never break write confirmation.
    return null;
  }
}

export type WriteConfirmControl = {
  step: WriteStep;
  /** Whether a control may ask now (false while a write is in flight). */
  open: boolean;
  /** Show the plan; nothing is sent. */
  ask: (plan: WritePlan, send: WriteSend) => void;
  /** Drop the plan; nothing is sent. Optional `planId` fails closed on mismatch. */
  keep: (planId?: string) => void;
  /** Send the plan asked for, then show the gateway's receipt. Optional `planId` fails closed on mismatch. */
  confirm: (planId?: string) => void;
};

export type WriteConfirmController = {
  getStep: () => WriteStep;
  ask: (plan: WritePlan, send: WriteSend) => void;
  keep: (planId?: string) => void;
  confirm: (planId?: string) => void;
  dispose: () => void;
};

/** The words a Confirm says while another write is still in flight. */
export const ANOTHER_WRITE = 'another change is being sent; wait for its answer';

function isPlainReceipt(value: unknown): value is WriteReceipt {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function runFlight(thunk: WriteSend, onSettled: (receipt: WriteReceipt) => void): void {
  if (inFlight > 0) {
    onSettled({ ok: false, words: `Not sent: ${ANOTHER_WRITE}.` });
    return;
  }
  inFlight += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    inFlight = Math.max(0, inFlight - 1);
  };
  Promise.resolve()
    .then(thunk)
    .then(
      (receipt) => {
        release();
        onSettled(isPlainReceipt(receipt) ? receipt : refusedReceipt('invalid receipt'));
      },
      (cause: unknown) => {
        release();
        onSettled(refusedReceipt(cause));
      },
    );
}

export function createWriteConfirmController(
  onStep?: (step: WriteStep) => void,
): WriteConfirmController {
  let step: WriteStep = WRITE_IDLE;
  let pendingSend: WriteSend | null = null;
  let trigger: Focusable | null = null;
  let live = true;

  const commit = (next: WriteStep) => {
    step = next;
    if (live && typeof onStep === 'function') onStep(next);
  };

  const refocus = () => {
    const el = trigger;
    trigger = null;
    if (!el) return;
    try {
      if (el.isConnected !== false) el.focus();
    } catch {
      // REASON: Focus restoration is best-effort and must never throw on detached/hostile elements.
    }
  };

  const ask = (plan: WritePlan, thunk: WriteSend) => {
    if (!live || !writeOpen(step) || typeof thunk !== 'function') return;
    const next = nextWriteStep(step, { kind: 'ask', plan });
    if (next === step || next.kind !== 'asking') return;
    pendingSend = thunk;
    trigger = focused();
    commit(next);
  };

  const keep = (planId?: string) => {
    if (!live) return;
    const next = nextWriteStep(step, { kind: 'keep', planId });
    if (next === step) return;
    pendingSend = null;
    commit(next);
    refocus();
  };

  const confirm = (planId?: string) => {
    if (!live) return;
    const thunk = pendingSend;
    if (!thunk || step.kind !== 'asking') return;
    const targetId = step.plan.id;
    const next = nextWriteStep(step, { kind: 'confirm', planId });
    if (next === step || next.kind !== 'sending') return;
    pendingSend = null;
    commit(next);
    if (!live) return;
    runFlight(thunk, (receipt) => {
      if (!live) return;
      const settled = nextWriteStep(step, { kind: 'settle', receipt, planId: targetId });
      if (settled === step) return;
      commit(settled);
      refocus();
    });
  };

  return {
    getStep: () => step,
    ask,
    keep,
    confirm,
    dispose: () => {
      live = false;
      pendingSend = null;
      trigger = null;
    },
  };
}

export function useWriteConfirm(): WriteConfirmControl {
  const [step, setStep] = useState<WriteStep>(WRITE_IDLE);
  const controllerRef = useRef<WriteConfirmController | null>(null);
  const actionsRef = useRef<Pick<WriteConfirmControl, 'ask' | 'keep' | 'confirm'> | null>(null);
  controllerRef.current ??= createWriteConfirmController(setStep);
  actionsRef.current ??= {
    ask: (plan, send) => controllerRef.current?.ask(plan, send),
    keep: (planId) => controllerRef.current?.keep(planId),
    confirm: (planId) => controllerRef.current?.confirm(planId),
  };
  useEffect(() => {
    const existing = controllerRef.current;
    const ctrl = existing ?? createWriteConfirmController(setStep);
    if (!existing) {
      controllerRef.current = ctrl;
      setStep(WRITE_IDLE);
    }
    return () => {
      ctrl.dispose();
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
    };
  }, []);
  const { ask, keep, confirm } = actionsRef.current;
  return { step, open: writeOpen(step), ask, keep, confirm };
}

export type WriteConfirmClasses = {
  card?: string;
  words?: string;
  actions?: string;
  confirm?: string;
  keep?: string;
  receipt?: string;
  refused?: string;
};

export type WriteConfirmProps = {
  control: WriteConfirmControl;
  classes?: WriteConfirmClasses;
  /** Draw the card (and its receipt) only for a plan whose id this returns true for (two places may share one
   * control). */
  owns?: (planId: string) => boolean;
};

function ownClassName(classes: WriteConfirmClasses, key: keyof WriteConfirmClasses): string | undefined {
  const raw = ownProp(classes, key);
  return typeof raw === 'string' ? raw : undefined;
}

function WriteReceiptView({
  receipt,
  classes,
  owns,
}: {
  receipt: unknown;
  classes: WriteConfirmClasses;
  owns?: (planId: string) => boolean;
}) {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return null;
  const ownsFn = typeof owns === 'function' ? owns : undefined;
  const rawPlanId = ownProp(receipt, 'planId');
  const receiptPlanId = rawPlanId ? cleanUiText(rawPlanId, 64) : '';
  if (ownsFn && receiptPlanId && !ownsFn(receiptPlanId)) return null;
  const ok = ownProp(receipt, 'ok') === true;
  const receiptWords = cleanUiText(ownProp(receipt, 'words'), 300) || (ok ? 'Done.' : 'Not done.');
  const receiptClass = ownClassName(classes, 'receipt');
  const refusedClass = ownClassName(classes, 'refused');
  return (
    <p
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-chrome="write-receipt"
      data-testid="write-receipt"
      data-ok={ok ? 'true' : 'false'}
      className={ok ? receiptClass : (refusedClass ?? receiptClass)}
    >
      {receiptWords}
    </p>
  );
}

/** The card: the plan in words with Confirm / Keep while asked or sending, then the receipt. */
export function WriteConfirm({ control, classes = {}, owns }: WriteConfirmProps) {
  const step = ownProp(control, 'step');
  const kind = ownProp(step, 'kind');
  if (kind === 'idle') {
    return <WriteReceiptView receipt={ownProp(step, 'receipt')} classes={classes} owns={owns} />;
  }
  if (kind !== 'asking' && kind !== 'sending') return null;
  const ownsFn = typeof owns === 'function' ? owns : undefined;
  const plan = ownProp(step, 'plan');
  const planId = cleanUiText(ownProp(plan, 'id'), 64);
  if (!planId || (ownsFn && !ownsFn(planId))) return null;
  const rawConfirm = ownProp(control, 'confirm');
  const rawKeep = ownProp(control, 'keep');
  const title = cleanUiText(ownProp(plan, 'title'), 120) || 'Confirm change';
  const confirmLabel = cleanUiText(ownProp(plan, 'confirmLabel'), 48) || 'Confirm';
  const rawWords = ownProp(plan, 'words');
  const sending = kind === 'sending';
  return (
    <div
      role="group"
      aria-label={title}
      aria-busy={sending || undefined}
      data-chrome="write-confirm"
      data-plan-id={planId}
      data-testid={`write-confirm-${planId}`}
      data-step={kind}
      className={ownClassName(classes, 'card')}
    >
      <p className={ownClassName(classes, 'words')}>{planWords(typeof rawWords === 'string' ? rawWords : '')}</p>
      <div className={ownClassName(classes, 'actions')}>
        <button
          type="button"
          data-testid="write-confirm-send"
          disabled={sending}
          aria-label={sending ? `Sending ${title}` : `${confirmLabel}: ${title}`}
          className={ownClassName(classes, 'confirm')}
          onClick={() => {
            if (typeof rawConfirm === 'function') Reflect.apply(rawConfirm, control, [planId]);
          }}
        >
          {sending ? 'Sending…' : confirmLabel}
        </button>
        <button
          type="button"
          data-testid="write-confirm-keep"
          disabled={sending}
          aria-label={`Keep without changing: ${title}`}
          className={ownClassName(classes, 'keep')}
          onClick={() => {
            if (typeof rawKeep === 'function') Reflect.apply(rawKeep, control, [planId]);
          }}
        >
          Keep
        </button>
      </div>
    </div>
  );
}
