import { hasLoneSurrogate } from '@voidfab/vulpine-voice-ui-state';
import { ownProp } from './textSanitize';

export type DecisionValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | DecisionObject
  | readonly DecisionValue[];

export type DecisionObject = { readonly [key: string]: DecisionValue };

export type DecisionStructuredValue =
  | string
  | DecisionObject
  | readonly unknown[]
  | null;

export type DecisionState = string | DecisionObject;

export type DecisionBooleanCriteria = {
  true?: string;
  false?: string;
};

export type DecisionBooleanQuestion = {
  kind: 'boolean';
  instructions?: DecisionStructuredValue;
  criteria?: DecisionBooleanCriteria;
};

export type DecisionChoiceQuestion = {
  kind: 'choice';
  instructions?: DecisionStructuredValue;
  options: Record<string, DecisionStructuredValue>;
};

export type DecisionScoreQuestion = {
  kind: 'score';
  instructions?: DecisionStructuredValue;
  legend: readonly string[];
};

export type DecisionQuestionSpec =
  | DecisionBooleanQuestion
  | DecisionChoiceQuestion
  | DecisionScoreQuestion;

export type DecisionSchema = Record<string, DecisionQuestionSpec>;

export type SystemOneQuestionType = 'noul' | 'choice' | 'score';

export type SystemOneNoulQuestion = {
  type: 'noul';
  instructions?: DecisionStructuredValue;
  criteria?: DecisionBooleanCriteria;
};

export type SystemOneChoiceQuestion = {
  type: 'choice';
  instructions?: DecisionStructuredValue;
  criteria: Record<string, DecisionStructuredValue>;
};

export type SystemOneScoreQuestion = {
  type: 'score';
  instructions?: DecisionStructuredValue;
  criteria: string[];
};

export type SystemOneQuestion =
  | SystemOneNoulQuestion
  | SystemOneChoiceQuestion
  | SystemOneScoreQuestion;

export type SystemOneRequest = {
  model: string;
  state: DecisionState;
  questions: Record<string, SystemOneQuestion>;
};

export type SystemOneNoulAnswer = {
  type: 'noul';
  noul: number;
};

export type SystemOneChoiceAnswer = {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence?: number;
};

export type SystemOneScoreAnswer = {
  type: 'score';
  score: number;
  legend: Record<string, string>;
  probabilities: Record<string, number>;
  confidence?: number;
};

export type SystemOneAnswerValue =
  | SystemOneNoulAnswer
  | SystemOneChoiceAnswer
  | SystemOneScoreAnswer;

export type SystemOneUsage = {
  input_tokens: number;
  output_tokens: number;
  server_ms?: number;
  queue_wait_ms?: number;
};

export type SystemOneResponse = {
  model: string;
  answers: Record<string, SystemOneAnswerValue>;
  usage?: SystemOneUsage;
};

export type DecisionBooleanAnswer = {
  kind: 'boolean';
  label: boolean;
  value: number;
  confidence: number;
  probabilities: { true: number; false: number };
};

export type DecisionChoiceAnswer<TOption extends string = string> = {
  kind: 'choice';
  label: TOption;
  confidence: number;
  probabilities: Record<string, number>;
};

export type DecisionScoreAnswer = {
  kind: 'score';
  label: string;
  score: number;
  legend: Record<string, string>;
  confidence: number;
  probabilities: Record<string, number>;
};

export type DecisionAnswer =
  | DecisionBooleanAnswer
  | DecisionChoiceAnswer
  | DecisionScoreAnswer;

export type DecisionAnswerForQuestion<Q extends DecisionQuestionSpec> =
  Q extends DecisionBooleanQuestion
    ? DecisionBooleanAnswer
    : Q extends DecisionChoiceQuestion
      ? DecisionChoiceAnswer<Extract<keyof Q['options'], string>>
      : Q extends DecisionScoreQuestion
        ? DecisionScoreAnswer
        : never;

export type DecisionAnswers<TSchema extends DecisionSchema = DecisionSchema> = {
  [K in keyof TSchema]: DecisionAnswerForQuestion<TSchema[K]>;
};

export type DecisionResult<TSchema extends DecisionSchema = DecisionSchema> = {
  model: string;
  answers: DecisionAnswers<TSchema>;
  usage?: SystemOneUsage;
};

