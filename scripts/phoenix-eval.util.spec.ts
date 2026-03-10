import { openai } from '@ai-sdk/openai';

import {
  PHOENIX_EVAL_ATTRIBUTE_KEYS,
  PHOENIX_EVAL_SPAN_NAME,
  PHOENIX_EVAL_SPAN_TYPE,
  type PhoenixEvalRecord,
} from '@common/evals/phoenix-eval';

import {
  assertPhoenixEvalRecordsFound,
  createPhoenixEvaluatorSuite,
  evaluatePhoenixRecords,
  extractPhoenixEvalRecord,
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
      output: 'rawSql',
    });
    expect((evaluators.hallucination as any).inputMapping).toEqual({
      input: 'requestText',
      context: 'schemaContextText',
      output: 'rawSql',
    });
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
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.requestText]:
          'Report title: Join report\nUser question: Show joined rows',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.schemaContextText]:
          'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]: 'SELECT 1',
        [PHOENIX_EVAL_ATTRIBUTE_KEYS.success]: true,
      }),
    });

    expect(record).toEqual({
      traceId: 'trace-123',
      spanId: 'span-123',
      requestText: 'Report title: Join report\nUser question: Show joined rows',
      schemaContextText:
        'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.',
      rawSql: 'SELECT 1',
      app: 'nl2sql-report-generator',
      route: 'v1_reports',
      promptVersion: 'agent_sql_v1',
      gitSha: 'abc123',
      model: 'gpt-4.1-mini',
      success: true,
    });
  });

  it('marks faithfulness and hallucination as errored when raw sql is missing', async () => {
    const summary = await evaluatePhoenixRecords(
      [
        {
          traceId: 'trace-1',
          spanId: 'span-1',
          requestText: 'Report title: Join report\nUser question: Show joined rows',
          schemaContextText:
            'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.',
          app: 'nl2sql-report-generator',
          route: 'v1_reports',
          promptVersion: 'agent_sql_v1',
          model: 'gpt-4.1-mini',
        },
      ],
      {
        relevance: {
          name: 'document_relevance',
          evaluate: jest.fn().mockResolvedValue({
            label: 'relevant',
            score: 1,
            explanation: 'Schema context is relevant.',
          }),
        },
        faithfulness: {
          name: 'faithfulness',
          evaluate: jest.fn(),
        },
        hallucination: {
          name: 'hallucination',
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
      name: 'faithfulness',
      label: 'errored',
    });
    expect(summary.annotations[2]).toMatchObject({
      name: 'hallucination',
      label: 'errored',
    });
  });

  it('marks evaluator failures as errored and preserves other evaluator results', async () => {
    const record: PhoenixEvalRecord = {
      traceId: 'trace-1',
      spanId: 'span-1',
      requestText: 'Report title: Join report\nUser question: Show joined rows',
      schemaContextText:
        'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.',
      rawSql: 'SELECT 1',
      app: 'nl2sql-report-generator',
      route: 'v1_reports',
      promptVersion: 'agent_sql_v1',
      model: 'gpt-4.1-mini',
    };

    const summary = await evaluatePhoenixRecords(
      [record],
      {
        relevance: {
          name: 'document_relevance',
          evaluate: jest.fn().mockResolvedValue({
            label: 'unrelated',
            score: 0,
            explanation: 'Wrong schema context.',
          }),
        },
        faithfulness: {
          name: 'faithfulness',
          evaluate: jest.fn().mockRejectedValue(new Error('LLM judge timeout')),
        },
        hallucination: {
          name: 'hallucination',
          evaluate: jest.fn().mockResolvedValue({
            label: 'factual',
            score: 0,
            explanation: 'SQL stays within context.',
          }),
        },
      },
    );

    expect(summary.perEvaluator.relevance).toEqual({
      passed: 0,
      failed: 1,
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
      passed: 1,
      failed: 0,
      errored: 0,
      total: 1,
    });
    expect(summary.annotations[1]).toMatchObject({
      name: 'faithfulness',
      label: 'errored',
      explanation: 'LLM judge timeout',
    });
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
