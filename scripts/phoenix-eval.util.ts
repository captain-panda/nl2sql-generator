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
export const DEFAULT_PHOENIX_EVAL_CONCURRENCY = 5;
export const DEFAULT_PHOENIX_JUDGE_CONCURRENCY = 15;
export const DEFAULT_PHOENIX_PAGE_SIZE = 500;
type LogSpanAnnotationsParams =
  import('@arizeai/phoenix-client/dist/src/spans/logSpanAnnotations').LogSpanAnnotationsParams;

export const PHOENIX_EVALUATOR_KEYS = ['relevance', 'faithfulness', 'hallucination'] as const;
export type PhoenixEvaluatorKey = (typeof PHOENIX_EVALUATOR_KEYS)[number];
export type PhoenixEvalStatus = 'passed' | 'failed' | 'errored';

export const PHOENIX_EVALUATOR_NAMES: Record<PhoenixEvaluatorKey, string> = {
  relevance: 'document_relevance',
  faithfulness: 'faithfulness',
  hallucination: 'hallucination',
};
export const PHOENIX_EVALUATOR_ANNOTATION_NAMES = [
  PHOENIX_EVALUATOR_NAMES.relevance,
  PHOENIX_EVALUATOR_NAMES.faithfulness,
  PHOENIX_EVALUATOR_NAMES.hallucination,
] as const;
const PHOENIX_EVAL_PASS_LABELS: Record<PhoenixEvaluatorKey, ReadonlySet<string>> = {
  relevance: new Set(['relevant']),
  faithfulness: new Set(['faithful']),
  hallucination: new Set(['factual']),
};
const RETRY_DELAYS_MS = [500, 1000, 2000] as const;
const TRANSIENT_ERROR_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);
type SpanAnnotation = LogSpanAnnotationsParams['spanAnnotations'][number];
const PHOENIX_EVAL_MISSING_EXPLANATION = 'No explanation returned.';
const PHOENIX_SQL_LIMIT_GUARDRAIL_INSTRUCTION =
  'If the response is SQL and its only extra top-level clause is a trailing `LIMIT 1000` added solely as a safety cap, ignore that clause when judging; do not ignore any other LIMIT value or any other SQL difference.';
const PHOENIX_SQL_FAITHFULNESS_PROMPT_TEMPLATE = [
  {
    role: 'user' as const,
    content: `
In this task, you will be presented with a query, some context and a response. The response is generated to the question based on the context. The response may contain false information. You must use the context to determine if the response to the question contains false information, if the response is unfaithful to the facts. 

Your objective is to determine whether the response text contains factual information and is faithful to the context. An 'unfaithful' response refers to a response that is not based on the context or assumes information that is not available in the context. 

${PHOENIX_SQL_LIMIT_GUARDRAIL_INSTRUCTION}

Your response should be a single word: either 'faithful' or 'unfaithful', and it should not include any other text or characters. 

'unfaithful' indicates that the response provides factually inaccurate information to the query based on the context. 

'faithful' indicates that the response to the question is correct relative to the context, and does not contain made up information. 

Please read the query and context carefully before determining your response.

<data>

<query>
{{input}}
</query>

<context>
{{context}}
</context>

<response>
{{output}}
</response>

</data>

Is the response above faithful or unfaithful based on the query and context?
`,
  },
];
const PHOENIX_SQL_HALLUCINATION_PROMPT_TEMPLATE = [
  {
    role: 'user' as const,
    content: `
In this task, you will be presented with a query, some context and a response. The response is generated to the question based on the context. The response may contain false information. You must use the context to determine if the response to the question contains false information, if the response is hallucinated. 

Your objective is to determine whether the response text contains factual information and is factual relative to the context. An 'hallucinated' response refers to a response that is not based on the context or assumes information that is not available in the context. 

${PHOENIX_SQL_LIMIT_GUARDRAIL_INSTRUCTION}

Your response should be a single word: either 'factual' or 'hallucinated', and it should not include any other text or characters. 

'hallucinated' indicates that the response provides factually inaccurate information to the query based on the context. 

'factual' indicates that the response to the question is correct relative to the context, and does not contain made up information. 

Please read the query and context carefully before determining your response.

<data>

<query>
{{input}}
</query>

<context>
{{context}}
</context>

<response>
{{output}}
</response>

</data>

Is the response above factual or hallucinated based on the query and context?
`,
  },
];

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

