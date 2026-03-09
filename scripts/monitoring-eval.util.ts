import type { EvalCreateParams } from 'openai/resources/evals/evals';
import type { RunCreateParams } from 'openai/resources/evals/runs/runs';

import type { EnvConfig } from '@common/config/env';

export const MONITORING_EVAL_APP = 'nl2sql-report-generator';
export const MONITORING_EVAL_ROUTE = 'v1_reports';
export const DEFAULT_WINDOW_HOURS = 24;
export const MONITORING_EVAL_NAME = 'NL2SQL response monitor';
export const MONITORING_GRADER_NAME = 'sql_answers_request';

const MONITORING_GRADER_SYSTEM_PROMPT = [
  'You are grading whether a generated SQL response appears to answer a natural-language business request.',
  'Return pass only when the generated SQL response is clearly aligned with the request.',
  'Return fail when the response is unrelated, misses required filters, joins, grouping, sorting, or aggregation, or otherwise appears not to satisfy the request.',
  'Do not judge downstream execution outcomes, only the request and the generated SQL response text.',
].join(' ');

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
              'Request:',
              '{{item.input}}',
              '',
              'Generated SQL response:',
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