export type DecisionTransport = (request: SystemOneRequest) => Promise<SystemOneResponse>;

export type DecisionModelOptions = {
  model?: string;
};

export type DecisionModelErrorCode =
  | 'INVALID_SCHEMA'
  | 'INVALID_REQUEST'
  | 'INVALID_RESPONSE'
  | 'MISSING_TRANSPORT';

export class DecisionModelError extends Error {
  readonly code: DecisionModelErrorCode;
  readonly questionId?: string;

  constructor(code: DecisionModelErrorCode, message: string, questionId?: string) {
    super(message);
    this.name = 'DecisionModelError';
    this.code = code;
    if (questionId !== undefined) {
      this.questionId = questionId;
    }
  }
}

function isPlainObject(value: unknown): value is DecisionObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isStructuredValue(value: unknown): value is DecisionStructuredValue {
  return value === null || typeof value === 'string' || Array.isArray(value) || isPlainObject(value);
}

const MAX_CLONE_DEPTH = 64;

function assertWellFormedString(
  value: string,
  code: DecisionModelErrorCode,
  label: string,
  questionId?: string,
): string {
  if (hasLoneSurrogate(value)) {
    throw new DecisionModelError(
      code,
      `${label} must not contain lone UTF-16 surrogates`,
      questionId,
    );
  }
  return value;
}

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function setOwn<T>(target: Record<string, T>, key: string, value: NoInfer<T>): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneArrayValue(
  value: readonly unknown[],
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST',
  seen: Set<object>,
  depth: number,
  questionId?: string,
): DecisionValue[] {
  const out: DecisionValue[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) {
      throw new DecisionModelError(code, 'Structured value arrays must not be sparse', questionId);
    }
    const element: unknown = value[i];
    if (element === undefined) {
      throw new DecisionModelError(
        code,
        'Structured value arrays must not contain undefined elements',
        questionId,
      );
    }
    out.push(cloneUnknownValue(element, code, seen, depth, questionId));
  }
  return out;
}

function cloneObjectValue(
  value: DecisionObject,
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST',
  seen: Set<object>,
  depth: number,
  questionId?: string,
): DecisionObject {
  const out: DecisionObject = {};
  for (const [k, v] of Object.entries(value)) {
    assertWellFormedString(k, code, 'Structured value key', questionId);
    setOwn(out, k, cloneUnknownValue(v, code, seen, depth, questionId));
  }
  return out;
}

function cloneUnknownValue(
  value: unknown,
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST',
  seen: Set<object> = new Set(),
  depth = 0,
  questionId?: string,
): DecisionValue {
  if (typeof value === 'string') {
    return assertWellFormedString(value, code, 'Structured value', questionId);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new DecisionModelError(code, 'Structured value numbers must be finite', questionId);
    }
    return cleanZero(value);
  }
  if (value === null || value === undefined || typeof value === 'boolean') {
    return value;
  }
  if (typeof value !== 'object') {
    throw new DecisionModelError(code, 'Structured value must contain only JSON-compatible values', questionId);
  }
  if (depth >= MAX_CLONE_DEPTH) {
    throw new DecisionModelError(code, 'Structured value exceeds maximum nesting depth', questionId);
  }
  if (seen.has(value)) {
    throw new DecisionModelError(code, 'Structured value must not contain circular references', questionId);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return cloneArrayValue(value, code, seen, depth + 1, questionId);
    }
    if (isPlainObject(value)) {
      return cloneObjectValue(value, code, seen, depth + 1, questionId);
    }
    throw new DecisionModelError(
      code,
      'Structured value must contain only plain objects, arrays, and JSON-compatible scalars',
      questionId,
    );
  } finally {
    seen.delete(value);
  }
}

function cloneStructuredValue(
  value: DecisionStructuredValue,
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST' = 'INVALID_REQUEST',
  questionId?: string,
): DecisionStructuredValue {
  if (typeof value === 'string') {
    return assertWellFormedString(value, code, 'Structured value', questionId);
  }
  if (value === null) {
    return value;
  }
  const seen = new Set<object>([value]);
  if (Array.isArray(value)) {
    return cloneArrayValue(value, code, seen, 1, questionId);
  }
  if (isPlainObject(value)) {
    return cloneObjectValue(value, code, seen, 1, questionId);
  }
  throw new DecisionModelError(
    code,
    'Structured value must contain only plain objects, arrays, and JSON-compatible scalars',
    questionId,
  );
}

