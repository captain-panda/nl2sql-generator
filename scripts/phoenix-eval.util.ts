import type { LanguageModel } from 'ai';
import {
  bindEvaluator,
  createDocumentRelevanceEvaluator,
  createFaithfulnessEvaluator,
  createHallucinationEvaluator,
  type EvaluationResult,
} from '@arizeai/phoenix-evals';

import type { EnvConfig } from '@common/config/env';
import {
  PHOENIX_EVAL_ATTRIBUTE_KEYS,
  PHOENIX_EVAL_SPAN_NAME,
  PHOENIX_EVAL_SPAN_TYPE,
  type PhoenixEvalRecord,
} from '@common/evals/phoenix-eval';
import { REPORT_GENERATOR_APP, REPORT_GENERATOR_ROUTE } from '@common/evals/monitoring.constants';

export const DEFAULT_WINDOW_HOURS = 24;
type LogSpanAnnotationsParams =
  import('@arizeai/phoenix-client/dist/src/spans/logSpanAnnotations').LogSpanAnnotationsParams;

const PHOENIX_EVAL_PASS_LABELS = {
  relevance: new Set(['relevant']),
  faithfulness: new Set(['faithful']),
  hallucination: new Set(['factual']),
} as const;

export type PhoenixEvaluatorKey = keyof typeof PHOENIX_EVAL_PASS_LABELS;
export type PhoenixEvalStatus = 'passed' | 'failed' | 'errored';
type SpanAnnotation = LogSpanAnnotationsParams['spanAnnotations'][number];

export interface PhoenixEvalWindow {
  startTime: Date;
  endTime: Date;
  windowHours: number;
}

export interface PhoenixEvaluator {
  name: string;
  evaluate(record: PhoenixEvalRecord): Promise<EvaluationResult>;
  inputMapping?: Record<string, unknown>;
}

export interface PhoenixEvaluatorSuite {
  relevance: PhoenixEvaluator;
  faithfulness: PhoenixEvaluator;
  hallucination: PhoenixEvaluator;
}

export interface PhoenixEvaluatorAggregate {
  passed: number;
  failed: number;
  errored: number;
  total: number;
}

export interface PhoenixEvalRunSummary {
  totalRecords: number;
  perEvaluator: Record<PhoenixEvaluatorKey, PhoenixEvaluatorAggregate>;
  annotations: LogSpanAnnotationsParams['spanAnnotations'];
}

type PhoenixOtlpAnyValue = {
  string_value?: string | null;
  bool_value?: boolean | null;
  int_value?: number | string | null;
  double_value?: number | string | null;
  array_value?: {
    values?: Array<PhoenixOtlpAnyValue | null> | null;
  } | null;
};

type PhoenixOtlpAttribute = {
  key?: string | null;
  value?: PhoenixOtlpAnyValue | null;
};

type PhoenixSpanLike = {
  name?: string | null;
  context?: {
    trace_id?: string | null;
    span_id?: string | null;
  } | null;
  attributes?:
    | Record<string, unknown>
    | PhoenixOtlpAttribute[]
    | null;
};

export function createPhoenixEvalWindow(
  windowHours: number,
  nowMs = Date.now(),
): PhoenixEvalWindow {
  return {
    startTime: new Date(nowMs - windowHours * 60 * 60 * 1000),
    endTime: new Date(nowMs),
    windowHours,
  };
}

export function parseWindowHoursArg(argv: string[]): number {
  const inlineArg = argv.find((arg) => arg.startsWith('--window-hours='));
  if (inlineArg) {
    return parseWindowHoursValue(inlineArg.split('=')[1]);
  }

  const argIndex = argv.findIndex((arg) => arg === '--window-hours');
  if (argIndex !== -1) {
    return parseWindowHoursValue(argv[argIndex + 1]);
  }

  return DEFAULT_WINDOW_HOURS;
}

export function assertPhoenixEvalRunnable(
  config: Pick<EnvConfig, 'PHOENIX_HOST' | 'PHOENIX_PROJECT'>,
): { host: string; project: string } {
  const host = config.PHOENIX_HOST?.trim();
  if (!host) {
    throw new Error('PHOENIX_HOST is required to query Phoenix spans.');
  }

  const project = config.PHOENIX_PROJECT?.trim();
  if (!project) {
    throw new Error('PHOENIX_PROJECT is required to query Phoenix spans.');
  }

  return {
    host,
    project,
  };
}

