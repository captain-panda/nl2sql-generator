import type { EvalCreateParams } from 'openai/resources/evals/evals';
import type { RunCreateParams } from 'openai/resources/evals/runs/runs';

import type { EnvConfig } from '@common/config/env';
import { REPORT_GENERATOR_APP, REPORT_GENERATOR_ROUTE } from '@common/evals/monitoring.constants';

export const MONITORING_EVAL_APP = REPORT_GENERATOR_APP;
export const MONITORING_EVAL_ROUTE = REPORT_GENERATOR_ROUTE;
export const DEFAULT_WINDOW_HOURS = 24;
export const MONITORING_EVAL_NAME = 'NL2SQL response monitor';
export const MONITORING_GRADER_NAME = 'sql_answers_request';

const MONITORING_GRADER_SYSTEM_PROMPT = [
  'You are grading whether stored model output answers a stored natural-language business request.',
  'Return either pass or fail.',
  '1) The request input is a stored wrapper. Extract the real business ask from the line beginning "User question:".',
  '2) Use the line beginning "Report title:" only as secondary context.',
  '3) Ignore wrapper boilerplate such as "Generate SQL and a short summary sentence for the report."',
  '4) The model output may be raw SQL or structured JSON containing fields such as "sql" and "summary". Grade only the SQL.',
  '5) Return fail if you cannot identify SQL in the model output.',
  '6) Return pass only when the SQL plausibly answers the same request and preserves all explicit requirements, including filters, joins, grouping grain, aggregation, sorting, and limits.',
  '7) Return fail for materially wrong scope, missing explicit requirements, wrong aggregation level, wrong join relationship, or invented constraints that were not requested.',
  '8) Do not fail for harmless aliasing, formatting, column order, or other stylistic SQL differences that do not change meaning.',
  '9) Do not judge execution outcomes, syntax-checking outcomes, or downstream system behavior. Judge only request-to-SQL alignment.',
].join('\n');

export interface MonitoringEvalWindow {
  createdAfter: number;
  createdBefore: number;
  windowHours: number;
}

export function buildResponseStorageMetadata(
  promptVersion: string,
  gitSha?: string,
): Record<string, string> {
  const metadata: Record<string, string> = {
    app: MONITORING_EVAL_APP,
    route: MONITORING_EVAL_ROUTE,
    prompt_version: promptVersion,
  };

  const normalizedGitSha = gitSha?.trim();
  if (normalizedGitSha) {
    metadata.git_sha = normalizedGitSha;
  }

  return metadata;
}

export function buildMonitoringEvalCreateParams(): EvalCreateParams {
  return {
    name: MONITORING_EVAL_NAME,
    metadata: {
      app: MONITORING_EVAL_APP,
      route: MONITORING_EVAL_ROUTE,
    },
    data_source_config: {
      type: 'logs',
      metadata: {
        app: MONITORING_EVAL_APP,
        route: MONITORING_EVAL_ROUTE,
      },
    },
    testing_criteria: [
      {
        type: 'label_model',
        name: MONITORING_GRADER_NAME,
        model: 'gpt-4.1',
        labels: ['pass', 'fail'],
        passing_labels: ['pass'],
        input: [
          {
            role: 'system',
            content: MONITORING_GRADER_SYSTEM_PROMPT,
          },
          {
            role: 'user',
            content: [
              'Stored request input:',
              '{{item.input}}',
              '',
              'Stored model output (may be JSON with sql and summary):',
              '{{sample.output_text}}',
            ].join('\n'),
          },
        ],
      },
    ],
  };
}

export function createMonitoringEvalWindow(
  windowHours: number,
  nowMs = Date.now(),
): MonitoringEvalWindow {
  const createdBefore = Math.floor(nowMs / 1000);
  const createdAfter = createdBefore - windowHours * 60 * 60;

  return {
    createdAfter,
    createdBefore,
    windowHours,
  };
}

export function buildMonitoringEvalRunParams(
  window: MonitoringEvalWindow,
  promptVersion: string,
): RunCreateParams {
  return {
    name: `monitor-${promptVersion}-${window.windowHours}h-${window.createdBefore}`,
    metadata: {
      app: MONITORING_EVAL_APP,
      route: MONITORING_EVAL_ROUTE,
      prompt_version: promptVersion,
      window_hours: String(window.windowHours),
    },
    data_source: {
      type: 'responses',
      source: {
        type: 'responses',
        created_after: window.createdAfter,
        created_before: window.createdBefore,
        metadata: {
          app: MONITORING_EVAL_APP,
          route: MONITORING_EVAL_ROUTE,
          prompt_version: promptVersion,
        },
      },
    },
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

export function assertMonitoringEvalRunnable(
  config: Pick<EnvConfig, 'OPENAI_RESPONSES_STORE' | 'OPENAI_MONITORING_EVAL_ID'>,
): string {
  if (!config.OPENAI_RESPONSES_STORE) {
    throw new Error(
      'Monitoring evals require OPENAI_RESPONSES_STORE=true so responses are available in logs.',
    );
  }

  const evalId = config.OPENAI_MONITORING_EVAL_ID?.trim();
  if (!evalId) {
    throw new Error('OPENAI_MONITORING_EVAL_ID is required to run monitoring evals.');
  }

  return evalId;
}

export function isTerminalEvalRunStatus(status: string): boolean {
  return ['completed', 'failed', 'canceled'].includes(status);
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