function cloneState(state: DecisionState): DecisionState {
  if (typeof state === 'string') {
    return assertWellFormedString(state, 'INVALID_REQUEST', 'state');
  }
  const seen = new Set<object>([state]);
  const out: DecisionObject = {};
  for (const [k, v] of Object.entries(state)) {
    assertWellFormedString(k, 'INVALID_REQUEST', 'state key');
    setOwn(out, k, cloneUnknownValue(v, 'INVALID_REQUEST', seen, 1));
  }
  return out;
}

function validateModelName(
  model: unknown,
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST' | 'INVALID_RESPONSE',
): string {
  if (typeof model !== 'string' || model.trim().length === 0) {
    throw new DecisionModelError(code, 'model must be a non-empty string');
  }
  return assertWellFormedString(model, code, 'model');
}

function validateInstructions(
  raw: unknown,
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST',
  questionId: string,
): DecisionStructuredValue | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isStructuredValue(raw)) {
    throw new DecisionModelError(
      code,
      `Question "${questionId}" instructions must be a string, object, array, or null`,
      questionId,
    );
  }
  return cloneStructuredValue(raw, code, questionId);
}

function validateBooleanCriteria(
  raw: unknown,
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST',
  questionId: string,
): DecisionBooleanCriteria | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new DecisionModelError(
      code,
      `Question "${questionId}" boolean criteria must be an object`,
      questionId,
    );
  }
  const out: DecisionBooleanCriteria = {};
  let hasEntry = false;
  const trueVal = ownProp(raw, 'true');
  if (trueVal !== undefined) {
    if (typeof trueVal !== 'string') {
      throw new DecisionModelError(
        code,
        `Question "${questionId}" criteria.true must be a string`,
        questionId,
      );
    }
    out.true = assertWellFormedString(trueVal, code, `Question "${questionId}" criteria.true`, questionId);
    hasEntry = true;
  }
  const falseVal = ownProp(raw, 'false');
  if (falseVal !== undefined) {
    if (typeof falseVal !== 'string') {
      throw new DecisionModelError(
        code,
        `Question "${questionId}" criteria.false must be a string`,
        questionId,
      );
    }
    out.false = assertWellFormedString(falseVal, code, `Question "${questionId}" criteria.false`, questionId);
    hasEntry = true;
  }
  return hasEntry ? out : undefined;
}

function validateChoiceOptions(
  raw: unknown,
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST',
  questionId: string,
): Record<string, DecisionStructuredValue> {
  if (!isPlainObject(raw)) {
    throw new DecisionModelError(
      code,
      `Question "${questionId}" choice options must be an object`,
      questionId,
    );
  }
  const entries = Object.entries(raw);
  if (entries.length < 2) {
    throw new DecisionModelError(
      code,
      `Choice question "${questionId}" must declare at least 2 options`,
      questionId,
    );
  }
  const out: Record<string, DecisionStructuredValue> = {};
  for (const [key, desc] of entries) {
    assertWellFormedString(key, code, `Choice option key on question "${questionId}"`, questionId);
    if (!isStructuredValue(desc)) {
      throw new DecisionModelError(
        code,
        `Choice option "${key}" on question "${questionId}" has an invalid description`,
        questionId,
      );
    }
    setOwn(out, key, cloneStructuredValue(desc, code, questionId));
  }
  return out;
}

function validateScoreLegend(
  raw: unknown,
  code: 'INVALID_SCHEMA' | 'INVALID_REQUEST',
  questionId: string,
): string[] {
  if (!Array.isArray(raw) || raw.length < 1) {
    throw new DecisionModelError(
      code,
      `Score question "${questionId}" must declare a legend with at least 1 entry`,
      questionId,
    );
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (!Object.hasOwn(raw, i)) {
      throw new DecisionModelError(
        code,
        `Score legend item ${i} on question "${questionId}" must be a string`,
        questionId,
      );
    }
    const item: unknown = raw[i];
    if (typeof item !== 'string') {
      throw new DecisionModelError(
        code,
        `Score legend item ${i} on question "${questionId}" must be a string`,
        questionId,
      );
    }
    out.push(assertWellFormedString(item, code, `Score legend item ${i} on question "${questionId}"`, questionId));
  }
  return out;
}