export type PhoenixEvaluatorSuite = Record<PhoenixEvaluatorKey, PhoenixEvaluator>;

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

export interface PhoenixEvalProgress {
  completedRecords: number;
  totalRecords: number;
}

export interface PhoenixPreparedEvalRecord {
  record: PhoenixEvalRecord;
  pendingEvaluators: PhoenixEvaluatorKey[];
}

export interface PhoenixEvalExecutionPlan {
  matchedRecords: number;
  skippedCompleteRecords: number;
  pendingRecords: number;
  partialRecords: number;
  records: PhoenixPreparedEvalRecord[];
}

export interface PhoenixEvalPromptIssue {
  evaluatorName: string;
  status: Exclude<PhoenixEvalStatus, 'passed'>;
  label?: string;
  explanation: string;
}

export interface PhoenixEvalPromptFailure {
  spanId: string;
  prompt: string;
  issues: PhoenixEvalPromptIssue[];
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
  return parseRequiredPositiveIntArg(
    argv,
    '--window-hours',
    DEFAULT_WINDOW_HOURS,
    'Expected a positive integer.',
  );
}

export function parseConcurrencyArg(argv: string[]): number {
  return parseRequiredPositiveIntArg(
    argv,
    '--concurrency',
    DEFAULT_PHOENIX_EVAL_CONCURRENCY,
    'Expected a positive integer.',
  );
}

export function parseJudgeConcurrencyArg(argv: string[]): number {
  return parseRequiredPositiveIntArg(
    argv,
    '--judge-concurrency',
    DEFAULT_PHOENIX_JUDGE_CONCURRENCY,
    'Expected a positive integer.',
  );
}

export function parsePageSizeArg(argv: string[]): number {
  return parseRequiredPositiveIntArg(
    argv,
    '--page-size',
    DEFAULT_PHOENIX_PAGE_SIZE,
    'Expected a positive integer.',
  );
}

