import { parseEnv } from './env';

describe('parseEnv', () => {
  const baseEnv: NodeJS.ProcessEnv = {
    OPENAI_API_KEY: 'test-api-key',
    PG_HOST: '127.0.0.1',
    PG_DATABASE: 'spider',
    PG_USER: 'manishs',
  };

  it('applies default logging configuration', () => {
    const parsed = parseEnv(baseEnv);

    expect(parsed.LOG_LEVELS).toEqual([
      'log',
      'error',
      'warn',
      'debug',
      'verbose',
    ]);
    expect(parsed.LOG_PROMPT_TEXT).toBe(false);
    expect(parsed.LOG_RESULT_ROWS).toBe(false);
    expect(parsed.AUTH_JWT_ENABLED).toBe(false);
    expect(parsed.AUTH_JWT_SECRET).toBeUndefined();
    expect(parsed.AUTH_JWT_ISSUER).toBeUndefined();
    expect(parsed.AUTH_JWT_AUDIENCE).toBeUndefined();
    expect(parsed.OPENAI_RESPONSES_STORE).toBe(false);
    expect(parsed.OPENAI_PROMPT_VERSION).toBe('agent_sql_v2');
    expect(parsed.OPENAI_MONITORING_EVAL_ID).toBeUndefined();
    expect(parsed.PHOENIX_ENABLED).toBe(false);
    expect(parsed.PHOENIX_COLLECTOR_ENDPOINT).toBeUndefined();
    expect(parsed.PHOENIX_HOST).toBeUndefined();
    expect(parsed.PHOENIX_API_KEY).toBeUndefined();
    expect(parsed.PHOENIX_PROJECT).toBeUndefined();
    expect(parsed.PHOENIX_EVAL_MODEL).toBe('gpt-4.1-mini');
  });

  it('accepts custom logging configuration', () => {
    const parsed = parseEnv({
      ...baseEnv,
      LOG_LEVELS: 'error,warn',
      LOG_PROMPT_TEXT: 'true',
      LOG_RESULT_ROWS: 'true',
      AUTH_JWT_ENABLED: 'true',
      AUTH_JWT_SECRET: 'super-secret',
      AUTH_JWT_ISSUER: 'reporting-service',
      AUTH_JWT_AUDIENCE: 'reporting-clients',
      OPENAI_RESPONSES_STORE: 'true',
      OPENAI_PROMPT_VERSION: 'agent_sql_v2',
      OPENAI_MONITORING_EVAL_ID: 'eval_123',
      PHOENIX_ENABLED: 'true',
      PHOENIX_COLLECTOR_ENDPOINT: 'http://localhost:6006/v1/traces',
      PHOENIX_HOST: 'http://localhost:6006',
      PHOENIX_API_KEY: 'phx_test',
      PHOENIX_PROJECT: 'nl2sql-staging',
      PHOENIX_EVAL_MODEL: 'gpt-4.1',
      SCHEMA_EMBEDDING_BOOTSTRAP_MODE: 'startup',
      ALLOWED_REPORT_TABLE_SCHEMAS: 'spider_meta,public',
    });

    expect(parsed.LOG_LEVELS).toEqual(['error', 'warn']);
    expect(parsed.LOG_PROMPT_TEXT).toBe(true);
    expect(parsed.LOG_RESULT_ROWS).toBe(true);
    expect(parsed.AUTH_JWT_ENABLED).toBe(true);
    expect(parsed.AUTH_JWT_SECRET).toBe('super-secret');
    expect(parsed.AUTH_JWT_ISSUER).toBe('reporting-service');
    expect(parsed.AUTH_JWT_AUDIENCE).toBe('reporting-clients');
    expect(parsed.OPENAI_RESPONSES_STORE).toBe(true);
    expect(parsed.OPENAI_PROMPT_VERSION).toBe('agent_sql_v2');
    expect(parsed.OPENAI_MONITORING_EVAL_ID).toBe('eval_123');
    expect(parsed.PHOENIX_ENABLED).toBe(true);
    expect(parsed.PHOENIX_COLLECTOR_ENDPOINT).toBe(
      'http://localhost:6006/v1/traces',
    );
    expect(parsed.PHOENIX_HOST).toBe('http://localhost:6006');
    expect(parsed.PHOENIX_API_KEY).toBe('phx_test');
    expect(parsed.PHOENIX_PROJECT).toBe('nl2sql-staging');
    expect(parsed.PHOENIX_EVAL_MODEL).toBe('gpt-4.1');
    expect(parsed.SCHEMA_EMBEDDING_BOOTSTRAP_MODE).toBe('startup');
  });

  it('fails validation for unsupported log levels', () => {
    expect(() =>
      parseEnv({
        ...baseEnv,
        LOG_LEVELS: 'error,trace',
      }),
    ).toThrow('LOG_LEVELS');
  });

  it('defaults allowed table schemas to wildcard', () => {
    const parsed = parseEnv(baseEnv);

    expect(parsed.ALLOWED_REPORT_TABLE_SCHEMAS).toBe('*');
  });

  it('defaults schema embedding bootstrap mode to manual', () => {
    const parsed = parseEnv(baseEnv);

    expect(parsed.SCHEMA_EMBEDDING_BOOTSTRAP_MODE).toBe('manual');
  });

  it('fails validation when auth is enabled without a secret', () => {
    expect(() =>
      parseEnv({
        ...baseEnv,
        AUTH_JWT_ENABLED: 'true',
      }),
    ).toThrow('AUTH_JWT_SECRET');
  });

  it('fails validation for unsupported schema embedding bootstrap mode', () => {
    expect(() =>
      parseEnv({
        ...baseEnv,
        SCHEMA_EMBEDDING_BOOTSTRAP_MODE: 'always-on',
      }),
    ).toThrow('SCHEMA_EMBEDDING_BOOTSTRAP_MODE');
  });
});
