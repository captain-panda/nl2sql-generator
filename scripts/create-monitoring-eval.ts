import dotenv from 'dotenv';
dotenv.config();

import OpenAI from 'openai';

import { parseEnv } from '@common/config/env';
import { registerPhoenixTelemetry } from '../src/telemetry/phoenix-telemetry';

import { buildMonitoringEvalCreateParams } from './monitoring-eval.util';

async function main(): Promise<void> {
  const parsedEnv = parseEnv(process.env);
  registerPhoenixTelemetry(parsedEnv);
  const client = new OpenAI({ apiKey: parsedEnv.OPENAI_API_KEY });

  const evaluation = await client.evals.create(buildMonitoringEvalCreateParams());

  console.log(`Created monitoring eval: ${evaluation.id}`);
  console.log(`Name: ${evaluation.name}`);
  console.log(
    'Set OPENAI_MONITORING_EVAL_ID to this value before running npm run evals:monitor:run.',
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Failed to create monitoring eval: ${message}`);
  process.exitCode = 1;
});