function validateQuestionSpec(
  raw: unknown,
  questionId: string,
): DecisionQuestionSpec {
  assertWellFormedString(questionId, 'INVALID_SCHEMA', 'Question id', questionId);
  if (!isPlainObject(raw)) {
    throw new DecisionModelError(
      'INVALID_SCHEMA',
      `Question "${questionId}" must be an object`,
      questionId,
    );
  }
  const instructions = validateInstructions(ownProp(raw, 'instructions'), 'INVALID_SCHEMA', questionId);
  const kind = ownProp(raw, 'kind');
  if (kind === 'boolean') {
    const criteria = validateBooleanCriteria(ownProp(raw, 'criteria'), 'INVALID_SCHEMA', questionId);
    return {
      kind: 'boolean',
      ...(instructions !== undefined ? { instructions } : {}),
      ...(criteria !== undefined ? { criteria } : {}),
    };
  }
  if (kind === 'choice') {
    const options = validateChoiceOptions(ownProp(raw, 'options'), 'INVALID_SCHEMA', questionId);
    return {
      kind: 'choice',
      ...(instructions !== undefined ? { instructions } : {}),
      options,
    };
  }
  if (kind === 'score') {
    const legend = validateScoreLegend(ownProp(raw, 'legend'), 'INVALID_SCHEMA', questionId);
    return {
      kind: 'score',
      ...(instructions !== undefined ? { instructions } : {}),
      legend,
    };
  }
  throw new DecisionModelError(
    'INVALID_SCHEMA',
    `Question "${questionId}" has unsupported kind`,
    questionId,
  );
}

function validateSchema(schema: unknown): DecisionSchema {
  if (!isPlainObject(schema)) {
    throw new DecisionModelError('INVALID_SCHEMA', 'Decision schema must be an object');
  }
  const entries = Object.entries(schema);
  if (entries.length < 1) {
    throw new DecisionModelError('INVALID_SCHEMA', 'Decision schema must contain at least 1 question');
  }
  const out: DecisionSchema = {};
  for (const [id, spec] of entries) {
    assertWellFormedString(id, 'INVALID_SCHEMA', 'Question id', id);
    setOwn(out, id, validateQuestionSpec(spec, id));
  }
  return out;
}

function validateProbability(
  value: unknown,
  label: string,
  questionId: string | undefined,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new DecisionModelError(
      'INVALID_RESPONSE',
      `${label} must be a finite number in [0, 1]`,
      questionId,
    );
  }
  return cleanZero(value);
}

function validateNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new DecisionModelError('INVALID_RESPONSE', `usage.${field} must be a non-negative integer`);
  }
  return cleanZero(value);
}

function validateNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new DecisionModelError('INVALID_RESPONSE', `usage.${field} must be a finite non-negative number`);
  }
  return cleanZero(value);
}

function parseUsage(raw: unknown): SystemOneUsage | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new DecisionModelError('INVALID_RESPONSE', 'usage must be an object');
  }
  const usage: SystemOneUsage = {
    input_tokens: validateNonNegativeInt(ownProp(raw, 'input_tokens'), 'input_tokens'),
    output_tokens: validateNonNegativeInt(ownProp(raw, 'output_tokens'), 'output_tokens'),
  };
  const serverMs = ownProp(raw, 'server_ms');
  if (serverMs !== undefined) {
    usage.server_ms = validateNonNegativeNumber(serverMs, 'server_ms');
  }
  const queueWaitMs = ownProp(raw, 'queue_wait_ms');
  if (queueWaitMs !== undefined) {
    usage.queue_wait_ms = validateNonNegativeNumber(queueWaitMs, 'queue_wait_ms');
  }
  return usage;
}

function encodeNoulQuestion(
  spec: DecisionBooleanQuestion,
  instructions: DecisionStructuredValue | undefined,
): SystemOneNoulQuestion {
  return {
    type: 'noul',
    ...(instructions !== undefined ? { instructions } : {}),
    ...(spec.criteria !== undefined ? { criteria: { ...spec.criteria } } : {}),
  };
}

