import { EmbeddingScriptEnv } from './embedding-script-env';
import {
  assertVectorExtensionAvailable,
  buildSetupSchemaEmbeddingsSpawnConfig,
  buildTruncateSchemaEmbeddingsSpawnConfig,
  buildVectorAvailabilityCheckSpawnConfig,
  parseVectorAvailabilityOutput,
  setupSchemaEmbeddingsWithEnv,
} from './setup-schema-embeddings';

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
    SCHEMA_EMBEDDING_BOOTSTRAP_MODE: 'manual',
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

describe('buildSetupSchemaEmbeddingsSpawnConfig', () => {

  it('builds the expected psql command line and runtime grant variable', () => {
    const spawnConfig = buildSetupSchemaEmbeddingsSpawnConfig(
      scriptEnv,
      { PATH: '/usr/bin' },
      '/tmp/create-schema-embeddings.sql',
    );

    expect(spawnConfig.command).toBe('psql');
    expect(spawnConfig.args).toEqual([
      '-h',
      'db-b.internal',
      '-p',
      '6543',
      '-U',
      'embedding_admin',
      '-d',
      'analytics_b',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'runtime_pg_user=runtime_reader',
      '-f',
      '/tmp/create-schema-embeddings.sql',
    ]);
  });

  it('builds the expected truncate command against the same target DB', () => {
    const spawnConfig = buildTruncateSchemaEmbeddingsSpawnConfig(scriptEnv, {
      PATH: '/usr/bin',
      HOME: '/tmp/test-home',
    });

    expect(spawnConfig.command).toBe('psql');
    expect(spawnConfig.args).toEqual([
      '-h',
      'db-b.internal',
      '-p',
      '6543',
      '-U',
      'embedding_admin',
      '-d',
      'analytics_b',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'TRUNCATE TABLE public.report_schema_embeddings',
    ]);
    expect(spawnConfig.env.PGPASSWORD).toBe('embedding-secret');
    expect(spawnConfig.env.PGSSLMODE).toBe('require');
  });

  it('passes through PATH and sets PGPASSWORD and PGSSLMODE for psql', () => {
    const spawnConfig = buildSetupSchemaEmbeddingsSpawnConfig(scriptEnv, {
      PATH: '/usr/bin',
      HOME: '/tmp/test-home',
    });

    expect(spawnConfig.env.PATH).toBe('/usr/bin');
    expect(spawnConfig.env.HOME).toBe('/tmp/test-home');
    expect(spawnConfig.env.PGPASSWORD).toBe('embedding-secret');
    expect(spawnConfig.env.PGSSLMODE).toBe('require');
  });

  it('builds a pgvector availability preflight query against the same target DB', () => {
    const spawnConfig = buildVectorAvailabilityCheckSpawnConfig(scriptEnv, {
      PATH: '/usr/bin',
    });

    expect(spawnConfig.command).toBe('psql');
    expect(spawnConfig.args).toEqual([
      '-h',
      'db-b.internal',
      '-p',
      '6543',
      '-U',
      'embedding_admin',
      '-d',
      'analytics_b',
      '-Atc',
      expect.stringContaining("WHERE name = 'vector'"),
    ]);
    expect(spawnConfig.env.PGPASSWORD).toBe('embedding-secret');
    expect(spawnConfig.env.PGSSLMODE).toBe('require');
  });

  it('parses pgvector availability output and accepts available servers', () => {
    const availability = parseVectorAvailabilityOutput(
      '{"serverVersion":"15.16 (Homebrew)","dataDirectory":"/tmp/pg15","defaultVersion":"0.8.1"}',
    );

    expect(availability).toEqual({
      serverVersion: '15.16 (Homebrew)',
      dataDirectory: '/tmp/pg15',
      defaultVersion: '0.8.1',
    });

    expect(() => assertVectorExtensionAvailable(availability)).not.toThrow();
  });

  it('fails with a clearer message when pgvector is not installed for the server', () => {
    const availability = parseVectorAvailabilityOutput(
      '{"serverVersion":"15.16 (Homebrew)","dataDirectory":"/tmp/pg15","defaultVersion":null}',
    );

    expect(() => assertVectorExtensionAvailable(availability)).toThrow(
      'pgvector extension is not available on PostgreSQL 15.16 (Homebrew)',
    );
  });
});

