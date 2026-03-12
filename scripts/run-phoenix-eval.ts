import dotenv from 'dotenv';
dotenv.config();

import { createClient } from '@arizeai/phoenix-client';
import { openai } from '@ai-sdk/openai';

import { parseEnv } from '@common/config/env';
import {
  resolvePhoenixHost,
  resolvePhoenixProject,
} from '../src/telemetry/phoenix-telemetry';

import {
  assertPhoenixEvalRecordsFound,
  buildPhoenixEvalExecutionPlan,
  buildPhoenixEvalPromptFailures,
  collectPhoenixEvalRecords,
  createPhoenixEvaluatorSuite,
  createPhoenixEvalWindow,
  DEFAULT_PHOENIX_PAGE_SIZE,
  evaluatePhoenixRecords,
  formatPhoenixEvalPromptFailures,
  parseConcurrencyArg,
  parseJudgeConcurrencyArg,
  parseMaxRecordsArg,
  parsePageSizeArg,
  parseWindowHoursArg,
} from './phoenix-eval.util';

const { getSpans, logSpanAnnotations }: typeof import('@arizeai/phoenix-client/dist/src/spans') =
  require('@arizeai/phoenix-client/spans');

async function main(): Promise<void> {
  const startedAt = Date.now();
  const parsedEnv = parseEnv(process.env);
  const host = resolvePhoenixHost(parsedEnv);
  const project = resolvePhoenixProject(parsedEnv);
  const argv = process.argv.slice(2);
  const windowHours = parseWindowHoursArg(argv);
  const concurrency = parseConcurrencyArg(argv);
  const judgeConcurrency = parseJudgeConcurrencyArg(argv);
  const pageSize = parsePageSizeArg(argv);
  const maxRecords = parseMaxRecordsArg(argv);
  const window = createPhoenixEvalWindow(windowHours);

  const client = createClient({
    options: {
      baseUrl: host,
      headers: parsedEnv.PHOENIX_API_KEY
        ? {
            Authorization: `Bearer ${parsedEnv.PHOENIX_API_KEY}`,
          }
        : undefined,
    },
  });

  const fetchSpansStartedAt = Date.now();
  console.log(
    `Fetching Phoenix spans for the last ${window.windowHours} hour(s) from project "${project}" using page size ${pageSize}.`,
  );
  const { spans, pages } = await getAllProjectSpans(client, project, window, pageSize);
  const fetchSpansElapsedMs = Date.now() - fetchSpansStartedAt;
  console.log(`Fetched ${spans.length} span(s) across ${pages} page(s).`);

  const matchedRecords = collectPhoenixEvalRecords(spans, parsedEnv.OPENAI_PROMPT_VERSION);
  assertPhoenixEvalRecordsFound(matchedRecords, parsedEnv.OPENAI_PROMPT_VERSION);

  const executionPlan = buildPhoenixEvalExecutionPlan(matchedRecords);
  const recordsToEvaluate = maxRecords
    ? executionPlan.records.slice(0, maxRecords)
    : executionPlan.records;

  console.log(`Prompt version: ${parsedEnv.OPENAI_PROMPT_VERSION}`);
  console.log(`Matched records: ${executionPlan.matchedRecords}`);
  console.log(`Pending records: ${executionPlan.pendingRecords}`);
  console.log(
    maxRecords
      ? `Evaluating the first ${recordsToEvaluate.length} pending record(s) with record concurrency ${concurrency} and judge concurrency ${judgeConcurrency}.`
      : `Evaluating ${recordsToEvaluate.length} pending record(s) with record concurrency ${concurrency} and judge concurrency ${judgeConcurrency}.`,
  );

  const evaluators = createPhoenixEvaluatorSuite(openai(parsedEnv.PHOENIX_EVAL_MODEL));
  const progressInterval =
    recordsToEvaluate.length > 0
      ? Math.min(25, Math.max(10, Math.ceil(recordsToEvaluate.length / 10)))
      : 0;

  const evaluationStartedAt = Date.now();
  const summary = await evaluatePhoenixRecords(recordsToEvaluate, evaluators, {
    concurrency,
    judgeConcurrency,
    onRecordComplete: ({ completedRecords, totalRecords }) => {
      if (
        progressInterval > 0 &&
        (completedRecords % progressInterval === 0 || completedRecords === totalRecords)
      ) {
        console.log(`Evaluated ${completedRecords}/${totalRecords} pending record(s)...`);
      }
    },
  });
  const evaluationElapsedMs = Date.now() - evaluationStartedAt;

  const uploadStartedAt = Date.now();
  if (summary.annotations.length > 0) {
    await logSpanAnnotations({
      client,
      spanAnnotations: summary.annotations,
    });
  }
  const uploadElapsedMs = Date.now() - uploadStartedAt;

  console.log(`Window: last ${window.windowHours} hour(s)`);
  console.log(`Evaluated records: ${summary.totalRecords}`);
  console.log(`Uploaded annotations: ${summary.annotations.length}`);
  printAggregate('document_relevance', summary.perEvaluator.relevance);
  printAggregate('faithfulness', summary.perEvaluator.faithfulness);
  printAggregate('hallucination', summary.perEvaluator.hallucination);
  const failedPromptReport = formatPhoenixEvalPromptFailures(
    buildPhoenixEvalPromptFailures(recordsToEvaluate, summary.annotations),
  );
  if (failedPromptReport) {
    console.log(failedPromptReport);
  }
  console.log(`Fetch spans time: ${formatDuration(fetchSpansElapsedMs)}`);
  console.log(`Evaluation time: ${formatDuration(evaluationElapsedMs)}`);
  console.log(`Upload time: ${formatDuration(uploadElapsedMs)}`);
  console.log(`Total elapsed: ${formatDuration(Date.now() - startedAt)}`);
}

async function getAllProjectSpans(
  client: ReturnType<typeof createClient>,
  project: string,
  window: ReturnType<typeof createPhoenixEvalWindow>,
  pageSize = DEFAULT_PHOENIX_PAGE_SIZE,
) {
  const spans: Awaited<ReturnType<typeof getSpans>>['spans'] = [];
  let cursor: string | null | undefined;
  let pages = 0;

  do {
    const page = await getSpans({
      client,
      project: { projectName: project },
      startTime: window.startTime,
      endTime: window.endTime,
      cursor,
      limit: pageSize,
    });

    pages += 1;
    spans.push(...page.spans);
    cursor = page.nextCursor;
  } while (cursor);

  return {
    spans,
    pages,
  };
}

function formatDuration(durationMs: number): string {
  return `${(durationMs / 1000).toFixed(2)}s`;
}

function printAggregate(
  name: string,
  aggregate: {
    passed: number;
    failed: number;
    errored: number;
    total: number;
  },
): void {
  console.log(`${name}:`);
  console.log(`  Passed: ${aggregate.passed}`);
  console.log(`  Failed: ${aggregate.failed}`);
  console.log(`  Errored: ${aggregate.errored}`);
  console.log(`  Total: ${aggregate.total}`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Failed to run Phoenix evals: ${message}`);
  process.exitCode = 1;
});