function encodeChoiceQuestion(
  spec: DecisionChoiceQuestion,
  instructions: DecisionStructuredValue | undefined,
): SystemOneChoiceQuestion {
  const criteria: Record<string, DecisionStructuredValue> = {};
  for (const [optKey, optDesc] of Object.entries(spec.options)) {
    setOwn(criteria, optKey, cloneStructuredValue(optDesc));
  }
  return {
    type: 'choice',
    ...(instructions !== undefined ? { instructions } : {}),
    criteria,
  };
}

function encodeScoreQuestion(
  spec: DecisionScoreQuestion,
  instructions: DecisionStructuredValue | undefined,
): SystemOneScoreQuestion {
  return {
    type: 'score',
    ...(instructions !== undefined ? { instructions } : {}),
    criteria: [...spec.legend],
  };
}

function encodeSystemOneQuestion(spec: DecisionQuestionSpec): SystemOneQuestion {
  const instructions =
    spec.instructions !== undefined ? cloneStructuredValue(spec.instructions) : undefined;
  if (spec.kind === 'boolean') return encodeNoulQuestion(spec, instructions);
  if (spec.kind === 'choice') return encodeChoiceQuestion(spec, instructions);
  return encodeScoreQuestion(spec, instructions);
}

export function toSystemOneRequest(
  schema: DecisionSchema,
  state: DecisionState,
  model = 'local',
): SystemOneRequest {
  const validSchema = validateSchema(schema);
  if (typeof state !== 'string' && !isPlainObject(state)) {
    throw new DecisionModelError('INVALID_REQUEST', 'state must be a string or plain object');
  }
  const validModel = validateModelName(model, 'INVALID_REQUEST');
  const questions: Record<string, SystemOneQuestion> = {};
  for (const [id, spec] of Object.entries(validSchema)) {
    setOwn(questions, id, encodeSystemOneQuestion(spec));
  }
  return {
    model: validModel,
    state: cloneState(state),
    questions,
  };
}

function decodeNoulQuestion(
  rawQ: DecisionObject,
  id: string,
  instructions: DecisionStructuredValue | undefined,
): DecisionBooleanQuestion {
  const criteria = validateBooleanCriteria(ownProp(rawQ, 'criteria'), 'INVALID_REQUEST', id);
  return {
    kind: 'boolean',
    ...(instructions !== undefined ? { instructions } : {}),
    ...(criteria !== undefined ? { criteria } : {}),
  };
}

function decodeChoiceQuestion(
  rawQ: DecisionObject,
  id: string,
  instructions: DecisionStructuredValue | undefined,
): DecisionChoiceQuestion {
  const options = validateChoiceOptions(ownProp(rawQ, 'criteria'), 'INVALID_REQUEST', id);
  return {
    kind: 'choice',
    ...(instructions !== undefined ? { instructions } : {}),
    options,
  };
}

function decodeScoreQuestion(
  rawQ: DecisionObject,
  id: string,
  instructions: DecisionStructuredValue | undefined,
): DecisionScoreQuestion {
  const legend = validateScoreLegend(ownProp(rawQ, 'criteria'), 'INVALID_REQUEST', id);
  return {
    kind: 'score',
    ...(instructions !== undefined ? { instructions } : {}),
    legend,
  };
}

function decodeSystemOneQuestion(rawQ: unknown, id: string): DecisionQuestionSpec {
  assertWellFormedString(id, 'INVALID_REQUEST', 'Question id', id);
  if (!isPlainObject(rawQ)) {
    throw new DecisionModelError('INVALID_REQUEST', `Question "${id}" must be an object`, id);
  }
  const instructions = validateInstructions(ownProp(rawQ, 'instructions'), 'INVALID_REQUEST', id);
  const qType = ownProp(rawQ, 'type');
  if (qType === 'noul') return decodeNoulQuestion(rawQ, id, instructions);
  if (qType === 'choice') return decodeChoiceQuestion(rawQ, id, instructions);
  if (qType === 'score') return decodeScoreQuestion(rawQ, id, instructions);
  throw new DecisionModelError('INVALID_REQUEST', `Unsupported question type on "${id}"`, id);
}