export function createPhoenixEvaluatorSuite(
  model: LanguageModel,
): PhoenixEvaluatorSuite {
  return {
    relevance: bindEvaluator<PhoenixEvalRecord>(
      createDocumentRelevanceEvaluator({
        model,
        name: 'document_relevance',
      }),
      {
        inputMapping: {
          input: 'requestText',
          documentText: 'schemaContextText',
        },
      },
    ),
    faithfulness: bindEvaluator<PhoenixEvalRecord>(
      createFaithfulnessEvaluator({
        model,
        name: 'faithfulness',
      }),
      {
        inputMapping: {
          input: 'requestText',
          context: 'schemaContextText',
          output: 'rawSql',
        },
      },
    ),
    hallucination: bindEvaluator<PhoenixEvalRecord>(
      createDeprecatedHallucinationEvaluator(model),
      {
        inputMapping: {
          input: 'requestText',
          context: 'schemaContextText',
          output: 'rawSql',
        },
      },
    ),
  };
}

export function extractPhoenixEvalRecord(
  span: PhoenixSpanLike,
  promptVersion?: string,
): PhoenixEvalRecord | null {
  if (span.name !== PHOENIX_EVAL_SPAN_NAME) {
    return null;
  }

  const attributes = otlpAttributesToRecord(span.attributes);
  if (attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.spanType] !== PHOENIX_EVAL_SPAN_TYPE) {
    return null;
  }

  const app = toTrimmedString(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.app]);
  const route = toTrimmedString(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.route]);
  const extractedPromptVersion = toTrimmedString(
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.promptVersion],
  );
  if (
    app !== REPORT_GENERATOR_APP ||
    route !== REPORT_GENERATOR_ROUTE ||
    !extractedPromptVersion
  ) {
    return null;
  }

  if (promptVersion && extractedPromptVersion !== promptVersion) {
    return null;
  }

  const traceId = span.context?.trace_id?.trim();
  const spanId = span.context?.span_id?.trim();
  if (!traceId || !spanId) {
    return null;
  }

  return {
    traceId,
    spanId,
    requestText: toTrimmedString(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.requestText]) ?? '',
    schemaContextText:
      toTrimmedString(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.schemaContextText]) ?? '',
    rawSql: toTrimmedString(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]),
    app,
    route,
    promptVersion: extractedPromptVersion,
    gitSha: toTrimmedString(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.gitSha]),
    model: toTrimmedString(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.model]) ?? '',
    success: toBoolean(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.success]),
  };
}

export function collectPhoenixEvalRecords(
  spans: PhoenixSpanLike[],
  promptVersion?: string,
): PhoenixEvalRecord[] {
  return spans
    .map((span) => extractPhoenixEvalRecord(span, promptVersion))
    .filter((record): record is PhoenixEvalRecord => Boolean(record));
}

export function assertPhoenixEvalRecordsFound(
  records: PhoenixEvalRecord[],
  promptVersion: string,
): void {
  if (!records.length) {
    throw new Error(
      `No Phoenix spans matched the selected window and metadata filters for prompt version "${promptVersion}".`,
    );
  }
}

export async function evaluatePhoenixRecords(
  records: PhoenixEvalRecord[],
  evaluators: PhoenixEvaluatorSuite,
): Promise<PhoenixEvalRunSummary> {
  const perEvaluator: Record<PhoenixEvaluatorKey, PhoenixEvaluatorAggregate> = {
    relevance: createEmptyAggregate(),
    faithfulness: createEmptyAggregate(),
    hallucination: createEmptyAggregate(),
  };

  const annotations: SpanAnnotation[] = [];

  for (const record of records) {
    annotations.push(
      await evaluateRecordWithSingleEvaluator(record, 'relevance', evaluators.relevance, {
        perEvaluator,
      }),
    );

    annotations.push(
      await evaluateRecordWithSingleEvaluator(
        record,
        'faithfulness',
        evaluators.faithfulness,
        {
          perEvaluator,
          missingDataMessage: 'Missing raw SQL output for Phoenix faithfulness evaluation.',
          requiresRawSql: true,
        },
      ),
    );

    annotations.push(
      await evaluateRecordWithSingleEvaluator(
        record,
        'hallucination',
        evaluators.hallucination,
        {
          perEvaluator,
          missingDataMessage: 'Missing raw SQL output for Phoenix hallucination evaluation.',
          requiresRawSql: true,
        },
      ),
    );
  }

  return {
    totalRecords: records.length,
    perEvaluator,
    annotations,
  };
}

function createDeprecatedHallucinationEvaluator(model: LanguageModel) {
  const originalConsoleWarn = console.warn;
  console.warn = () => undefined;

  try {
    return createHallucinationEvaluator<PhoenixEvalRecord>({
      model,
      name: 'hallucination',
    });
  } finally {
    console.warn = originalConsoleWarn;
  }
}

