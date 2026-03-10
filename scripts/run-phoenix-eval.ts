import dotenv from 'dotenv';
dotenv.config();

import { createClient } from '@arizeai/phoenix-client';
import { openai } from '@ai-sdk/openai';

import { parseEnv } from '@common/config/env';
import {
  registerPhoenixTelemetry,
  resolvePhoenixHost,
  resolvePhoenixProject,
} from '../src/telemetry/phoenix-telemetry';

import {
  assertPhoenixEvalRecordsFound,
  collectPhoenixEvalRecords,
  createPhoenixEvaluatorSuite,
  createPhoenixEvalWindow,
  evaluatePhoenixRecords,
  parseWindowHoursArg,
} from './phoenix-eval.util';

const { getSpans, logSpanAnnotations }: typeof import('@arizeai/phoenix-client/dist/src/spans') =
  require('@arizeai/phoenix-client/spans');

async function main(): Promise<void> {
  const parsedEnv = parseEnv(process.env);
  registerPhoenixTelemetry(parsedEnv);
  const host = resolvePhoenixHost(parsedEnv);
  const project = resolvePhoenixProject(parsedEnv);
  const windowHours = parseWindowHoursArg(process.argv.slice(2));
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

  const spans = await getAllProjectSpans(client, project, window);
  const records = collectPhoenixEvalRecords(spans, parsedEnv.OPENAI_PROMPT_VERSION);
  assertPhoenixEvalRecordsFound(records, parsedEnv.OPENAI_PROMPT_VERSION);

  const evaluators = createPhoenixEvaluatorSuite(openai(parsedEnv.PHOENIX_EVAL_MODEL));
  const summary = await evaluatePhoenixRecords(records, evaluators);

  await logSpanAnnotations({
    client,
    spanAnnotations: summary.annotations,
  });

  console.log(`Window: last ${window.windowHours} hour(s)`);
  console.log(`Prompt version: ${parsedEnv.OPENAI_PROMPT_VERSION}`);
  console.log(`Matched spans: ${summary.totalRecords}`);
  printAggregate('document_relevance', summary.perEvaluator.relevance);
  printAggregate('faithfulness', summary.perEvaluator.faithfulness);
  printAggregate('hallucination', summary.perEvaluator.hallucination);
}

async function getAllProjectSpans(
  client: ReturnType<typeof createClient>,
  project: string,
  window: ReturnType<typeof createPhoenixEvalWindow>,
) {
  const spans: Awaited<ReturnType<typeof getSpans>>['spans'] = [];
  let cursor: string | null | undefined;

  do {
    const page = await getSpans({
      client,
      project: { projectName: project },
      startTime: window.startTime,
      endTime: window.endTime,
      cursor,
      limit: 100,
    });

    spans.push(...page.spans);
    cursor = page.nextCursor;
  } while (cursor);

  return spans;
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
