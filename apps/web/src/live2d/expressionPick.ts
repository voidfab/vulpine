/**
 * How Vigil's `live2d` portrait learns which expression to wear. A pick is decision.v1-shaped
 * (the gateway's typed-decision contract): the `expression` question is a `choice` whose criteria are the model's emote names
 * plus the no-match `none`, and an answer is admitted only through the contract's reply-membership guard. The source
 * of picks is an interface (`ExpressionDriver`): the gateway's routed `set_expression` (the decision model's
 * `motion_plan` question, the operator's command line), Operations → Look's buttons, or a test's fake stream.
 */
import type { DecisionAnswerValue, DecisionQuestion } from '@voidfab/vulpine-protocol';
import type { AvatarActionPayload } from '../portrait/avatarRequest';
import { isPlainObject, ownProp } from '../portrait/webpSidecar';

/** The question's no-match option (the face returns to the model's rest); the question's id is `expression`. */
const EXPRESSION_NONE = 'none';

/** One pick the portrait wears: an emote (or null: back to rest) at an intensity, held for `holdMs` (0: until the next). */
export type ExpressionPick = {
  expression: string | null;
  /** 0..1, scales the expression's preset (avatar-action.v1: never a blend weight a producer sets). */
  intensity: number;
  holdMs: number;
  /** avatar-action.v1's source ladder word, or the Look tab's `requested_emotion`. */
  source: string;
};

/** A stream of picks: the portrait subscribes while it draws. */
export interface ExpressionDriver {
  subscribe(listener: (pick: ExpressionPick) => void): () => void;
}

function ownStrings(list: readonly string[]): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (let i = 0; i < list.length; i += 1) {
    if (!Object.hasOwn(list, i)) continue;
    const item = list[i];
    if (typeof item === 'string') out.push(item);
  }
  return out;
}

/** The `expression` question over a model's emotes (decision.v1 `choice`; options are the criteria keys, `none` last). */
export function expressionQuestion(emotes: readonly string[]): DecisionQuestion {
  const criteria: Record<string, string | null> = {};
  for (const emote of ownStrings(emotes)) {
    Object.defineProperty(criteria, emote, { value: null, enumerable: true, writable: true, configurable: true });
  }
  criteria[EXPRESSION_NONE] = 'no expression fits; the face rests';
  return {
    type: 'choice',
    instructions: 'Which of the avatar\'s expressions fits the assistant reply in the state?',
    criteria,
  };
}

/** The reply-membership guard's refusal words (decision.v1, `DecisionAnswerValue::check_choice`). */
export type ChoiceRefusal = 'answer_type_mismatch' | 'choice_not_in_criteria' | 'probability_key_not_in_criteria'
  | 'probability_out_of_range' | 'probabilities_do_not_sum' | 'argmax_is_not_choice';

/** decision.v1's probability-sum tolerance for a choice of n probabilities: the 0.02 floor, or 0.005 per option
 *  (`choice_sum_tolerance` in the protocol crate; this module keeps the same formula). */
function choiceSumTolerance(n: number): number {
  return Math.max(0.02, n * 0.005 + 1e-9);
}

function readChoiceEntries(probs: object, known: ReadonlySet<string>): [string, number][] | ChoiceRefusal {
  const entries: [string, number][] = [];
  for (const key of Object.keys(probs)) {
    if (!known.has(key)) return 'probability_key_not_in_criteria';
    const p = ownProp(probs, key);
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) return 'probability_out_of_range';
    entries.push([key, p]);
  }
  return entries;
}

