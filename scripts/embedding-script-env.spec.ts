import { resolveEmbeddingScriptEnv } from './embedding-script-env';

describe('resolveEmbeddingScriptEnv', () => {
  const baseEnv: NodeJS.ProcessEnv = {
    OPENAI_API_KEY: 'test-api-key',
    PG_HOST: 'db-b.internal',
    PG_PORT: '6543',
    PG_DATABASE: 'analytics_b',
    PG_USER: 'runtime_reader',
    PG_PASSWORD: 'runtime-secret',
    PG_SSL: 'false',
  };

  it('falls back to runtime PG credentials when no embedding override is set', () => {
    const resolved = resolveEmbeddingScriptEnv(baseEnv);

    expect(resolved.runtimeUser).toBe('runtime_reader');
    expect(resolved.runtimePassword).toBe('runtime-secret');
    expect(resolved.effectiveEmbeddingUser).toBe('runtime_reader');
    expect(resolved.effectiveEmbeddingPassword).toBe('runtime-secret');
    expect(resolved.usesDedicatedEmbeddingCredential).toBe(false);
  });

  it('uses dedicated embedding credentials when provided', () => {
    const resolved = resolveEmbeddingScriptEnv({
      ...baseEnv,
      EMBEDDING_PG_USER: 'embedding_admin',
      EMBEDDING_PG_PASSWORD: 'embedding-secret',
    });

    expect(resolved.runtimeUser).toBe('runtime_reader');
    expect(resolved.effectiveEmbeddingUser).toBe('embedding_admin');
    expect(resolved.effectiveEmbeddingPassword).toBe('embedding-secret');
    expect(resolved.usesDedicatedEmbeddingCredential).toBe(true);
  });

  it('allows an embedding user with an empty password', () => {
    const resolved = resolveEmbeddingScriptEnv({
      ...baseEnv,
      EMBEDDING_PG_USER: 'embedding_admin',
    });

    expect(resolved.effectiveEmbeddingUser).toBe('embedding_admin');
    expect(resolved.effectiveEmbeddingPassword).toBe('');
  });

  it('rejects password-only embedding overrides', () => {
    expect(() =>
      resolveEmbeddingScriptEnv({
        ...baseEnv,
        EMBEDDING_PG_PASSWORD: 'embedding-secret',
      }),
    ).toThrow('EMBEDDING_PG_PASSWORD');
  });

  it('maps PG_SSL=true to psql sslmode=require and preserves the app target DB', () => {
    const resolved = resolveEmbeddingScriptEnv({
      ...baseEnv,
      PG_SSL: 'true',
    });

    expect(resolved.psqlSslMode).toBe('require');
    expect(resolved.parsedEnv.PG_HOST).toBe('db-b.internal');
    expect(resolved.parsedEnv.PG_PORT).toBe(6543);
    expect(resolved.parsedEnv.PG_DATABASE).toBe('analytics_b');
  });
});