export function fromSystemOneRequest(
  request: unknown,
): { model: string; schema: DecisionSchema } {
  if (!isPlainObject(request)) {
    throw new DecisionModelError('INVALID_REQUEST', 'System One request must be an object');
  }
  const model = validateModelName(ownProp(request, 'model'), 'INVALID_REQUEST');
  const rawState = ownProp(request, 'state');
  if (typeof rawState !== 'string' && !isPlainObject(rawState)) {
    throw new DecisionModelError('INVALID_REQUEST', 'Request state must be a string or plain object');
  }
  cloneState(rawState);
  const rawQuestions = ownProp(request, 'questions');
  if (!isPlainObject(rawQuestions)) {
    throw new DecisionModelError('INVALID_REQUEST', 'Request questions must be an object');
  }
  const entries = Object.entries(rawQuestions);
  if (entries.length < 1) {
    throw new DecisionModelError('INVALID_REQUEST', 'Request must contain at least 1 question');
  }
  const schema: DecisionSchema = {};
  for (const [id, rawQ] of entries) {
    setOwn(schema, id, decodeSystemOneQuestion(rawQ, id));
  }
  return { model, schema };
}

function parseNoulAnswer(
  raw: DecisionObject,
  questionId: string | undefined,
): DecisionBooleanAnswer {
  if (ownProp(raw, 'type') !== 'noul') {
    throw new DecisionModelError('INVALID_RESPONSE', 'Expected noul answer type', questionId);
  }
  const p = validateProbability(ownProp(raw, 'noul'), 'noul', questionId);
  return {
    kind: 'boolean',
    label: p >= 0.5,
    value: p,
    confidence: Math.max(p, 1 - p),
    probabilities: {
      true: p,
      false: 1 - p,
    },
  };
}

function parseChoiceAnswer<TOption extends string>(
  question: DecisionChoiceQuestion,
  raw: DecisionObject,
  questionId: string | undefined,
): DecisionChoiceAnswer<TOption> {
  if (ownProp(raw, 'type') !== 'choice') {
    throw new DecisionModelError('INVALID_RESPONSE', 'Expected choice answer type', questionId);
  }
  const rawChoice = ownProp(raw, 'choice');
  if (typeof rawChoice !== 'string' || !Object.hasOwn(question.options, rawChoice)) {
    throw new DecisionModelError(
      'INVALID_RESPONSE',
      'Choice answer is not a declared option',
      questionId,
    );
  }
  const rawProbs = ownProp(raw, 'probabilities');
  if (!isPlainObject(rawProbs)) {
    throw new DecisionModelError(
      'INVALID_RESPONSE',
      'Choice answer probabilities must be an object',
      questionId,
    );
  }
  const probabilities: Record<string, number> = {};
  for (const [key, prob] of Object.entries(rawProbs)) {
    if (!Object.hasOwn(question.options, key)) {
      throw new DecisionModelError(
        'INVALID_RESPONSE',
        `Choice probability key "${key}" is not a declared option`,
        questionId,
      );
    }
    setOwn(probabilities, key, validateProbability(prob, `probabilities.${key}`, questionId));
  }
  if (!Object.hasOwn(probabilities, rawChoice)) {
    throw new DecisionModelError(
      'INVALID_RESPONSE',
      'Selected choice is missing from probabilities',
      questionId,
    );
  }
  const rawConfidence = ownProp(raw, 'confidence');
  const confidence =
    rawConfidence !== undefined
      ? validateProbability(rawConfidence, 'confidence', questionId)
      : probabilities[rawChoice];
  // SAFETY: rawChoice was verified via Object.hasOwn(question.options, rawChoice).
  const label = rawChoice as TOption;
  return {
    kind: 'choice',
    label,
    confidence,
    probabilities,
  };
}

function parseScoreValue(
  rawScore: unknown,
  maxScore: number,
  questionId: string | undefined,
): number {
  if (
    typeof rawScore !== 'number' ||
    !Number.isFinite(rawScore) ||
    rawScore < 0 ||
    rawScore > maxScore
  ) {
    throw new DecisionModelError(
      'INVALID_RESPONSE',
      'Score must be a finite number within [0, legend.length - 1]',
      questionId,
    );
  }
  return cleanZero(rawScore);
}

