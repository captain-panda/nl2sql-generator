import dotenv from 'dotenv';
dotenv.config();

import OpenAI from 'openai';

import { parseEnv } from '@common/config/env';
import { registerPhoenixTelemetry } from '../src/telemetry/phoenix-telemetry';

import {
  assertMonitoringEvalRunnable,
  buildMonitoringEvalRunParams,
  createMonitoringEvalWindow,
  isTerminalEvalRunStatus,
  parseWindowHoursArg,
} from './monitoring-eval.util';

const POLL_INTERVAL_MS = 5_000;
const MAX_POLL_ATTEMPTS = 60;

async function main(): Promise<void> {
  const parsedEnv = parseEnv(process.env);
  registerPhoenixTelemetry(parsedEnv);
  const evalId = assertMonitoringEvalRunnable(parsedEnv);
  const windowHours = parseWindowHoursArg(process.argv.slice(2));
  const window = createMonitoringEvalWindow(windowHours);

  const client = new OpenAI({ apiKey: parsedEnv.OPENAI_API_KEY });

  const run = await client.evals.runs.create(
    evalId,
    buildMonitoringEvalRunParams(window, parsedEnv.OPENAI_PROMPT_VERSION),
  );

  console.log(`Started monitoring eval run: ${run.id}`);
  console.log(`Report URL: ${run.report_url}`);

  const completedRun = await waitForRunCompletion(client, evalId, run.id);

  console.log(`Status: ${completedRun.status}`);
  console.log(`Passed: ${completedRun.result_counts.passed}`);
  console.log(`Failed: ${completedRun.result_counts.failed}`);
  console.log(`Errored: ${completedRun.result_counts.errored}`);
  console.log(`Total: ${completedRun.result_counts.total}`);

  if (completedRun.result_counts.total === 0) {
    throw new Error(
      `No stored responses matched the selected window and metadata filters for prompt version "${parsedEnv.OPENAI_PROMPT_VERSION}".`,
    );
  }

  if (completedRun.status !== 'completed') {
    throw new Error(
      `Monitoring eval run ended with status "${completedRun.status}". Report: ${completedRun.report_url}`,
    );
  }
}

async function waitForRunCompletion(
  client: OpenAI,
  evalId: string,
  runId: string,
) {
  let run = await client.evals.runs.retrieve(runId, { eval_id: evalId });

  for (
    let attempt = 0;
    attempt < MAX_POLL_ATTEMPTS && !isTerminalEvalRunStatus(run.status);
    attempt += 1
  ) {
    await sleep(POLL_INTERVAL_MS);
    run = await client.evals.runs.retrieve(runId, { eval_id: evalId });
  }

  if (!isTerminalEvalRunStatus(run.status)) {
    throw new Error(
      `Monitoring eval run ${run.id} did not reach a terminal state after ${MAX_POLL_ATTEMPTS} polling attempts.`,
    );
  }

  return run;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Failed to run monitoring eval: ${message}`);
  process.exitCode = 1;
});