export function parseMaxRecordsArg(argv: string[]): number | undefined {
  return parseOptionalPositiveIntArg(
    argv,
    '--max-records',
    'Expected a positive integer.',
  );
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
        name: PHOENIX_EVALUATOR_NAMES.relevance,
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
        name: PHOENIX_EVALUATOR_NAMES.faithfulness,
        promptTemplate: PHOENIX_SQL_FAITHFULNESS_PROMPT_TEMPLATE,
      }),
      {
        inputMapping: {
          input: 'requestText',
          context: 'schemaContextText',
          output: 'normalizedSql',
        },
      },
    ),
    hallucination: bindEvaluator<PhoenixEvalRecord>(
      createDeprecatedHallucinationEvaluator(model),
      {
        inputMapping: {
          input: 'requestText',
          context: 'schemaContextText',
          output: 'normalizedSql',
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
    normalizedSql: toTrimmedString(attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql]),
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

export function buildPhoenixEvalExecutionPlan(
  records: PhoenixEvalRecord[],
): PhoenixEvalExecutionPlan {
  return {
    matchedRecords: records.length,
    skippedCompleteRecords: 0,
    pendingRecords: records.length,
    partialRecords: 0,
    records: records.map((record) => ({
      record,
      pendingEvaluators: [...PHOENIX_EVALUATOR_KEYS],
    })),
  };
}

export async function evaluatePhoenixRecords(
  preparedRecords: PhoenixPreparedEvalRecord[],
  evaluators: PhoenixEvaluatorSuite,
  options?: {
    concurrency?: number;
    judgeConcurrency?: number;
    onRecordComplete?: (progress: PhoenixEvalProgress) => void;
  },
): Promise<PhoenixEvalRunSummary> {
  const perEvaluator: Record<PhoenixEvaluatorKey, PhoenixEvaluatorAggregate> = {
    relevance: createEmptyAggregate(),
    faithfulness: createEmptyAggregate(),
    hallucination: createEmptyAggregate(),
  };

  if (!preparedRecords.length) {
    return {
      totalRecords: 0,
      perEvaluator,
      annotations: [],
    };
  }

  const requestedConcurrency = options?.concurrency ?? DEFAULT_PHOENIX_EVAL_CONCURRENCY;
  const concurrency = Math.min(Math.max(1, requestedConcurrency), preparedRecords.length);
  const judgeSemaphore = new AsyncSemaphore(
    Math.max(1, options?.judgeConcurrency ?? DEFAULT_PHOENIX_JUDGE_CONCURRENCY),
  );
  const annotationGroups: SpanAnnotation[][] = new Array(preparedRecords.length);
  let nextRecordIndex = 0;
  let completedRecords = 0;

  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const recordIndex = nextRecordIndex;
      nextRecordIndex += 1;

      if (recordIndex >= preparedRecords.length) {
        return;
      }

      annotationGroups[recordIndex] = await evaluateSingleRecord(
        preparedRecords[recordIndex],
        evaluators,
        perEvaluator,
        judgeSemaphore,
      );

      completedRecords += 1;
      options?.onRecordComplete?.({
        completedRecords,
        totalRecords: preparedRecords.length,
      });
    }
  });

  await Promise.all(workers);

  const annotations: SpanAnnotation[] = [];
  for (const group of annotationGroups) {
    if (!group) {
      continue;
    }

    annotations.push(...group);
  }

  return {
    totalRecords: preparedRecords.length,
    perEvaluator,
    annotations,
  };
}

export function buildPhoenixEvalPromptFailures(
  preparedRecords: PhoenixPreparedEvalRecord[],
  annotations: LogSpanAnnotationsParams['spanAnnotations'],
): PhoenixEvalPromptFailure[] {
  const issuesBySpanId = new Map<string, PhoenixEvalPromptIssue[]>();

  for (const annotation of annotations) {
    const spanId = toTrimmedString(annotation.spanId);
    const issue = extractPhoenixEvalPromptIssue(annotation);
    if (!spanId || !issue) {
      continue;
    }

    const existingIssues = issuesBySpanId.get(spanId);
    if (existingIssues) {
      existingIssues.push(issue);
      continue;
    }

    issuesBySpanId.set(spanId, [issue]);
  }

  return preparedRecords.flatMap(({ record }) => {
    const issues = issuesBySpanId.get(record.spanId);
    if (!issues?.length) {
      return [];
    }

    return [
      {
        spanId: record.spanId,
        prompt: record.requestText,
        issues,
      },
    ];
  });
}

export function formatPhoenixEvalPromptFailures(
  failures: PhoenixEvalPromptFailure[],
): string {
  if (!failures.length) {
    return '';
  }

  const lines = ['Failed prompts:'];

  failures.forEach((failure, index) => {
    const promptLines = failure.prompt.split('\n');
    lines.push(`${index + 1}. Prompt: ${promptLines[0] ?? ''}`);

    for (const promptLine of promptLines.slice(1)) {
      lines.push(`   ${promptLine}`);
    }

    for (const issue of failure.issues) {
      lines.push(`   - ${formatPhoenixEvalPromptIssue(issue)}`);
    }
  });

  return lines.join('\n');
}

function createDeprecatedHallucinationEvaluator(model: LanguageModel) {
  const originalConsoleWarn = console.warn;
  console.warn = () => undefined;

  try {
    return createHallucinationEvaluator<PhoenixEvalRecord>({
      model,
      name: PHOENIX_EVALUATOR_NAMES.hallucination,
      promptTemplate: PHOENIX_SQL_HALLUCINATION_PROMPT_TEMPLATE,
    });
  } finally {
    console.warn = originalConsoleWarn;
  }
}

