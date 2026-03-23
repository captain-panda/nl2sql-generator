import { buildRichSchemaContextText } from '@common/data/schema-context-render.util';
import type { SchemaContextTable, SchemaSummary } from '@common/types';

import { REPORT_GENERATOR_APP, REPORT_GENERATOR_ROUTE } from './monitoring.constants';

export const DEFAULT_PHOENIX_EVAL_MODEL = 'gpt-4.1-mini';
export const PHOENIX_EVAL_SPAN_NAME = 'nl2sql.agent.generate_sql';
export const PHOENIX_EVAL_SPAN_TYPE = 'nl2sql.sql_generation';

export const PHOENIX_EVAL_ATTRIBUTE_KEYS = {
  spanType: 'phoenix.eval.span_type',
  app: 'phoenix.eval.app',
  route: 'phoenix.eval.route',
  promptVersion: 'phoenix.eval.prompt_version',
  gitSha: 'phoenix.eval.git_sha',
  model: 'phoenix.eval.model',
  reportTitle: 'phoenix.eval.report_title',
  selectedSchemas: 'phoenix.eval.selected_schemas',
  selectedTableCount: 'phoenix.eval.selected_table_count',
  requestText: 'phoenix.eval.request_text',
  schemaContextText: 'phoenix.eval.schema_context_text',
  rawSql: 'phoenix.eval.raw_sql',
  normalizedSql: 'phoenix.eval.normalized_sql',
  summary: 'phoenix.eval.summary',
  success: 'phoenix.eval.success',
  errorMessage: 'phoenix.eval.error_message',
} as const;

export interface PhoenixEvalSpanMetadata {
  promptVersion: string;
  model: string;
  gitSha?: string;
}

export interface PhoenixEvalSpanPayload {
  app: string;
  route: string;
  promptVersion: string;
  gitSha?: string;
  model: string;
  reportTitle?: string;
  selectedSchemas?: string;
  selectedTableCount?: number;
  requestText: string;
  schemaContextText: string;
  rawSql?: string;
  normalizedSql?: string;
  success?: boolean;
  summary?: string;
  errorMessage?: string;
}

export type PhoenixEvalRecord = Record<string, unknown> & {
  traceId: string;
  spanId: string;
  requestText: string;
  schemaContextText: string;
  rawSql?: string;
  normalizedSql?: string;
  app: string;
  route: string;
  promptVersion: string;
  gitSha?: string;
  model: string;
  success?: boolean;
};

export interface BuildPhoenixEvalSchemaContextArgs {
  availableTables: SchemaContextTable[];
  schemaSummaries: SchemaSummary[];
}

export interface PhoenixEvalDebugContext {
  reportTitle?: string;
  selectedSchemas?: string[];
  selectedTableCount?: number;
}

export function buildPhoenixEvalRequestText(prompt: string): string {
  return prompt;
}

export function buildPhoenixEvalSchemaContextText({
  availableTables,
  schemaSummaries,
}: BuildPhoenixEvalSchemaContextArgs): string {
  return buildRichSchemaContextText({
    availableTables,
    schemaSummaries,
  });
}

export function buildPhoenixEvalSpanAttributes(
  record: PhoenixEvalSpanPayload,
): Record<string, string | boolean | number> {
  const attributes: Record<string, string | boolean | number> = {
    [PHOENIX_EVAL_ATTRIBUTE_KEYS.spanType]: PHOENIX_EVAL_SPAN_TYPE,
    [PHOENIX_EVAL_ATTRIBUTE_KEYS.app]: record.app,
    [PHOENIX_EVAL_ATTRIBUTE_KEYS.route]: record.route,
    [PHOENIX_EVAL_ATTRIBUTE_KEYS.promptVersion]: record.promptVersion,
    [PHOENIX_EVAL_ATTRIBUTE_KEYS.model]: record.model,
    [PHOENIX_EVAL_ATTRIBUTE_KEYS.requestText]: record.requestText,
    [PHOENIX_EVAL_ATTRIBUTE_KEYS.schemaContextText]: record.schemaContextText,
  };

  if (record.gitSha) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.gitSha] = record.gitSha;
  }

  if (record.reportTitle) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.reportTitle] = record.reportTitle;
  }

  if (record.selectedSchemas) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.selectedSchemas] = record.selectedSchemas;
  }

  if (record.selectedTableCount !== undefined) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.selectedTableCount] = record.selectedTableCount;
  }

  if (record.rawSql) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql] = record.rawSql;
  }

  if (record.normalizedSql) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql] = record.normalizedSql;
  }

  if (record.summary) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.summary] = record.summary;
  }

  if (record.success !== undefined) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.success] = record.success;
  }

  if (record.errorMessage) {
    attributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.errorMessage] = record.errorMessage;
  }

  return attributes;
}

export function createBasePhoenixEvalRecord(
  metadata: PhoenixEvalSpanMetadata,
  requestText: string,
  schemaContextText: string,
  debugContext?: PhoenixEvalDebugContext,
): PhoenixEvalSpanPayload {
  return {
    app: REPORT_GENERATOR_APP,
    route: REPORT_GENERATOR_ROUTE,
    promptVersion: metadata.promptVersion,
    gitSha: normalizeOptionalText(metadata.gitSha),
    model: metadata.model,
    reportTitle: normalizeOptionalText(debugContext?.reportTitle),
    selectedSchemas: normalizeOptionalText(debugContext?.selectedSchemas?.join(', ')),
    selectedTableCount: debugContext?.selectedTableCount,
    requestText,
    schemaContextText,
  };
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
