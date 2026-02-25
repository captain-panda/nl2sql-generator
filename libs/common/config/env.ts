import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import {
  DEFAULT_MAX_SQL_LIMIT,
  DEFAULT_PGVECTOR_TOP_K,
  DEFAULT_QUERY_TIMEOUT_MS,
} from '@common/constants';
import { splitCsv } from '@common/utils';

const booleanFromString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),

  OPENAI_API_KEY: z.string().min(1),
  OPENAI_MODEL: z.string().min(1).default('gpt-4.1-mini'),
  OPENAI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),

  REDIS_HOST: z.string().min(1).default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),

  PG_HOST: z.string().min(1),
  PG_PORT: z.coerce.number().int().positive().default(5432),
  PG_DATABASE: z.string().min(1),
  PG_USER: z.string().min(1),
  PG_PASSWORD: z.string().min(1),
  PG_SSL: booleanFromString,
  PG_QUERY_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_QUERY_TIMEOUT_MS),

  ALLOWED_REPORT_VIEWS: z.string().min(1),
  PGVECTOR_TOP_K: z.coerce.number().int().positive().default(DEFAULT_PGVECTOR_TOP_K),
  MAX_SQL_LIMIT: z.coerce.number().int().positive().default(DEFAULT_MAX_SQL_LIMIT),

  VIEW_DESCRIPTIONS_JSON: z.string().optional(),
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

  get allowedReportViews(): string[] {
    return splitCsv(this.parsed.ALLOWED_REPORT_VIEWS).map((name) =>
      name.toLowerCase(),
    );
  }
}
