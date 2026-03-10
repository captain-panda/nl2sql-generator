import { SchemaContextService } from '@common/data';

import { EmbeddingScriptEnv } from './embedding-script-env';
import {
  applyRefreshSchemaEmbeddingsEnv,
  refreshSchemaEmbeddingsWithEnv,
} from './refresh-schema-embeddings';

const scriptEnv: EmbeddingScriptEnv = {
  parsedEnv: {
    PORT: 3000,
    LOG_LEVELS: ['log', 'error', 'warn', 'debug', 'verbose'],
    LOG_PROMPT_TEXT: false,
    LOG_RESULT_ROWS: false,
    OPENAI_API_KEY: 'test-api-key',
    OPENAI_MODEL: 'gpt-4.1-mini',
    OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
    OPENAI_RESPONSES_STORE: false,
    OPENAI_PROMPT_VERSION: 'agent_sql_v1',
    OPENAI_MONITORING_EVAL_ID: undefined,
    PHOENIX_ENABLED: false,
    PHOENIX_COLLECTOR_ENDPOINT: undefined,
    PHOENIX_HOST: undefined,
    PHOENIX_API_KEY: undefined,
    PHOENIX_PROJECT: undefined,
    PHOENIX_EVAL_MODEL: 'gpt-4.1-mini',
    PG_HOST: 'db-b.internal',
    PG_PORT: 6543,
    PG_DATABASE: 'analytics_b',
    PG_USER: 'runtime_reader',
    PG_PASSWORD: 'runtime-secret',
    PG_SSL: true,
    PG_QUERY_TIMEOUT_MS: 20000,
    SCHEMA_EMBEDDING_BOOTSTRAP_MODE: 'startup',
    ALLOWED_REPORT_TABLE_SCHEMAS: 'public',
    SCHEMA_SUMMARY_MAP: {},
    PGVECTOR_TOP_K: 8,
    MAX_SQL_LIMIT: 1000,
  },
  runtimeUser: 'runtime_reader',
  runtimePassword: 'runtime-secret',
  effectiveEmbeddingUser: 'embedding_admin',
  effectiveEmbeddingPassword: 'embedding-secret',
  usesDedicatedEmbeddingCredential: true,
  psqlSslMode: 'require',
};

describe('applyRefreshSchemaEmbeddingsEnv', () => {
  it('overrides PG credentials for refresh and forces manual bootstrap mode', () => {
    const targetEnv: NodeJS.ProcessEnv = {
      PG_HOST: 'db-b.internal',
      PG_PORT: '6543',
      PG_DATABASE: 'analytics_b',
      PG_USER: 'runtime_reader',
      PG_PASSWORD: 'runtime-secret',
      SCHEMA_EMBEDDING_BOOTSTRAP_MODE: 'startup',
    };

    applyRefreshSchemaEmbeddingsEnv(targetEnv, scriptEnv);

    expect(targetEnv.PG_HOST).toBe('db-b.internal');
    expect(targetEnv.PG_DATABASE).toBe('analytics_b');
    expect(targetEnv.PG_USER).toBe('embedding_admin');
    expect(targetEnv.PG_PASSWORD).toBe('embedding-secret');
    expect(targetEnv.SCHEMA_EMBEDDING_BOOTSTRAP_MODE).toBe('manual');
  });
});

describe('refreshSchemaEmbeddingsWithEnv', () => {
  it('applies overrides for the run, invokes the schema refresh, and restores env state', async () => {
    const refreshSchemaEmbeddings = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    const close = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    const createApplicationContext = jest
      .fn()
      .mockResolvedValue({
        get: jest.fn().mockImplementation((typeOrToken: unknown) => {
          expect(typeOrToken).toBe(SchemaContextService);
          return { refreshSchemaEmbeddings };
        }),
        close,
      });
    const targetEnv: NodeJS.ProcessEnv = {
      PG_USER: 'runtime_reader',
      PG_PASSWORD: 'runtime-secret',
      SCHEMA_EMBEDDING_BOOTSTRAP_MODE: 'startup',
    };
    const logger = { log: jest.fn<void, [string]>() };

    await refreshSchemaEmbeddingsWithEnv(scriptEnv, {
      createApplicationContext,
      logger,
      targetEnv,
    });

    expect(createApplicationContext).toHaveBeenCalled();
    expect(refreshSchemaEmbeddings).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(targetEnv.PG_USER).toBe('runtime_reader');
    expect(targetEnv.PG_PASSWORD).toBe('runtime-secret');
    expect(targetEnv.SCHEMA_EMBEDDING_BOOTSTRAP_MODE).toBe('startup');
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('Refreshing schema embeddings on db-b.internal:6543/analytics_b.'),
    );
  });

  it('restores unset env variables after the refresh run', async () => {
    const refreshSchemaEmbeddings = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    const targetEnv: NodeJS.ProcessEnv = {};

    await refreshSchemaEmbeddingsWithEnv(scriptEnv, {
      createApplicationContext: async () => ({
        get: () =>
          ({ refreshSchemaEmbeddings } as unknown as SchemaContextService),
        close: async () => undefined,
      }),
      logger: { log: jest.fn() },
      targetEnv,
    });

    expect(refreshSchemaEmbeddings).toHaveBeenCalled();
    expect(targetEnv.PG_USER).toBeUndefined();
    expect(targetEnv.PG_PASSWORD).toBeUndefined();
    expect(targetEnv.SCHEMA_EMBEDDING_BOOTSTRAP_MODE).toBeUndefined();
  });
});