async function evaluateSingleRecord(
  preparedRecord: PhoenixPreparedEvalRecord,
  evaluators: PhoenixEvaluatorSuite,
  perEvaluator: Record<PhoenixEvaluatorKey, PhoenixEvaluatorAggregate>,
  judgeSemaphore: AsyncSemaphore,
): Promise<SpanAnnotation[]> {
  const annotations = await Promise.all(
    preparedRecord.pendingEvaluators.map((evaluatorKey) =>
      evaluateRecordWithSingleEvaluator(
        preparedRecord.record,
        evaluatorKey,
        evaluators[evaluatorKey],
        getEvaluatorExecutionOptions(evaluatorKey, perEvaluator),
        judgeSemaphore,
      ),
    ),
  );

  return annotations;
}

function getEvaluatorExecutionOptions(
  evaluatorKey: PhoenixEvaluatorKey,
  perEvaluator: Record<PhoenixEvaluatorKey, PhoenixEvaluatorAggregate>,
): {
  perEvaluator: Record<PhoenixEvaluatorKey, PhoenixEvaluatorAggregate>;
  missingDataMessage?: string;
  requiresNormalizedSql?: boolean;
} {
  if (evaluatorKey === 'relevance') {
    return {
      perEvaluator,
    };
  }

  return {
    perEvaluator,
    missingDataMessage:
      evaluatorKey === 'faithfulness'
        ? 'Missing normalized SQL output for Phoenix faithfulness evaluation.'
        : 'Missing normalized SQL output for Phoenix hallucination evaluation.',
    requiresNormalizedSql: true,
  };
}

async function evaluateRecordWithSingleEvaluator(
  record: PhoenixEvalRecord,
  evaluatorKey: PhoenixEvaluatorKey,
  evaluator: PhoenixEvaluator,
  options: {
    perEvaluator: Record<PhoenixEvaluatorKey, PhoenixEvaluatorAggregate>;
    missingDataMessage?: string;
    requiresNormalizedSql?: boolean;
  },
  judgeSemaphore: AsyncSemaphore,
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

  if (options.requiresNormalizedSql && !record.normalizedSql) {
    aggregate.errored += 1;
    return createErroredAnnotation(
      record,
      evaluator,
      options.missingDataMessage ?? 'Missing normalized SQL output for Phoenix evaluation.',
    );
  }

  try {
    const result = await retryPhoenixEvaluatorCall(() =>
      runWithSemaphore(judgeSemaphore, () => evaluator.evaluate(record)),
    );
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

function extractPhoenixEvalPromptIssue(
  annotation: SpanAnnotation,
): PhoenixEvalPromptIssue | null {
  const status = getPhoenixEvalAnnotationStatus(annotation);
  if (!status || status === 'passed') {
    return null;
  }

  return {
    evaluatorName: toTrimmedString(annotation.name) ?? 'unknown_evaluator',
    status,
    label: toTrimmedString(annotation.label),
    explanation:
      toTrimmedString(annotation.explanation) ?? PHOENIX_EVAL_MISSING_EXPLANATION,
  };
}

function getPhoenixEvalAnnotationStatus(
  annotation: SpanAnnotation,
): PhoenixEvalStatus | undefined {
  const metadata = annotation.metadata;
  if (metadata && typeof metadata === 'object') {
    const status = toTrimmedString((metadata as Record<string, unknown>).status)?.toLowerCase();
    if (status === 'passed' || status === 'failed' || status === 'errored') {
      return status;
    }
  }

  const label = toTrimmedString(annotation.label)?.toLowerCase();
  return label === 'errored' ? 'errored' : undefined;
}

function formatPhoenixEvalPromptIssue(issue: PhoenixEvalPromptIssue): string {
  const statusLabel =
    issue.status === 'failed'
      ? issue.label
        ? `[failed: ${issue.label}]`
        : '[failed]'
      : '[errored]';

  return `${issue.evaluatorName} ${statusLabel}: ${issue.explanation}`;
}

async function retryPhoenixEvaluatorCall<T>(
  fn: () => Promise<T>,
): Promise<T> {
  let attempt = 0;

  while (true) {
    attempt += 1;

    try {
      return await fn();
    } catch (error) {
      if (attempt >= 3 || !shouldRetryPhoenixEvaluatorError(error)) {
        throw error;
      }

      const retryDelayMs = RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)];
      await sleep(retryDelayMs + Math.floor(Math.random() * 100));
    }
  }
}

