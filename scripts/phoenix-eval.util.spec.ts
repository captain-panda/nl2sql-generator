import { openai } from '@ai-sdk/openai';

import {
  PHOENIX_EVAL_ATTRIBUTE_KEYS,
  PHOENIX_EVAL_SPAN_NAME,
  PHOENIX_EVAL_SPAN_TYPE,
  type PhoenixEvalRecord,
} from '@common/evals/phoenix-eval';

import {
  assertPhoenixEvalRecordsFound,
  buildPhoenixEvalExecutionPlan,
  buildPhoenixEvalPromptFailures,
  createPhoenixEvaluatorSuite,
  DEFAULT_PHOENIX_EVAL_CONCURRENCY,
  DEFAULT_PHOENIX_JUDGE_CONCURRENCY,
  DEFAULT_PHOENIX_PAGE_SIZE,
  evaluatePhoenixRecords,
  extractPhoenixEvalRecord,
  formatPhoenixEvalPromptFailures,
  parseConcurrencyArg,
  parseJudgeConcurrencyArg,
  parseMaxRecordsArg,
  parsePageSizeArg,
  parseWindowHoursArg,
  PHOENIX_EVALUATOR_NAMES,
  type PhoenixEvaluatorSuite,
  type PhoenixPreparedEvalRecord,
} from './phoenix-eval.util';

