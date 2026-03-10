import { Logger } from '@nestjs/common';
import { register } from '@arizeai/phoenix-otel';
import { OpenAIInstrumentation } from '@arizeai/openinference-instrumentation-openai';
import OpenAI from 'openai';

import type { EnvConfig } from '@common/config/env';

const logger = new Logger('PhoenixTelemetry');
const DEFAULT_PHOENIX_BASE_URL = 'http://localhost:6006';
const DEFAULT_PHOENIX_PROJECT = 'nl2sql-report-generator';
let isRegistered = false;

type PhoenixTelemetryConfig = Pick<
  EnvConfig,
  | 'PHOENIX_ENABLED'
  | 'PHOENIX_COLLECTOR_ENDPOINT'
  | 'PHOENIX_HOST'
  | 'PHOENIX_API_KEY'
  | 'PHOENIX_PROJECT'
>;

function toTrimmedString(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function stripCollectorPath(value: string): string {
  return value.replace(/\/v1\/traces\/?$/u, '');
}

export function resolvePhoenixCollectorEndpoint(config: PhoenixTelemetryConfig): string {
  return (
    toTrimmedString(config.PHOENIX_COLLECTOR_ENDPOINT) ??
    toTrimmedString(config.PHOENIX_HOST) ??
    DEFAULT_PHOENIX_BASE_URL
  );
}

export function resolvePhoenixHost(config: PhoenixTelemetryConfig): string {
  return stripCollectorPath(
    toTrimmedString(config.PHOENIX_HOST) ??
      toTrimmedString(config.PHOENIX_COLLECTOR_ENDPOINT) ??
      DEFAULT_PHOENIX_BASE_URL,
  );
}

export function resolvePhoenixProject(config: PhoenixTelemetryConfig): string {
  return toTrimmedString(config.PHOENIX_PROJECT) ?? DEFAULT_PHOENIX_PROJECT;
}

export function registerPhoenixTelemetry(
  config: PhoenixTelemetryConfig,
): void {
  if (!config.PHOENIX_ENABLED || isRegistered) {
    return;
  }

  try {
    const provider = register({
      projectName: resolvePhoenixProject(config),
      url: resolvePhoenixCollectorEndpoint(config),
      apiKey: toTrimmedString(config.PHOENIX_API_KEY),
      batch: true,
      global: true,
    });

    new OpenAIInstrumentation({ tracerProvider: provider }).manuallyInstrument(OpenAI);

    isRegistered = true;
    logger.log(
      `Phoenix tracing enabled for project "${resolvePhoenixProject(config)}" at "${resolvePhoenixHost(config)}".`,
    );
  } catch (error) {
    logger.warn(
      `Phoenix tracing could not be initialized and will be skipped. ${(error as Error).message}`,
    );
  }
}