describe('setupSchemaEmbeddingsWithEnv', () => {
  it('provisions, truncates, and then refreshes embeddings', async () => {
    const runPsql = jest.fn<Promise<void>, [unknown]>().mockResolvedValue(undefined);
    const refreshEmbeddings = jest
      .fn<Promise<void>, [EmbeddingScriptEnv]>()
      .mockResolvedValue(undefined);
    const logger = {
      log: jest.fn<void, [string]>(),
      error: jest.fn<void, [string, string | undefined]>(),
    };

    await setupSchemaEmbeddingsWithEnv(scriptEnv, {
      checkVectorExtensionAvailability: async () => ({
        serverVersion: '15.16 (Homebrew)',
        dataDirectory: '/tmp/pg15',
        defaultVersion: '0.8.1',
      }),
      refreshSchemaEmbeddingsWithEnv: refreshEmbeddings,
      runPsql,
      logger,
    });

    expect(runPsql).toHaveBeenCalledTimes(2);
    expect((runPsql.mock.calls[0]?.[0] as { args: string[] }).args).toContain('-f');
    expect((runPsql.mock.calls[1]?.[0] as { args: string[] }).args).toEqual([
      '-h',
      'db-b.internal',
      '-p',
      '6543',
      '-U',
      'embedding_admin',
      '-d',
      'analytics_b',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'TRUNCATE TABLE public.report_schema_embeddings',
    ]);
    expect(refreshEmbeddings).toHaveBeenCalledWith(scriptEnv);
    expect(logger.log).toHaveBeenCalledWith('Provisioning schema embedding infrastructure.');
    expect(logger.log).toHaveBeenCalledWith('Clearing existing schema embedding rows.');
    expect(logger.log).toHaveBeenCalledWith('Rebuilding schema embeddings.');
  });

  it('stops before refresh when truncate fails', async () => {
    const truncateError = new Error('truncate failed');
    const runPsql = jest
      .fn<Promise<void>, [unknown]>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(truncateError);
    const refreshEmbeddings = jest
      .fn<Promise<void>, [EmbeddingScriptEnv]>()
      .mockResolvedValue(undefined);

    await expect(
      setupSchemaEmbeddingsWithEnv(scriptEnv, {
        checkVectorExtensionAvailability: async () => ({
          serverVersion: '15.16 (Homebrew)',
          dataDirectory: '/tmp/pg15',
          defaultVersion: '0.8.1',
        }),
        refreshSchemaEmbeddingsWithEnv: refreshEmbeddings,
        runPsql,
        logger: {
          log: jest.fn(),
          error: jest.fn(),
        },
      }),
    ).rejects.toThrow(truncateError);

    expect(refreshEmbeddings).not.toHaveBeenCalled();
  });

  it('surfaces rebuild failures after rows were cleared', async () => {
    const refreshError = new Error('refresh failed');
    const runPsql = jest.fn<Promise<void>, [unknown]>().mockResolvedValue(undefined);
    const logger = {
      log: jest.fn<void, [string]>(),
      error: jest.fn<void, [string, string | undefined]>(),
    };

    await expect(
      setupSchemaEmbeddingsWithEnv(scriptEnv, {
        checkVectorExtensionAvailability: async () => ({
          serverVersion: '15.16 (Homebrew)',
          dataDirectory: '/tmp/pg15',
          defaultVersion: '0.8.1',
        }),
        refreshSchemaEmbeddingsWithEnv: async () => {
          throw refreshError;
        },
        runPsql,
        logger,
      }),
    ).rejects.toThrow(refreshError);

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('The embedding table may now be empty.'),
      refreshError.stack,
    );
  });
});