describe('phoenix-eval util', () => {
  it('binds Phoenix evaluators to the canonical eval record shape', () => {
    const evaluators = createPhoenixEvaluatorSuite(openai('gpt-4.1-mini'));

    expect((evaluators.relevance as any).inputMapping).toEqual({
      input: 'requestText',
      documentText: 'schemaContextText',
    });
    expect((evaluators.faithfulness as any).inputMapping).toEqual({
      input: 'requestText',
      context: 'schemaContextText',
      output: 'normalizedSql',
    });
    expect((evaluators.hallucination as any).inputMapping).toEqual({
      input: 'requestText',
      context: 'schemaContextText',
      output: 'normalizedSql',
    });
  });

  it('customizes SQL-based Phoenix evaluator prompts to ignore a trailing LIMIT 1000 guardrail', () => {
    const evaluators = createPhoenixEvaluatorSuite(openai('gpt-4.1-mini'));
    const faithfulnessPrompt = (evaluators.faithfulness as any).promptTemplate[0].content;
    const hallucinationPrompt = (evaluators.hallucination as any).promptTemplate[0].content;

    expect(faithfulnessPrompt).toContain(
      'if the response is unfaithful to the facts.',
    );
    expect(faithfulnessPrompt).toContain(
      'trailing `LIMIT 1000` added solely as a safety cap',
    );
    expect(faithfulnessPrompt).toContain(
      "either 'faithful' or 'unfaithful'",
    );
    expect(hallucinationPrompt).toContain(
      'if the response is hallucinated.',
    );
    expect(hallucinationPrompt).toContain(
      'trailing `LIMIT 1000` added solely as a safety cap',
    );
    expect(hallucinationPrompt).toContain(
      "either 'factual' or 'hallucinated'",
    );
  });

  it('extracts canonical eval records from traced Phoenix spans', () => {
    const record = extractPhoenixEvalRecord({
      name: PHOENIX_EVAL_SPAN_NAME,
      context: {
        trace_id: 'trace-123',
        span_id: 'span-123',
      },
      attributes: buildOtlpAttributes({
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.spanType]: PHOENIX_EVAL_SPAN_TYPE,
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.app]: 'nl2sql-report-generator',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.route]: 'v1_reports',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.promptVersion]: 'agent_sql_v1',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.gitSha]: 'abc123',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.model]: 'gpt-4.1-mini',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.requestText]: 'Show joined rows',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.schemaContextText]:
          'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]: 'SELECT 1',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql]: 'SELECT 1;',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.success]: true,
      }),
    });

    expect(record).toEqual({
      traceId: 'trace-123',
      spanId: 'span-123',
      requestText: 'Show joined rows',
      schemaContextText:
        'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.',
      rawSql: 'SELECT 1',
      normalizedSql: 'SELECT 1;',
      app: 'nl2sql-report-generator',
      route: 'v1_reports',
      promptVersion: 'agent_sql_v1',
      gitSha: 'abc123',
      model: 'gpt-4.1-mini',
      success: true,
    });
  });

  it('marks faithfulness and hallucination as errored when normalized sql is missing', async () => {
    const summary = await evaluatePhoenixRecords(
      [
        createPreparedEvalRecord('span-1', undefined, [
          'relevance',
          'faithfulness',
          'hallucination',
        ]),
      ],
      {
        relevance: {
          name: PHOENIX_EVALUATOR_NAMES.relevance,
          evaluate: jest.fn().mockResolvedValue({
            label: 'relevant',
            score: 1,
            explanation: 'Schema context is relevant.',
          }),
        },
        faithfulness: {
          name: PHOENIX_EVALUATOR_NAMES.faithfulness,
          evaluate: jest.fn(),
        },
        hallucination: {
          name: PHOENIX_EVALUATOR_NAMES.hallucination,
          evaluate: jest.fn(),
        },
      },
    );

    expect(summary.perEvaluator.relevance).toEqual({
      passed: 1,
      failed: 0,
      errored: 0,
      total: 1,
    });
    expect(summary.perEvaluator.faithfulness).toEqual({
      passed: 0,
      failed: 0,
      errored: 1,
      total: 1,
    });
    expect(summary.perEvaluator.hallucination).toEqual({
      passed: 0,
      failed: 0,
      errored: 1,
      total: 1,
    });
    expect(summary.annotations[1]).toMatchObject({
      name: PHOENIX_EVALUATOR_NAMES.faithfulness,
      label: 'errored',
    });
    expect(summary.annotations[2]).toMatchObject({
      name: PHOENIX_EVALUATOR_NAMES.hallucination,
      label: 'errored',
    });
  });

  it('runs all pending evaluators in parallel for a single record', async () => {
    let activeEvaluations = 0;
    let maxActiveEvaluations = 0;

    const createParallelEvaluator = (name: string, label: string) => ({
      name,
      evaluate: jest.fn().mockImplementation(async () => {
        activeEvaluations += 1;
        maxActiveEvaluations = Math.max(maxActiveEvaluations, activeEvaluations);
        await sleep(20);
        activeEvaluations -= 1;
        return {
          label,
          score: 1,
          explanation: `${name} completed.`,
        };
      }),
    });

    const summary = await evaluatePhoenixRecords(
      [
        createPreparedEvalRecord('span-1', 'SELECT 1', [
          'relevance',
          'faithfulness',
          'hallucination',
        ]),
      ],
      {
        relevance: createParallelEvaluator(PHOENIX_EVALUATOR_NAMES.relevance, 'relevant'),
        faithfulness: createParallelEvaluator(PHOENIX_EVALUATOR_NAMES.faithfulness, 'faithful'),
        hallucination: createParallelEvaluator(
          PHOENIX_EVALUATOR_NAMES.hallucination,
          'factual',
        ),
      },
      {
        concurrency: 1,
        judgeConcurrency: 3,
      },
    );

    expect(maxActiveEvaluations).toBe(3);
    expect(summary.annotations.map((annotation) => annotation.name)).toEqual([
      PHOENIX_EVALUATOR_NAMES.relevance,
      PHOENIX_EVALUATOR_NAMES.faithfulness,
      PHOENIX_EVALUATOR_NAMES.hallucination,
    ]);
  });

  it('processes records concurrently while preserving annotation order', async () => {
    const recordOne = createPreparedEvalRecord('span-1', 'SELECT 1', [
      'relevance',
      'faithfulness',
      'hallucination',
    ]);
    const recordTwo = createPreparedEvalRecord('span-2', 'SELECT 2', [
      'relevance',
      'faithfulness',
      'hallucination',
    ]);

    const summary = await evaluatePhoenixRecords(
      [recordOne, recordTwo],
      {
        relevance: {
          name: PHOENIX_EVALUATOR_NAMES.relevance,
          evaluate: jest.fn().mockImplementation(async (record: PhoenixEvalRecord) => {
            if (record.spanId === 'span-1') {
              await sleep(20);
            }

            return {
              label: 'relevant',
              score: 1,
              explanation: `Relevant for ${record.spanId}.`,
            };
          }),
        },
        faithfulness: {
          name: PHOENIX_EVALUATOR_NAMES.faithfulness,
          evaluate: jest.fn().mockResolvedValue({
            label: 'faithful',
            score: 1,
            explanation: 'Faithful SQL.',
          }),
        },
        hallucination: {
          name: PHOENIX_EVALUATOR_NAMES.hallucination,
          evaluate: jest.fn().mockResolvedValue({
            label: 'factual',
            score: 1,
            explanation: 'Grounded SQL.',
          }),
        },
      },
      {
        concurrency: 2,
        judgeConcurrency: 6,
      },
    );

    expect(summary.perEvaluator.relevance).toEqual({
      passed: 2,
      failed: 0,
      errored: 0,
      total: 2,
    });
    expect(summary.annotations.map((annotation) => annotation.spanId)).toEqual([
      'span-1',
      'span-1',
      'span-1',
      'span-2',
      'span-2',
      'span-2',
    ]);
  });

  it('builds an execution plan that reevaluates every matched record', () => {
    const plan = buildPhoenixEvalExecutionPlan(
      [
        createEvalRecord('span-1', 'SELECT 1'),
        createEvalRecord('span-2', 'SELECT 2'),
        createEvalRecord('span-3', 'SELECT 3'),
        createEvalRecord('span-4', 'SELECT 4'),
      ],
    );

    expect(plan.matchedRecords).toBe(4);
    expect(plan.skippedCompleteRecords).toBe(0);
    expect(plan.pendingRecords).toBe(4);
    expect(plan.partialRecords).toBe(0);
    expect(plan.records).toEqual([
      createPreparedEvalRecord('span-1', 'SELECT 1', [
        'relevance',
        'faithfulness',
        'hallucination',
      ]),
      createPreparedEvalRecord('span-2', 'SELECT 2', [
        'relevance',
        'faithfulness',
        'hallucination',
      ]),
      createPreparedEvalRecord('span-3', 'SELECT 3', [
        'relevance',
        'faithfulness',
        'hallucination',
      ]),
      createPreparedEvalRecord('span-4', 'SELECT 4', [
        'relevance',
        'faithfulness',
        'hallucination',
      ]),
    ]);
  });

  it('groups non-passing annotations back to prompts in record order', () => {
    const failures = buildPhoenixEvalPromptFailures(
      [
        createPreparedEvalRecord('span-1', 'SELECT 1', ['relevance'], 'Repeated prompt'),
        createPreparedEvalRecord(
          'span-2',
          'SELECT 2',
          ['relevance', 'faithfulness'],
          'Repeated prompt',
        ),
        createPreparedEvalRecord('span-3', undefined, ['hallucination'], 'Different prompt'),
      ],
      [
        buildSpanAnnotation(
          'span-2',
          PHOENIX_EVALUATOR_NAMES.relevance,
          'irrelevant',
          'failed',
          'Selected schema context misses the requested tables.',
        ),
        buildSpanAnnotation(
          'span-1',
          PHOENIX_EVALUATOR_NAMES.relevance,
          'relevant',
          'passed',
          'Schema context is relevant.',
        ),
        buildSpanAnnotation(
          'span-3',
          PHOENIX_EVALUATOR_NAMES.hallucination,
          'errored',
          undefined,
          'Missing normalized SQL output for Phoenix hallucination evaluation.',
        ),
        buildSpanAnnotation(
          'span-2',
          PHOENIX_EVALUATOR_NAMES.faithfulness,
          'faithful',
          'passed',
          'Faithful SQL.',
        ),
      ],
    );

    expect(failures).toEqual([
      {
        spanId: 'span-2',
        prompt: 'Repeated prompt',
        issues: [
          {
            evaluatorName: PHOENIX_EVALUATOR_NAMES.relevance,
            status: 'failed',
            label: 'irrelevant',
            explanation: 'Selected schema context misses the requested tables.',
          },
        ],
      },
      {
        spanId: 'span-3',
        prompt: 'Different prompt',
        issues: [
          {
            evaluatorName: PHOENIX_EVALUATOR_NAMES.hallucination,
            status: 'errored',
            label: 'errored',
            explanation: 'Missing normalized SQL output for Phoenix hallucination evaluation.',
          },
        ],
      },
    ]);
  });

  it('formats failed prompt output with multiple issues and explanation fallback', () => {
    const failures = buildPhoenixEvalPromptFailures(
      [
        createPreparedEvalRecord(
          'span-7',
          'SELECT 7',
          ['faithfulness', 'hallucination'],
          'Prompt line 1\nPrompt line 2',
        ),
      ],
      [
        buildSpanAnnotation(
          'span-7',
          PHOENIX_EVALUATOR_NAMES.faithfulness,
          'unfaithful',
          'failed',
          'SQL omitted the requested date filter.',
        ),
        buildSpanAnnotation(
          'span-7',
          PHOENIX_EVALUATOR_NAMES.hallucination,
          'errored',
          undefined,
          '   ',
        ),
      ],
    );

    expect(failures).toEqual([
      {
        spanId: 'span-7',
        prompt: 'Prompt line 1\nPrompt line 2',
        issues: [
          {
            evaluatorName: PHOENIX_EVALUATOR_NAMES.faithfulness,
            status: 'failed',
            label: 'unfaithful',
            explanation: 'SQL omitted the requested date filter.',
          },
          {
            evaluatorName: PHOENIX_EVALUATOR_NAMES.hallucination,
            status: 'errored',
            label: 'errored',
            explanation: 'No explanation returned.',
          },
        ],
      },
    ]);
    expect(formatPhoenixEvalPromptFailures(failures)).toBe(
      [
        'Failed prompts:',
        '1. Prompt: Prompt line 1',
        '   Prompt line 2',
        '   - faithfulness [failed: unfaithful]: SQL omitted the requested date filter.',
        '   - hallucination [errored]: No explanation returned.',
      ].join('\n'),
    );
  });

  it('retries transient evaluator failures and eventually succeeds', async () => {
    const relevanceEvaluator = {
      name: PHOENIX_EVALUATOR_NAMES.relevance,
      evaluate: jest
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('rate limit'), { status: 429 }))
        .mockRejectedValueOnce(Object.assign(new Error('rate limit'), { status: 429 }))
        .mockResolvedValue({
          label: 'relevant',
          score: 1,
          explanation: 'Recovered after retry.',
        }),
    };

    const summary = await evaluatePhoenixRecords(
      [createPreparedEvalRecord('span-1', 'SELECT 1', ['relevance'])],
      buildEvaluatorSuite(relevanceEvaluator),
      {
        concurrency: 1,
        judgeConcurrency: 1,
      },
    );

    expect(relevanceEvaluator.evaluate).toHaveBeenCalledTimes(3);
    expect(summary.perEvaluator.relevance).toEqual({
      passed: 1,
      failed: 0,
      errored: 0,
      total: 1,
    });
    expect(summary.annotations[0]).toMatchObject({
      name: PHOENIX_EVALUATOR_NAMES.relevance,
      label: 'relevant',
    });
  });

  it('does not retry non-transient evaluator failures', async () => {
    const relevanceEvaluator = {
      name: PHOENIX_EVALUATOR_NAMES.relevance,
      evaluate: jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('bad request'), { status: 400 })),
    };

    const summary = await evaluatePhoenixRecords(
      [createPreparedEvalRecord('span-1', 'SELECT 1', ['relevance'])],
      buildEvaluatorSuite(relevanceEvaluator),
      {
        concurrency: 1,
        judgeConcurrency: 1,
      },
    );

    expect(relevanceEvaluator.evaluate).toHaveBeenCalledTimes(1);
    expect(summary.annotations[0]).toMatchObject({
      name: PHOENIX_EVALUATOR_NAMES.relevance,
      label: 'errored',
      explanation: 'bad request',
    });
  });

  it('produces errored annotations after exhausting transient retries', async () => {
    const relevanceEvaluator = {
      name: PHOENIX_EVALUATOR_NAMES.relevance,
      evaluate: jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('temporarily unavailable'), { status: 503 })),
    };

    const summary = await evaluatePhoenixRecords(
      [createPreparedEvalRecord('span-1', 'SELECT 1', ['relevance'])],
      buildEvaluatorSuite(relevanceEvaluator),
      {
        concurrency: 1,
        judgeConcurrency: 1,
      },
    );

    expect(relevanceEvaluator.evaluate).toHaveBeenCalledTimes(3);
    expect(summary.perEvaluator.relevance).toEqual({
      passed: 0,
      failed: 0,
      errored: 1,
      total: 1,
    });
    expect(summary.annotations[0]).toMatchObject({
      name: PHOENIX_EVALUATOR_NAMES.relevance,
      label: 'errored',
      explanation: 'temporarily unavailable',
    });
  });

  it('parses Phoenix CLI arguments with useful defaults', () => {
    expect(parseWindowHoursArg([])).toBe(24);
    expect(parseConcurrencyArg([])).toBe(DEFAULT_PHOENIX_EVAL_CONCURRENCY);
    expect(parseJudgeConcurrencyArg([])).toBe(DEFAULT_PHOENIX_JUDGE_CONCURRENCY);
    expect(parsePageSizeArg([])).toBe(DEFAULT_PHOENIX_PAGE_SIZE);
    expect(parseMaxRecordsArg([])).toBeUndefined();
  });

  it('parses inline and spaced Phoenix CLI arguments', () => {
    expect(parseWindowHoursArg(['--window-hours=6'])).toBe(6);
    expect(parseConcurrencyArg(['--concurrency', '8'])).toBe(8);
    expect(parseJudgeConcurrencyArg(['--judge-concurrency=12'])).toBe(12);
    expect(parsePageSizeArg(['--page-size=250'])).toBe(250);
    expect(parseMaxRecordsArg(['--max-records', '20'])).toBe(20);
  });

  it('rejects invalid Phoenix CLI arguments', () => {
    expect(() => parseConcurrencyArg(['--concurrency=0'])).toThrow('--concurrency');
    expect(() => parseJudgeConcurrencyArg(['--judge-concurrency', 'abc'])).toThrow(
      '--judge-concurrency',
    );
    expect(() => parsePageSizeArg(['--page-size', 'abc'])).toThrow('--page-size');
    expect(() => parseMaxRecordsArg(['--max-records=-1'])).toThrow('--max-records');
  });

  it('throws when no Phoenix eval spans are found for the selected prompt version', () => {
    expect(() => assertPhoenixEvalRecordsFound([], 'agent_sql_v1')).toThrow(
      'No Phoenix spans matched the selected window and metadata filters for prompt version "agent_sql_v1".',
    );
  });
});

