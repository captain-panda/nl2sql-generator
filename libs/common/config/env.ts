import { Injectable, LogLevel } from '@nestjs/common';
import { z } from 'zod';

import {
  DEFAULT_MAX_SQL_LIMIT,
  DEFAULT_PGVECTOR_TOP_K,
  DEFAULT_QUERY_TIMEOUT_MS,
} from '@common/constants';
import { DEFAULT_PHOENIX_EVAL_MODEL } from '@common/evals/phoenix-eval';
import { splitCsv } from '@common/utils';

const SUPPORTED_LOG_LEVELS = [
  'log',
  'error',
  'warn',
  'debug',
  'verbose',
] as const;

const logLevelSchema = z.enum(SUPPORTED_LOG_LEVELS);

const logLevelsFromCsv = z
  .string()
  .default(SUPPORTED_LOG_LEVELS.join(','))
  .transform((value) => splitCsv(value).map((item) => item.toLowerCase()))
  .pipe(z.array(logLevelSchema).min(1));

const booleanFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const optionalTrimmedString = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

const schemaEmbeddingBootstrapModeSchema = z
  .enum(['manual', 'startup'])
  .default('manual');

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),

  LOG_LEVELS: logLevelsFromCsv,
  LOG_PROMPT_TEXT: booleanFromString,
  LOG_RESULT_ROWS: booleanFromString,

  AUTH_JWT_ENABLED: booleanFromString,
  AUTH_JWT_SECRET: optionalTrimmedString,
  AUTH_JWT_ISSUER: optionalTrimmedString,
  AUTH_JWT_AUDIENCE: optionalTrimmedString,

  OPENAI_API_KEY: z.string().min(1),
  OPENAI_MODEL: z.string().min(1).default('gpt-4.1-mini'),
  OPENAI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
  OPENAI_RESPONSES_STORE: booleanFromString,
  OPENAI_PROMPT_VERSION: z.string().min(1).default('agent_sql_v2'),
  OPENAI_MONITORING_EVAL_ID: optionalTrimmedString,

  PHOENIX_ENABLED: booleanFromString,
  PHOENIX_COLLECTOR_ENDPOINT: optionalTrimmedString,
  PHOENIX_HOST: optionalTrimmedString,
  PHOENIX_API_KEY: optionalTrimmedString,
  PHOENIX_PROJECT: optionalTrimmedString,
  PHOENIX_EVAL_MODEL: z.string().min(1).default(DEFAULT_PHOENIX_EVAL_MODEL),

  PG_HOST: z.string().min(1),
  PG_PORT: z.coerce.number().int().positive().default(5432),
  PG_DATABASE: z.string().min(1),
  PG_USER: z.string().min(1),
  PG_PASSWORD: z.string().default(''),
  PG_SSL: booleanFromString,
  PG_QUERY_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_QUERY_TIMEOUT_MS),

  SCHEMA_EMBEDDING_BOOTSTRAP_MODE: schemaEmbeddingBootstrapModeSchema,
  ALLOWED_REPORT_TABLE_SCHEMAS: z.string().min(1).default('*'),
  PGVECTOR_TOP_K: z.coerce.number().int().positive().default(DEFAULT_PGVECTOR_TOP_K),
  MAX_SQL_LIMIT: z.coerce.number().int().positive().default(DEFAULT_MAX_SQL_LIMIT),
}).superRefine((config, ctx) => {
  if (config.AUTH_JWT_ENABLED && !config.AUTH_JWT_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['AUTH_JWT_SECRET'],
      message: 'AUTH_JWT_SECRET is required when AUTH_JWT_ENABLED=true',
    });
  }
});

export type EnvConfig = z.infer<typeof envSchema>;

export function parseEnv(input: NodeJS.ProcessEnv): EnvConfig {
  const parsed = envSchema.safeParse(input);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issueSummary}`);
  }
  return parsed.data;
}

@Injectable()
export class EnvService {
  private readonly parsed = parseEnv(process.env);

  get config(): EnvConfig {
    return this.parsed;
  }

  get allowedReportTableSchemas(): string[] {
    return splitCsv(this.parsed.ALLOWED_REPORT_TABLE_SCHEMAS).map((name) =>
      name.toLowerCase(),
    );
  }

  get logLevels(): LogLevel[] {
    return [...this.parsed.LOG_LEVELS];
  }

  get shouldLogPromptText(): boolean {
    return this.parsed.LOG_PROMPT_TEXT;
  }

  get shouldLogResultRows(): boolean {
    return this.parsed.LOG_RESULT_ROWS;
  }

  get isJwtAuthEnabled(): boolean {
    return this.parsed.AUTH_JWT_ENABLED;
  }

  get jwtSecret(): string | undefined {
    return this.parsed.AUTH_JWT_SECRET;
  }

  get jwtIssuer(): string | undefined {
    return this.parsed.AUTH_JWT_ISSUER;
  }

  get jwtAudience(): string | undefined {
    return this.parsed.AUTH_JWT_AUDIENCE;
  }

  get shouldStoreResponses(): boolean {
    return this.parsed.OPENAI_RESPONSES_STORE;
  }

  get openAiPromptVersion(): string {
    return this.parsed.OPENAI_PROMPT_VERSION;
  }

  get openAiMonitoringEvalId(): string | undefined {
    return this.parsed.OPENAI_MONITORING_EVAL_ID;
  }

  get isPhoenixEnabled(): boolean {
    return this.parsed.PHOENIX_ENABLED;
  }

  get phoenixCollectorEndpoint(): string | undefined {
    return this.parsed.PHOENIX_COLLECTOR_ENDPOINT;
  }

  get phoenixHost(): string | undefined {
    return this.parsed.PHOENIX_HOST;
  }

  get phoenixApiKey(): string | undefined {
    return this.parsed.PHOENIX_API_KEY;
  }

  get phoenixProject(): string | undefined {
    return this.parsed.PHOENIX_PROJECT;
  }

  get phoenixEvalModel(): string {
    return this.parsed.PHOENIX_EVAL_MODEL;
  }

  get schemaEmbeddingBootstrapMode(): 'manual' | 'startup' {
    return this.parsed.SCHEMA_EMBEDDING_BOOTSTRAP_MODE;
  }
}