function parseScoreLegend(
  rawLegend: unknown,
  declared: readonly string[],
  questionId: string | undefined,
): Record<string, string> {
  if (!isPlainObject(rawLegend)) {
    throw new DecisionModelError('INVALID_RESPONSE', 'Score legend must be an object', questionId);
  }
  if (Object.keys(rawLegend).length !== declared.length) {
    throw new DecisionModelError(
      'INVALID_RESPONSE',
      'Score legend length does not match declared legend',
      questionId,
    );
  }
  const legend: Record<string, string> = {};
  for (let i = 0; i < declared.length; i += 1) {
    const key = String(i);
    if (
      !Object.hasOwn(rawLegend, key) ||
      !Object.prototype.propertyIsEnumerable.call(rawLegend, key) ||
      rawLegend[key] !== declared[i]
    ) {
      throw new DecisionModelError(
        'INVALID_RESPONSE',
        `Score legend entry "${key}" does not match declared legend`,
        questionId,
      );
    }
    setOwn(legend, key, declared[i]!);
  }
  return legend;
}

function parseScoreProbabilities(
  rawProbs: unknown,
  legend: Record<string, string>,
  questionId: string | undefined,
): { probabilities: Record<string, number>; bestKey: string; bestProb: number } {
  if (!isPlainObject(rawProbs)) {
    throw new DecisionModelError(
      'INVALID_RESPONSE',
      'Score probabilities must be an object',
      questionId,
    );
  }
  const probEntries = Object.entries(rawProbs);
  if (probEntries.length < 1) {
    throw new DecisionModelError(
      'INVALID_RESPONSE',
      'Score probabilities must contain at least 1 entry',
      questionId,
    );
  }
  const probabilities: Record<string, number> = {};
  let bestKey = '';
  let bestProb = -1;
  for (const [key, rawProb] of probEntries) {
    if (!Object.hasOwn(legend, key)) {
      throw new DecisionModelError(
        'INVALID_RESPONSE',
        `Score probability key "${key}" is not a valid legend index`,
        questionId,
      );
    }
    const prob = validateProbability(rawProb, `probabilities.${key}`, questionId);
    setOwn(probabilities, key, prob);
    if (prob > bestProb) {
      bestProb = prob;
      bestKey = key;
    }
  }
  return { probabilities, bestKey, bestProb };
}

function parseScoreAnswer(
  question: DecisionScoreQuestion,
  raw: DecisionObject,
  questionId: string | undefined,
): DecisionScoreAnswer {
  if (ownProp(raw, 'type') !== 'score') {
    throw new DecisionModelError('INVALID_RESPONSE', 'Expected score answer type', questionId);
  }
  const score = parseScoreValue(ownProp(raw, 'score'), question.legend.length - 1, questionId);
  const legend = parseScoreLegend(ownProp(raw, 'legend'), question.legend, questionId);
  const { probabilities, bestKey, bestProb } = parseScoreProbabilities(
    ownProp(raw, 'probabilities'),
    legend,
    questionId,
  );
  const rawConfidence = ownProp(raw, 'confidence');
  const confidence =
    rawConfidence !== undefined
      ? validateProbability(rawConfidence, 'confidence', questionId)
      : bestProb;

  return {
    kind: 'score',
    label: legend[bestKey]!,
    score,
    legend,
    confidence,
    probabilities,
  };
}

export function parseDecisionAnswer<Q extends DecisionQuestionSpec>(
  question: Q,
  rawAnswer: unknown,
  questionId?: string,
): DecisionAnswerForQuestion<Q> {
  const safeId = typeof questionId === 'string' ? questionId : undefined;
  const validated = validateQuestionSpec(question, safeId ?? 'question');
  if (!isPlainObject(rawAnswer)) {
    throw new DecisionModelError('INVALID_RESPONSE', 'Answer must be an object', safeId);
  }
  if (validated.kind === 'boolean') {
    // SAFETY: validated.kind === 'boolean' guarantees Q resolves to DecisionBooleanAnswer.
    return parseNoulAnswer(rawAnswer, safeId) as DecisionAnswerForQuestion<Q>;
  }
  if (validated.kind === 'choice') {
    // SAFETY: validated.kind === 'choice' guarantees Q resolves to DecisionChoiceAnswer.
    return parseChoiceAnswer(validated, rawAnswer, safeId) as DecisionAnswerForQuestion<Q>;
  }
  // SAFETY: validated.kind === 'score' guarantees Q resolves to DecisionScoreAnswer.
  return parseScoreAnswer(validated, rawAnswer, safeId) as DecisionAnswerForQuestion<Q>;
}

