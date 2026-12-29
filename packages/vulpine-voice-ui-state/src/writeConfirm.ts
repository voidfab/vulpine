/**
 * The confirm step a write control goes through, as a plain state machine. A press
 * asks (the plan in words); Keep drops the plan and sends nothing; Confirm sends it, one write at a time; the answer
 * settles the card with a receipt in words. Nothing here sends: the caller's `send` does, after `confirm` returned
 * the plan. The React card is `WriteConfirm` in `@voidfab/vulpine-voice-ui`; the GPUI card is native-kit's `confirm`.
 */

import { isPlainObj, ownField } from './panels/format';
import { cleanBounded, stripControls } from './sanitizeText';

const MAX_PLAN_ID = 64;
const MAX_PLAN_TITLE = 120;
const MAX_PLAN_BODY = 360;
const MAX_CONFIRM_LABEL = 48;
const MAX_RECEIPT_WORDS = 300;

/** What a write will do, said before it is sent. */
export type WritePlan = {
  /** A stable id for the card's test ids (`write-confirm-<id>`). */
  id: string;
  /** The card's heading: the change, short ("Advance pipeline bake-4"). */
  title: string;
  /** The plan in words: what will change, and that nothing is sent until Confirm. */
  words: string;
  /** The Confirm button's words ("Confirm advance"). */
  confirmLabel: string;
};

/** The gateway's answer as the card says it (`planId`: the plan it answers, set when it settles). */
export type WriteReceipt = { ok: boolean; words: string; planId?: string };

/** Where the card is: nothing asked, a plan waiting on Confirm / Keep, or a write in flight. */
export type WriteStep =
  | { kind: 'idle'; receipt: WriteReceipt | null }
  | { kind: 'asking'; plan: WritePlan }
  | { kind: 'sending'; plan: WritePlan };

export type WriteEvent =
  | { kind: 'ask'; plan: WritePlan }
  | { kind: 'keep'; planId?: string }
  | { kind: 'confirm'; planId?: string }
  | { kind: 'settle'; receipt: WriteReceipt; planId?: string };

export const WRITE_IDLE: WriteStep = { kind: 'idle', receipt: null };

/** The words every plan ends with: a press alone changes nothing. */
export const NOTHING_SENT_YET = 'Nothing is sent until you confirm.';

function sanitizePlan(plan: unknown): WritePlan | null {
  if (!isPlainObj(plan)) return null;
  const id = cleanBounded(ownField(plan, 'id'), MAX_PLAN_ID);
  if (!id) return null;
  return {
    id,
    title: cleanBounded(ownField(plan, 'title'), MAX_PLAN_TITLE) || 'Confirm change',
    words: cleanBounded(ownField(plan, 'words'), MAX_PLAN_BODY),
    confirmLabel: cleanBounded(ownField(plan, 'confirmLabel'), MAX_CONFIRM_LABEL) || 'Confirm',
  };
}

function planIdMatches(activeId: unknown, eventPlanId: unknown): boolean {
  if (typeof activeId !== 'string' || !activeId) return false;
  if (eventPlanId === undefined) return true;
  return typeof eventPlanId === 'string' && eventPlanId === activeId;
}

function sanitizeReceipt(receipt: object, planId: string): WriteReceipt {
  const ok = ownField(receipt, 'ok') === true;
  const words = cleanBounded(ownField(receipt, 'words'), MAX_RECEIPT_WORDS) || (ok ? 'Done.' : 'Not done.');
  return { ok, words, planId };
}

/**
 * The next step. A second ask while a write is in flight is refused (one write at a time); a confirm or keep with
 * nothing asked, a settle with nothing sent, and any stale or mismatched planId change nothing.
 */
export function nextWriteStep(step: WriteStep, event: WriteEvent): WriteStep {
  if (!isPlainObj(step) || !isPlainObj(event)) return step;
  const stepKind = ownField(step, 'kind');
  const eventKind = ownField(event, 'kind');
  const stepPlan = ownField(step, 'plan');
  const activeId = isPlainObj(stepPlan) ? ownField(stepPlan, 'id') : undefined;
  switch (eventKind) {
    case 'ask': {
      if (stepKind === 'sending') return step;
      const plan = sanitizePlan(ownField(event, 'plan'));
      return plan ? { kind: 'asking', plan } : step;
    }
    case 'keep':
      return stepKind === 'asking' && planIdMatches(activeId, ownField(event, 'planId')) ? WRITE_IDLE : step;
    case 'confirm':
      return stepKind === 'asking' && step.kind === 'asking' && planIdMatches(activeId, ownField(event, 'planId'))
        ? { kind: 'sending', plan: step.plan }
        : step;
    case 'settle': {
      const receipt = ownField(event, 'receipt');
      if (stepKind !== 'sending' || !isPlainObj(receipt) || typeof activeId !== 'string' || !activeId) return step;
      if (!planIdMatches(activeId, ownField(event, 'planId'))) return step;
      return { kind: 'idle', receipt: sanitizeReceipt(receipt, activeId) };
    }
    default:
      return step;
  }
}

/** Whether a write control may ask now (not while one is in flight). */
export function writeOpen(step: WriteStep): boolean {
  return !(isPlainObj(step) && ownField(step, 'kind') === 'sending');
}

/** The plan's words with the closing line, once, bounded and sanitized. */
export function planWords(words: string): string {
  const cleaned = typeof words === 'string' ? stripControls(words).trim() : '';
  if (!cleaned || cleaned === NOTHING_SENT_YET) return NOTHING_SENT_YET;
  const body = cleaned.endsWith(NOTHING_SENT_YET)
    ? cleaned.slice(0, -NOTHING_SENT_YET.length).trimEnd()
    : cleaned;
  const bounded = cleanBounded(body, MAX_PLAN_BODY);
  return bounded ? `${bounded} ${NOTHING_SENT_YET}` : NOTHING_SENT_YET;
}

function causeMessage(cause: unknown): string {
  try {
    const raw = cause instanceof Error ? String(cause.message) : String(cause);
    return cleanBounded(raw, MAX_RECEIPT_WORDS) || 'unknown error';
  } catch {
    /* REASON: hostile or null-prototype error causes must not crash receipt formatting */
    return 'unknown error';
  }
}

/** A failed send's receipt: why it was not done, never a stack. */
export function refusedReceipt(cause: unknown): WriteReceipt {
  return { ok: false, words: `Not done: ${causeMessage(cause)}` };
}