async function evaluateRecordWithSingleEvaluator(
  record: PhoenixEvalRecord,
  evaluatorKey: PhoenixEvaluatorKey,
  evaluator: PhoenixEvaluator,
  options: {
    perEvaluator: Record<PhoenixEvaluatorKey, PhoenixEvaluatorAggregate>;
    missingDataMessage?: string;
    requiresRawSql?: boolean;
  },
): Promise<SpanAnnotation> {
  const aggregate = options.perEvaluator[evaluatorKey];
  aggregate.total += 1;

  if (!record.requestText || !record.schemaContextText) {
    aggregate.errored += 1;
    return createErroredAnnotation(
      record,
      evaluator,
      'Missing request or schema context for Phoenix evaluation.',
    );
  }

  if (options.requiresRawSql && !record.rawSql) {
    aggregate.errored += 1;
    return createErroredAnnotation(
      record,
      evaluator,
      options.missingDataMessage ?? 'Missing raw SQL output for Phoenix evaluation.',
    );
  }

  try {
    const result = await evaluator.evaluate(record);
    const status = getPhoenixEvalStatus(evaluatorKey, result);
    aggregate[status] += 1;
    return createResultAnnotation(record, evaluator, result, status);
  } catch (error) {
    aggregate.errored += 1;
    return createErroredAnnotation(
      record,
      evaluator,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function createResultAnnotation(
  record: PhoenixEvalRecord,
  evaluator: PhoenixEvaluator,
  result: EvaluationResult,
  status: Exclude<PhoenixEvalStatus, 'errored'>,
): SpanAnnotation {
  return {
    spanId: record.spanId,
    name: evaluator.name,
    identifier: evaluator.name,
    annotatorKind: 'LLM',
    label: result.label,
    score: result.score,
    explanation: result.explanation,
    metadata: {
      status,
      trace_id: record.traceId,
      prompt_version: record.promptVersion,
      model: record.model,
    },
  };
}

function createErroredAnnotation(
  record: PhoenixEvalRecord,
  evaluator: PhoenixEvaluator,
  explanation: string,
): SpanAnnotation {
  return {
    spanId: record.spanId,
    name: evaluator.name,
    identifier: evaluator.name,
    annotatorKind: 'LLM',
    label: 'errored',
    explanation,
    metadata: {
      status: 'errored',
      trace_id: record.traceId,
      prompt_version: record.promptVersion,
      model: record.model,
    },
  };
}

function getPhoenixEvalStatus(
  evaluatorKey: PhoenixEvaluatorKey,
  result: EvaluationResult,
): Exclude<PhoenixEvalStatus, 'errored'> {
  const label = result.label?.trim().toLowerCase();
  return label && PHOENIX_EVAL_PASS_LABELS[evaluatorKey].has(label)
    ? 'passed'
    : 'failed';
}

function createEmptyAggregate(): PhoenixEvaluatorAggregate {
  return {
    passed: 0,
    failed: 0,
    errored: 0,
    total: 0,
  };
}

function parseWindowHoursValue(value: string | undefined): number {
  const parsedValue = Number(value);
  if (!Number.isInteger(parsedValue) || parsedValue <= 0) {
    throw new Error(
      `Invalid --window-hours value "${value ?? ''}". Expected a positive integer.`,
    );
  }

  return parsedValue;
}

function otlpAttributesToRecord(
  attributes: PhoenixSpanLike['attributes'],
): Record<string, unknown> {
  if (!attributes) {
    return {};
  }

  if (!Array.isArray(attributes)) {
    return attributes;
  }

  const attributeRecord: Record<string, unknown> = {};

  for (const attribute of attributes) {
    const key = attribute?.key?.trim();
    if (!key) {
      continue;
    }

    attributeRecord[key] = otlpAnyValueToPrimitive(attribute.value ?? null);
  }

  return attributeRecord;
}

function otlpAnyValueToPrimitive(
  value: PhoenixOtlpAnyValue | null,
): unknown {
  if (!value) {
    return undefined;
  }

  if (value.string_value !== undefined && value.string_value !== null) {
    return value.string_value;
  }

  if (value.bool_value !== undefined && value.bool_value !== null) {
    return value.bool_value;
  }

  if (value.int_value !== undefined && value.int_value !== null) {
    return Number(value.int_value);
  }

  if (value.double_value !== undefined && value.double_value !== null) {
    return Number(value.double_value);
  }

  if (value.array_value?.values) {
    return value.array_value.values.map((item: PhoenixOtlpAnyValue | null) =>
      otlpAnyValueToPrimitive(item ?? null),
    );
  }

  return undefined;
}

function toTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function toBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'string') {
    if (value === 'true') {
      return true;
    }

    if (value === 'false') {
      return false;
    }
  }

  return undefined;
}
