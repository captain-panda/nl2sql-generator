import { Injectable, LogLevel } from '@nestjs/common';
import { z } from 'zod';

import {
  DEFAULT_MAX_SQL_LIMIT,
  DEFAULT_PGVECTOR_TOP_K,
  DEFAULT_QUERY_TIMEOUT_MS,
} from '@common/constants';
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

const schemaEmbeddingBootstrapModeSchema = z
  .enum(['manual', 'startup'])
  .default('manual');

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),

  LOG_LEVELS: logLevelsFromCsv,
  LOG_PROMPT_TEXT: booleanFromString,
  LOG_RESULT_ROWS: booleanFromString,

  OPENAI_API_KEY: z.string().min(1),
  OPENAI_MODEL: z.string().min(1).default('gpt-4.1-mini'),
  OPENAI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),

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

  get schemaEmbeddingBootstrapMode(): 'manual' | 'startup' {
    return this.parsed.SCHEMA_EMBEDDING_BOOTSTRAP_MODE;
  }
}
