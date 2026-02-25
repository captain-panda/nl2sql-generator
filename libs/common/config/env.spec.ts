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
  });

  it('accepts custom logging configuration', () => {
    const parsed = parseEnv({
      ...baseEnv,
      LOG_LEVELS: 'error,warn',
      LOG_PROMPT_TEXT: 'true',
      LOG_RESULT_ROWS: 'true',
      SCHEMA_EMBEDDING_BOOTSTRAP_MODE: 'startup',
      ALLOWED_REPORT_TABLE_SCHEMAS: 'spider_meta,public',
    });

    expect(parsed.LOG_LEVELS).toEqual(['error', 'warn']);
    expect(parsed.LOG_PROMPT_TEXT).toBe(true);
    expect(parsed.LOG_RESULT_ROWS).toBe(true);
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

  it('fails validation for unsupported schema embedding bootstrap mode', () => {
    expect(() =>
      parseEnv({
        ...baseEnv,
        SCHEMA_EMBEDDING_BOOTSTRAP_MODE: 'always-on',
      }),
    ).toThrow('SCHEMA_EMBEDDING_BOOTSTRAP_MODE');
  });
});