function buildOtlpAttributes(attributes: Record<string, string | boolean>) {
  return Object.entries(attributes).map(([key, value]) => ({
    key,
    value:
      typeof value === 'boolean'
        ? { bool_value: value }
        : { string_value: value },
  }));
}

function createEvalRecord(
  spanId: string,
  normalizedSql?: string,
  prompt = 'Show joined rows',
  rawSql = normalizedSql,
): PhoenixEvalRecord {
  return {
    traceId: `trace-${spanId}`,
    spanId,
    requestText: prompt,
    schemaContextText:
      'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.',
    rawSql,
    normalizedSql,
    app: 'nl2sql-report-generator',
    route: 'v1_reports',
    promptVersion: 'agent_sql_v1',
    model: 'gpt-4.1-mini',
  };
}

function createPreparedEvalRecord(
  spanId: string,
  normalizedSql: string | undefined,
  pendingEvaluators: PhoenixPreparedEvalRecord['pendingEvaluators'],
  prompt?: string,
): PhoenixPreparedEvalRecord {
  return {
    record: createEvalRecord(spanId, normalizedSql, prompt),
    pendingEvaluators,
  };
}

function buildSpanAnnotation(
  spanId: string,
  name: string,
  label: string,
  status?: 'passed' | 'failed' | 'errored',
  explanation?: string,
) {
  return {
    spanId,
    name,
    identifier: name,
    annotatorKind: 'LLM' as const,
    label,
    explanation,
    metadata: status
      ? {
          status,
        }
      : undefined,
  };
}

function buildEvaluatorSuite(
  relevance: PhoenixEvaluatorSuite['relevance'],
): PhoenixEvaluatorSuite {
  return {
    relevance,
    faithfulness: {
      name: PHOENIX_EVALUATOR_NAMES.faithfulness,
      evaluate: jest.fn().mockResolvedValue({
        label: 'faithful',
        score: 1,
        explanation: 'Faithful SQL.',
      }),
    },
    hallucination: {
      name: PHOENIX_EVALUATOR_NAMES.hallucination,
      evaluate: jest.fn().mockResolvedValue({
        label: 'factual',
        score: 1,
        explanation: 'Grounded SQL.',
      }),
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