/** decision.v1's guard on a `choice` answer against its options; null when admitted. Pure. */
export function checkChoice(answer: DecisionAnswerValue, options: readonly string[]): ChoiceRefusal | null {
  if (!isPlainObject(answer) || ownProp(answer, 'type') !== 'choice') return 'answer_type_mismatch';
  const known = new Set(ownStrings(options));
  const choice = ownProp(answer, 'choice');
  if (typeof choice !== 'string' || !known.has(choice)) return 'choice_not_in_criteria';
  const probs = ownProp(answer, 'probabilities');
  if (!isPlainObject(probs)) return 'probabilities_do_not_sum';
  const entries = readChoiceEntries(probs, known);
  if (typeof entries === 'string') return entries;
  const sum = entries.reduce((total, [, p]) => total + p, 0);
  if (!Number.isFinite(sum) || Math.abs(sum - 1) > choiceSumTolerance(entries.length)) return 'probabilities_do_not_sum';
  const top = entries.reduce<[string, number] | null>((best, entry) => (!best || entry[1] > best[1] ? entry : best), null);
  const rawChosen = ownProp(probs, choice);
  const chosenProb = typeof rawChosen === 'number' ? rawChosen : 0;
  if (top && top[0] !== choice && top[1] > chosenProb) return 'argmax_is_not_choice';
  return null;
}

/** decision.v1's one confidence: top1 − top2 of the probabilities (a lone option's margin is its probability). */
export function choiceMargin(probabilities: Readonly<Record<string, number>>): number {
  if (!isPlainObject(probabilities)) return 0;
  const sorted = Object.keys(probabilities)
    .map((key) => ownProp(probabilities, key))
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => b - a);
  const diff = (sorted[0] ?? 0) - (sorted[1] ?? 0);
  return Number.isFinite(diff) && diff > 0 ? diff : 0;
}

/**
 * The pick an `expression` answer makes over `emotes`, or the guard's refusal. `none` is a pick of rest. The
 * intensity is 1: the margin is the confidence a router thresholds on, never a blend weight.
 */
export function pickFromAnswer(answer: DecisionAnswerValue, emotes: readonly string[], source = 'llm_directive'):
  { pick: ExpressionPick } | { refused: ChoiceRefusal } {
  const refused = checkChoice(answer, [...ownStrings(emotes), EXPRESSION_NONE]);
  if (refused) return { refused };
  const choice = ownProp(answer, 'choice');
  if (typeof choice !== 'string') return { refused: 'choice_not_in_criteria' };
  return { pick: { expression: choice === EXPRESSION_NONE ? null : choice, intensity: 1, holdMs: 0, source } };
}

/** avatar-action.v1's `set_expression` defaults. */
const SET_EXPRESSION_HOLD_MS = 4_000;

function finiteInRange(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

/**
 * The pick a routed `avatar_action` makes on a model with these emotes: `set_expression` naming one (its
 * intensity and hold), `clear` (rest), else null (not this rig's; ignored). Pure.
 */
export function pickFromAvatarAction(action: AvatarActionPayload, emotes: readonly string[]): ExpressionPick | null {
  if (!isPlainObject(action)) return null;
  const rawSource = ownProp(action, 'source');
  const source = typeof rawSource === 'string' ? rawSource : 'llm_directive';
  const type = ownProp(action, 'type');
  if (type === 'clear') return { expression: null, intensity: 1, holdMs: 0, source };
  const expression = ownProp(action, 'expression');
  if (type !== 'set_expression' || typeof expression !== 'string' || !ownStrings(emotes).includes(expression)) return null;
  const intensity = finiteInRange(ownProp(action, 'intensity'), 0, 1, 1);
  const hold = finiteInRange(ownProp(action, 'hold_ms'), 0, 30_000, SET_EXPRESSION_HOLD_MS);
  return { expression, intensity, holdMs: hold, source };
}

/** A driver anyone may push picks into (the session's routed actions, the Look tab's buttons). */
export function createExpressionHub(): ExpressionDriver & { push(pick: ExpressionPick): void; last(): ExpressionPick | null } {
  const listeners = new Set<(pick: ExpressionPick) => void>();
  let latest: ExpressionPick | null = null;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    push(pick) {
      latest = pick;
      for (const listener of listeners) listener(pick);
    },
    last: () => latest,
  };
}
