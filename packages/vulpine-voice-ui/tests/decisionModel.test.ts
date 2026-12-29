import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import {
  DecisionModel,
  DecisionModelError,
  createDecisionModel,
  fromSystemOneRequest,
  fromSystemOneResponse,
  parseDecisionAnswer,
  toSystemOneRequest,
  type DecisionSchema,
  type DecisionTransport,
  type SystemOneRequest,
  type SystemOneResponse,
} from '../src/index';

function loadGolden<T>(name: string): T {
  const url = new URL(`../../../vulpine-protocol/benchmarks/fixtures/decision.v1/golden/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as T;
}

function expectDecisionErrorCode(fn: () => unknown, code: DecisionModelError['code']): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(DecisionModelError);
  if (caught instanceof DecisionModelError) {
    expect(caught.code).toBe(code);
  }
}

async function expectAsyncDecisionErrorCode(
  fn: () => Promise<unknown>,
  code: DecisionModelError['code'],
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(DecisionModelError);
  if (caught instanceof DecisionModelError) {
    expect(caught.code).toBe(code);
  }
}

const goldenRequest = loadGolden<SystemOneRequest>('systemone-request.json');
const goldenResponse = loadGolden<SystemOneResponse>('systemone-response.json');
const optionalInstructionsRequest = loadGolden<SystemOneRequest>(
  'systemone-optional-instructions.json',
);

describe('decisionModel System One request round-trip', () => {
  test('round-trips the golden systemone-request fixture losslessly', () => {
    const parsed = fromSystemOneRequest(goldenRequest);
    expect(parsed.model).toBe('jev-latest');
    expect(parsed.schema).toEqual({
      is_urgent: {
        kind: 'boolean',
        instructions: 'Does this convey urgency?',
      },
      department: {
        kind: 'choice',
        instructions: 'Which team should handle this?',
        options: {
          billing: 'Payments, invoicing, refunds',
          technical: 'Bugs, outages, integrations',
          sales: 'Pricing, upgrades, new accounts',
        },
      },
      frustration: {
        kind: 'score',
        instructions: 'How frustrated is the customer?',
        legend: ['Calm', 'Frustrated', 'Very angry'],
      },
    });

    const rebuilt = toSystemOneRequest(parsed.schema, goldenRequest.state, parsed.model);
    expect(rebuilt).toEqual(goldenRequest);
    expect(Object.keys(rebuilt.questions)).toEqual(['is_urgent', 'department', 'frustration']);
    expect(rebuilt.questions.department.type).toBe('choice');
    if (rebuilt.questions.department.type === 'choice') {
      expect(Object.keys(rebuilt.questions.department.criteria)).toEqual([
        'billing',
        'technical',
        'sales',
      ]);
    }
  });

  test('round-trips optional instructions, null option descriptions, and string state', () => {
    const parsed = fromSystemOneRequest(optionalInstructionsRequest);
    expect(parsed.model).toBe('jev-latest');
    expect(parsed.schema).toEqual({
      noul: {
        kind: 'boolean',
      },
      department: {
        kind: 'choice',
        options: {
          billing: null,
          technical: 'Bugs, outages, integrations',
        },
      },
      frustration: {
        kind: 'score',
        legend: ['Calm', 'Frustrated'],
      },
    });

    const rebuilt = toSystemOneRequest(
      parsed.schema,
      optionalInstructionsRequest.state,
      parsed.model,
    );
    expect(rebuilt).toEqual(optionalInstructionsRequest);
  });

  test('round-trips boolean criteria and structured object instructions', () => {
    const schema = {
      is_command: {
        kind: 'boolean',
        instructions: { question: 'Is this addressed to Vulpine?', focus: 'utterance' },
        criteria: { true: 'Addressed to assistant', false: 'Background speech' },
      },
    } satisfies DecisionSchema;

    const req = toSystemOneRequest(schema, { utterance: 'turn off the lamp' }, 'local');
    expect(req).toEqual({
      model: 'local',
      state: { utterance: 'turn off the lamp' },
      questions: {
        is_command: {
          type: 'noul',
          instructions: { question: 'Is this addressed to Vulpine?', focus: 'utterance' },
          criteria: { true: 'Addressed to assistant', false: 'Background speech' },
        },
      },
    });
    expect(fromSystemOneRequest(req)).toEqual({ model: 'local', schema });
  });
});

describe('decisionModel System One response parsing', () => {
  test('maps golden systemone-response into Chrome Decisions answers', () => {
    const { schema } = fromSystemOneRequest(goldenRequest);
    const result = fromSystemOneResponse(schema, goldenResponse);

    expect(result.model).toBe('jev-latest');
    expect(result.usage).toEqual({ input_tokens: 312, output_tokens: 48 });
    expect(result.answers.is_urgent).toEqual({
      kind: 'boolean',
      label: true,
      value: 0.92,
      confidence: 0.92,
      probabilities: { true: 0.92, false: 1 - 0.92 },
    });
    expect(result.answers.department).toEqual({
      kind: 'choice',
      label: 'technical',
      confidence: 0.85,
      probabilities: {
        billing: 0.08,
        technical: 0.85,
        sales: 0.07,
      },
    });
    expect(result.answers.frustration).toEqual({
      kind: 'score',
      label: 'Very angry',
      score: 1.7,
      legend: {
        '0': 'Calm',
        '1': 'Frustrated',
        '2': 'Very angry',
      },
      confidence: 0.75,
      probabilities: {
        '0': 0.05,
        '1': 0.2,
        '2': 0.75,
      },
    });
  });

  test('derives boolean labels at boundaries and fills omitted optional confidence', () => {
    expect(
      parseDecisionAnswer({ kind: 'boolean' }, { type: 'noul', noul: 0.1 }, 'low'),
    ).toEqual({
      kind: 'boolean',
      label: false,
      value: 0.1,
      confidence: 0.9,
      probabilities: { true: 0.1, false: 0.9 },
    });

    expect(
      parseDecisionAnswer({ kind: 'boolean' }, { type: 'noul', noul: 0.5 }, 'half'),
    ).toEqual({
      kind: 'boolean',
      label: true,
      value: 0.5,
      confidence: 0.5,
      probabilities: { true: 0.5, false: 0.5 },
    });

    expect(
      parseDecisionAnswer(
        { kind: 'choice', options: { yes: 'Accept', no: 'Reject' } },
        { type: 'choice', choice: 'yes', probabilities: { yes: 0.8, no: 0.2 } },
      ),
    ).toEqual({
      kind: 'choice',
      label: 'yes',
      confidence: 0.8,
      probabilities: { yes: 0.8, no: 0.2 },
    });

    expect(
      parseDecisionAnswer(
        { kind: 'score', legend: ['Low', 'High'] },
        {
          type: 'score',
          score: 0.2,
          legend: { '0': 'Low', '1': 'High' },
          probabilities: { '0': 0.85, '1': 0.15 },
        },
      ),
    ).toEqual({
      kind: 'score',
      label: 'Low',
      score: 0.2,
      legend: { '0': 'Low', '1': 'High' },
      confidence: 0.85,
      probabilities: { '0': 0.85, '1': 0.15 },
    });
  });
});

describe('decisionModel validation failures', () => {
  test('rejects invalid choice (< 2 options), empty score legend, and empty schema', () => {
    expectDecisionErrorCode(
      () =>
        DecisionModel.create({
          only_one: { kind: 'choice', options: { single: 'Only one' } },
        }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () =>
        toSystemOneRequest(
          { bad_score: { kind: 'score', legend: [] } },
          'text',
          'local',
        ),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(() => DecisionModel.create({}), 'INVALID_SCHEMA');
  });

  test('rejects out-of-range or NaN noul answers', () => {
    const q = { kind: 'boolean' } as const;
    for (const bad of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      expectDecisionErrorCode(
        () => parseDecisionAnswer(q, { type: 'noul', noul: bad }, 'flag'),
        'INVALID_RESPONSE',
      );
    }
  });

  test('rejects invalid choice answers and malformed probabilities', () => {
    const q = {
      kind: 'choice',
      options: { billing: 'Billing', technical: 'Technical' },
    } as const;

    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(q, {
          type: 'choice',
          choice: 'sales',
          probabilities: { billing: 0.2, technical: 0.8 },
        }),
      'INVALID_RESPONSE',
    );
    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(q, {
          type: 'choice',
          choice: 'billing',
          probabilities: { technical: 1 },
        }),
      'INVALID_RESPONSE',
    );
    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(q, {
          type: 'choice',
          choice: 'billing',
          probabilities: { billing: -0.1, technical: 1.0 },
        }),
      'INVALID_RESPONSE',
    );
    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(q, {
          type: 'choice',
          choice: 'billing',
          probabilities: { billing: Number.NaN, technical: 0.5 },
        }),
      'INVALID_RESPONSE',
    );
    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(q, {
          type: 'choice',
          choice: 'billing',
          probabilities: { billing: 0.8, technical: 0.1, undeclared: 0.1 },
        }),
      'INVALID_RESPONSE',
    );
  });

  test('rejects invalid score answers, mismatched types, and incomplete or extra answers', () => {
    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(
          { kind: 'score', legend: ['Calm', 'Angry'] },
          {
            type: 'score',
            score: 2.5,
            legend: { '0': 'Calm', '1': 'Angry' },
            probabilities: { '0': 0.5, '1': 0.5 },
          },
        ),
      'INVALID_RESPONSE',
    );
    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(
          { kind: 'score', legend: ['Calm', 'Angry'] },
          {
            type: 'score',
            score: 0.5,
            legend: { '0': 'Calm', '1': 'Different' },
            probabilities: { '0': 0.5, '1': 0.5 },
          },
        ),
      'INVALID_RESPONSE',
    );
    expectDecisionErrorCode(
      () => parseDecisionAnswer({ kind: 'boolean' }, { type: 'choice', choice: 'a', probabilities: {} }),
      'INVALID_RESPONSE',
    );

    const { schema } = fromSystemOneRequest(goldenRequest);
    expectDecisionErrorCode(
      () =>
        fromSystemOneResponse(schema, {
          model: 'jev-latest',
          answers: { is_urgent: { type: 'noul', noul: 0.9 } },
        }),
      'INVALID_RESPONSE',
    );
    expectDecisionErrorCode(
      () =>
        fromSystemOneResponse(schema, {
          ...goldenResponse,
          answers: {
            ...goldenResponse.answers,
            extra: { type: 'noul', noul: 0.5 },
          },
        }),
      'INVALID_RESPONSE',
    );
  });

  test('rejects decide() with MISSING_TRANSPORT when no transport was supplied', async () => {
    const { schema } = fromSystemOneRequest(goldenRequest);
    const model = DecisionModel.create(schema);
    await expectAsyncDecisionErrorCode(
      () => model.decide(goldenRequest.state),
      'MISSING_TRANSPORT',
    );

    const viaFactory = createDecisionModel(schema);
    await expectAsyncDecisionErrorCode(
      () => viaFactory.decide('Check this'),
      'MISSING_TRANSPORT',
    );
  });

  test('rejects lone UTF-16 surrogates across schema, options, legend, instructions, model, and wire requests while allowing valid emoji pairs', () => {
    const loneHigh = 'bad\uD800val';
    const loneLow = 'bad\uDC00val';

    expectDecisionErrorCode(
      () => DecisionModel.create({ [loneHigh]: { kind: 'boolean' } }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () =>
        DecisionModel.create({
          q: { kind: 'boolean', instructions: loneHigh },
        }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () =>
        DecisionModel.create({
          q: { kind: 'boolean', criteria: { true: loneLow } },
        }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () =>
        DecisionModel.create({
          q: { kind: 'choice', options: { [loneHigh]: 'a', ok: 'b' } },
        }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () =>
        DecisionModel.create({
          q: { kind: 'choice', options: { a: loneLow, b: 'ok' } },
        }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () =>
        DecisionModel.create({
          q: { kind: 'score', legend: ['ok', loneHigh] },
        }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () => DecisionModel.create({ q: { kind: 'boolean' } }, undefined, { model: loneHigh }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () =>
        fromSystemOneRequest({
          model: 'local',
          state: 'ok',
          questions: { [loneLow]: { type: 'noul' } },
        }),
      'INVALID_REQUEST',
    );
    expectDecisionErrorCode(
      () =>
        fromSystemOneRequest({
          model: 'local',
          state: 'ok',
          questions: { q: { type: 'score', criteria: ['ok', loneHigh] } },
        }),
      'INVALID_REQUEST',
    );
    expectDecisionErrorCode(
      () => toSystemOneRequest({ q: { kind: 'boolean' } }, loneHigh, 'local'),
      'INVALID_REQUEST',
    );

    const emojiSchema = {
      'mood_🦊': {
        kind: 'choice',
        instructions: 'Pick mood 🦊',
        options: { 'happy_🦊': 'Smiling 🦊', calm: 'Calm' },
      },
      level: {
        kind: 'score',
        legend: ['Low 🦊', 'High 🦊'],
      },
    } satisfies DecisionSchema;
    const req = toSystemOneRequest(emojiSchema, 'Status 🦊', 'local-🦊');
    expect(fromSystemOneRequest(req)).toEqual({ model: 'local-🦊', schema: emojiSchema });
  });

  test('enforces own enumerable checks on sparse legends, choice probabilities, and score legends', () => {
    const sparseLegend: string[] = [];
    sparseLegend[0] = 'Low';
    sparseLegend.length = 2;
    expectDecisionErrorCode(
      () => DecisionModel.create({ s: { kind: 'score', legend: sparseLegend } }),
      'INVALID_SCHEMA',
    );

    const nonEnumProbs: Record<string, number> = { other: 0.2 };
    Object.defineProperty(nonEnumProbs, 'toString', { value: 0.8, enumerable: false });
    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(
          { kind: 'choice', options: { toString: 'ts', other: 'o' } },
          { type: 'choice', choice: 'toString', probabilities: nonEnumProbs },
        ),
      'INVALID_RESPONSE',
    );

    const spoofedLegend: Record<string, string> = { extra: 'Calm' };
    Object.defineProperty(spoofedLegend, '0', { value: 'Calm', enumerable: false });
    expectDecisionErrorCode(
      () =>
        parseDecisionAnswer(
          { kind: 'score', legend: ['Calm'] },
          {
            type: 'score',
            score: 0,
            legend: spoofedLegend,
            probabilities: { '0': 1 },
          },
        ),
      'INVALID_RESPONSE',
    );
  });

  test('enforces symmetric rawState depth, acyclicity, own-property, and surrogate validation in fromSystemOneRequest', () => {
    const validQuestions = { q: { type: 'noul' as const } };
    const loneHigh = 'bad\uD800val';
    const loneLow = 'bad\uDC00val';

    expectDecisionErrorCode(
      () => fromSystemOneRequest({ model: 'local', state: loneHigh, questions: validQuestions }),
      'INVALID_REQUEST',
    );
    expectDecisionErrorCode(
      () => fromSystemOneRequest({ model: 'local', state: { [loneLow]: 'ok' }, questions: validQuestions }),
      'INVALID_REQUEST',
    );
    expectDecisionErrorCode(
      () =>
        fromSystemOneRequest({
          model: 'local',
          state: { nested: ['ok', { inner: loneHigh }] },
          questions: validQuestions,
        }),
      'INVALID_REQUEST',
    );

    const cyclicObj: { ok: boolean; self?: unknown } = { ok: true };
    cyclicObj.self = cyclicObj;
    expectDecisionErrorCode(
      () => fromSystemOneRequest({ model: 'local', state: cyclicObj, questions: validQuestions }),
      'INVALID_REQUEST',
    );
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    expectDecisionErrorCode(
      () => fromSystemOneRequest({ model: 'local', state: { list: cyclicArr }, questions: validQuestions }),
      'INVALID_REQUEST',
    );

    let deep: { leaf?: string; next?: unknown } = { leaf: 'ok' };
    for (let i = 0; i < 65; i += 1) deep = { next: deep };
    expectDecisionErrorCode(
      () => fromSystemOneRequest({ model: 'local', state: deep, questions: validQuestions }),
      'INVALID_REQUEST',
    );

    const protoState: unknown = Object.create({ leaked: loneHigh });
    expectDecisionErrorCode(
      () => fromSystemOneRequest({ model: 'local', state: protoState, questions: validQuestions }),
      'INVALID_REQUEST',
    );

    const shared = { tag: 'ok 🦊' };
    const nullProtoState: { a?: unknown; b?: unknown } = Object.assign(Object.create(null), {
      a: shared,
      b: shared,
    });
    expect(
      fromSystemOneRequest({ model: 'local', state: nullProtoState, questions: validQuestions }),
    ).toEqual({
      model: 'local',
      schema: { q: { kind: 'boolean' } },
    });
  });

  test('rejects non-finite numbers, functions, symbols, bigints, sparse arrays, and non-plain objects inside structured state and instructions', () => {
    const schema: DecisionSchema = { q: { kind: 'boolean' } };
    const validQuestions = { q: { type: 'noul' as const } };
    const sparseArr: unknown[] = [];
    sparseArr[0] = 'ok';
    sparseArr.length = 2;

    const badValues: readonly unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      () => 'fn',
      Symbol('sym'),
      1n,
      new Date(),
      new Map(),
      new Set(),
      /re/,
      Object.create({ leaked: 'x' }),
      sparseArr,
    ];

    for (const bad of badValues) {
      expectDecisionErrorCode(
        () => Reflect.apply(toSystemOneRequest, undefined, [schema, { nested: bad }, 'local']),
        'INVALID_REQUEST',
      );
      expectDecisionErrorCode(
        () => fromSystemOneRequest({ model: 'local', state: { nested: [bad] }, questions: validQuestions }),
        'INVALID_REQUEST',
      );
      expectDecisionErrorCode(
        () =>
          Reflect.apply(DecisionModel.create, DecisionModel, [
            { q: { kind: 'boolean', instructions: { meta: bad } } },
          ]),
        'INVALID_SCHEMA',
      );
    }

    const negZeroReq = toSystemOneRequest(schema, { score: -0, list: [-0, true, null, 'ok'] }, 'local');
    expect(negZeroReq.state).toEqual({ score: 0, list: [0, true, null, 'ok'] });
    if (typeof negZeroReq.state === 'object') {
      expect(Object.is(negZeroReq.state.score, -0)).toBe(false);
    }
  });

  test('rejects explicit undefined elements inside structured arrays while allowing omitted object properties', () => {
    const schema: DecisionSchema = { q: { kind: 'boolean' } };
    const validQuestions = { q: { type: 'noul' as const } };

    expectDecisionErrorCode(
      () => toSystemOneRequest(schema, { items: [1, undefined, 3] }, 'local'),
      'INVALID_REQUEST',
    );
    expectDecisionErrorCode(
      () => toSystemOneRequest(schema, { nested: { arr: [undefined] } }, 'local'),
      'INVALID_REQUEST',
    );
    expectDecisionErrorCode(
      () => fromSystemOneRequest({ model: 'local', state: { items: ['a', undefined] }, questions: validQuestions }),
      'INVALID_REQUEST',
    );
    expectDecisionErrorCode(
      () =>
        fromSystemOneRequest({
          model: 'local',
          state: 'ok',
          questions: { q: { type: 'noul', instructions: ['step', undefined] } },
        }),
      'INVALID_REQUEST',
    );
    expectDecisionErrorCode(
      () => DecisionModel.create({ q: { kind: 'boolean', instructions: ['step', undefined] } }),
      'INVALID_SCHEMA',
    );
    expectDecisionErrorCode(
      () =>
        DecisionModel.create({
          q: { kind: 'choice', options: { a: ['x', undefined], b: 'ok' } },
        }),
      'INVALID_SCHEMA',
    );

    const withOmittedProp = toSystemOneRequest(
      { q: { kind: 'boolean', instructions: { keep: 'yes', optional: undefined } } },
      { keep: 1, optional: undefined, list: [{ innerOptional: undefined, ok: true }] },
      'local',
    );
    expect(withOmittedProp.state).toEqual({
      keep: 1,
      optional: undefined,
      list: [{ innerOptional: undefined, ok: true }],
    });
    expect(withOmittedProp.questions.q?.instructions).toEqual({ keep: 'yes', optional: undefined });
  });
});

describe('DecisionModel.create end-to-end with mock transport', () => {
  test('executes decide(state) through injected transport with zero network calls', async () => {
    const schema = {
      is_urgent: {
        kind: 'boolean',
        instructions: 'Does this convey urgency?',
      },
      department: {
        kind: 'choice',
        instructions: 'Which team should handle this?',
        options: {
          billing: 'Payments, invoicing, refunds',
          technical: 'Bugs, outages, integrations',
          sales: 'Pricing, upgrades, new accounts',
        },
      },
      frustration: {
        kind: 'score',
        instructions: 'How frustrated is the customer?',
        legend: ['Calm', 'Frustrated', 'Very angry'],
      },
    } as const;

    const seenRequests: SystemOneRequest[] = [];
    const mockTransport: DecisionTransport = async (req) => {
      seenRequests.push(req);
      return goldenResponse;
    };

    const model = DecisionModel.create(schema, mockTransport, { model: 'jev-latest' });
    const result = await model.decide(goldenRequest.state);

    expect(seenRequests).toEqual([goldenRequest]);
    expect(result.model).toBe('jev-latest');
    expect(result.answers.is_urgent.label).toBe(true);
    expect(result.answers.department.label).toBe('technical');
    expect(result.answers.frustration.label).toBe('Very angry');
    expect(result.answers.frustration.score).toBe(1.7);

    const viaFactory = createDecisionModel(schema, mockTransport);
    const second = await viaFactory.decide('System down', 'jev-latest');
    expect(seenRequests[1]?.state).toBe('System down');
    expect(second.answers.department.confidence).toBe(0.85);
  });

  test('decisionModel source has zero Node-only imports or network calls', () => {
    const srcUrl = new URL('../src/decisionModel.ts', import.meta.url);
    const source = readFileSync(srcUrl, 'utf8');
    expect(source).not.toContain('node:');
    expect(source).not.toContain('fetch(');
    expect(source).not.toContain('XMLHttpRequest');
  });
});