export function fromSystemOneResponse<TSchema extends DecisionSchema>(
  schema: TSchema,
  response: unknown,
): DecisionResult<TSchema> {
  const validSchema = validateSchema(schema);
  if (!isPlainObject(response)) {
    throw new DecisionModelError('INVALID_RESPONSE', 'System One response must be an object');
  }
  const model = validateModelName(ownProp(response, 'model'), 'INVALID_RESPONSE');
  const rawAnswers = ownProp(response, 'answers');
  if (!isPlainObject(rawAnswers)) {
    throw new DecisionModelError('INVALID_RESPONSE', 'Response answers must be an object');
  }
  const ownAnswers = new Map<string, unknown>();
  for (const [id, ans] of Object.entries(rawAnswers)) {
    if (!Object.hasOwn(validSchema, id)) {
      throw new DecisionModelError(
        'INVALID_RESPONSE',
        `Response includes unasked question "${id}"`,
        id,
      );
    }
    ownAnswers.set(id, ans);
  }

  const entries: Array<readonly [string, DecisionAnswer]> = [];
  for (const [id, question] of Object.entries(validSchema)) {
    if (!ownAnswers.has(id)) {
      throw new DecisionModelError(
        'INVALID_RESPONSE',
        `Response is missing answer for question "${id}"`,
        id,
      );
    }
    entries.push([id, parseDecisionAnswer(question, ownAnswers.get(id), id)]);
  }

  const usage = parseUsage(ownProp(response, 'usage'));
  // SAFETY: Every key of validSchema (validated copy of TSchema) was parsed into its matching DecisionAnswerForQuestion.
  const answers = Object.fromEntries(entries) as DecisionAnswers<TSchema>;
  return {
    model,
    answers,
    ...(usage !== undefined ? { usage } : {}),
  };
}

export class DecisionModel<TSchema extends DecisionSchema = DecisionSchema> {
  readonly schema: TSchema;
  readonly model: string;
  readonly #transport?: DecisionTransport;

  private constructor(
    schema: TSchema,
    model: string,
    transport?: DecisionTransport,
  ) {
    this.schema = schema;
    this.model = model;
    this.#transport = transport;
  }

  static create<TSchema extends DecisionSchema>(
    schema: TSchema,
    transport?: DecisionTransport,
    options?: DecisionModelOptions,
  ): DecisionModel<TSchema> {
    const validated = validateSchema(schema);
    if (transport !== undefined && typeof transport !== 'function') {
      throw new DecisionModelError('INVALID_SCHEMA', 'DecisionModel transport must be a function');
    }
    const rawModel = ownProp(options, 'model');
    const modelName =
      rawModel !== undefined
        ? validateModelName(rawModel, 'INVALID_SCHEMA')
        : 'local';
    // SAFETY: validateSchema(schema) preserves all keys of TSchema and validates every question spec.
    return new DecisionModel(validated as TSchema, modelName, transport);
  }

  toRequest(state: DecisionState, model = this.model): SystemOneRequest {
    return toSystemOneRequest(this.schema, state, model);
  }

  parseResponse(response: unknown): DecisionResult<TSchema> {
    return fromSystemOneResponse(this.schema, response);
  }

  async decide(
    state: DecisionState,
    modelOrOptions?: string | DecisionModelOptions,
  ): Promise<DecisionResult<TSchema>> {
    if (!this.#transport) {
      throw new DecisionModelError(
        'MISSING_TRANSPORT',
        'DecisionModel.decide() requires an injected transport',
      );
    }
    const rawModel =
      typeof modelOrOptions === 'string' ? modelOrOptions : ownProp(modelOrOptions, 'model');
    const requestedModel =
      rawModel === undefined || rawModel === null
        ? this.model
        : validateModelName(rawModel, 'INVALID_REQUEST');
    const request = this.toRequest(state, requestedModel);
    const response = await this.#transport(request);
    return this.parseResponse(response);
  }
}

export function createDecisionModel<TSchema extends DecisionSchema>(
  schema: TSchema,
  transport?: DecisionTransport,
  options?: DecisionModelOptions,
): DecisionModel<TSchema> {
  return DecisionModel.create(schema, transport, options);
}