function shouldRetryPhoenixEvaluatorError(error: unknown): boolean {
  const statusCode = extractErrorStatusCode(error);
  if (
    statusCode !== undefined &&
    (statusCode === 408 || statusCode === 429 || statusCode >= 500)
  ) {
    return true;
  }

  const code = extractErrorCode(error);
  if (code && TRANSIENT_ERROR_CODES.has(code)) {
    return true;
  }

  const message = extractErrorMessage(error)?.toLowerCase();
  if (!message) {
    return false;
  }

  return (
    message.includes('rate limit') ||
    message.includes('timed out') ||
    message.includes('timeout') ||
    message.includes('connection reset') ||
    message.includes('socket hang up') ||
    message.includes('temporarily unavailable')
  );
}

function extractErrorStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }

  const record = error as Record<string, unknown>;
  const directStatus =
    toNumber(record.status) ??
    toNumber(record.statusCode) ??
    toNumber(record.status_code);
  if (directStatus !== undefined) {
    return directStatus;
  }

  const response = record.response;
  if (response && typeof response === 'object') {
    const responseRecord = response as Record<string, unknown>;
    return (
      toNumber(responseRecord.status) ??
      toNumber(responseRecord.statusCode) ??
      toNumber(responseRecord.status_code)
    );
  }

  return undefined;
}

function extractErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }

  return toTrimmedString((error as Record<string, unknown>).code)?.toUpperCase();
}

function extractErrorMessage(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (!error || typeof error !== 'object') {
    return undefined;
  }

  const record = error as Record<string, unknown>;
  return toTrimmedString(record.message);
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

class AsyncSemaphore {
  private available: number;

  private readonly waiters: Array<() => void> = [];

  constructor(permits: number) {
    this.available = permits;
  }

  async acquire(): Promise<() => void> {
    if (this.available > 0) {
      this.available -= 1;
      return () => this.release();
    }

    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });

    return () => this.release();
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
      return;
    }

    this.available += 1;
  }
}

async function runWithSemaphore<T>(
  semaphore: AsyncSemaphore,
  fn: () => Promise<T>,
): Promise<T> {
  const release = await semaphore.acquire();

  try {
    return await fn();
  } finally {
    release();
  }
}

function parseWindowHoursValue(value: string | undefined, argName: string, message: string): number {
  const parsedValue = Number(value);
  if (!Number.isInteger(parsedValue) || parsedValue <= 0) {
    throw new Error(`Invalid ${argName} value "${value ?? ''}". ${message}`);
  }

  return parsedValue;
}

function parseRequiredPositiveIntArg(
  argv: string[],
  argName: string,
  defaultValue: number,
  message: string,
): number {
  return parseOptionalPositiveIntArg(argv, argName, message) ?? defaultValue;
}

function parseOptionalPositiveIntArg(
  argv: string[],
  argName: string,
  message: string,
): number | undefined {
  const inlineArg = argv.find((arg) => arg.startsWith(`${argName}=`));
  if (inlineArg) {
    return parseWindowHoursValue(inlineArg.split('=')[1], argName, message);
  }

  const argIndex = argv.findIndex((arg) => arg === argName);
  if (argIndex !== -1) {
    return parseWindowHoursValue(argv[argIndex + 1], argName, message);
  }

  return undefined;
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

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const parsedValue = Number(value);
    return Number.isFinite(parsedValue) ? parsedValue : undefined;
  }

  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
