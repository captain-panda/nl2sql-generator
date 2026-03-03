import dotenv from 'dotenv';

import { EnvConfig, parseEnv } from '@common/config/env';

export interface EmbeddingScriptEnv {
  parsedEnv: EnvConfig;
  runtimeUser: string;
  runtimePassword: string;
  effectiveEmbeddingUser: string;
  effectiveEmbeddingPassword: string;
  usesDedicatedEmbeddingCredential: boolean;
  psqlSslMode: 'require' | 'disable';
}

export function loadEmbeddingScriptEnv(): EmbeddingScriptEnv {
  dotenv.config();
  return resolveEmbeddingScriptEnv(process.env);
}

export function resolveEmbeddingScriptEnv(
  input: NodeJS.ProcessEnv,
): EmbeddingScriptEnv {
  const parsedEnv = parseEnv(input);

  const rawEmbeddingUser = input.EMBEDDING_PG_USER?.trim() ?? '';
  const rawEmbeddingPassword = input.EMBEDDING_PG_PASSWORD;

  if (!rawEmbeddingUser && rawEmbeddingPassword !== undefined) {
    throw new Error(
      'EMBEDDING_PG_PASSWORD was provided without EMBEDDING_PG_USER.',
    );
  }

  const usesDedicatedEmbeddingCredential = rawEmbeddingUser.length > 0;
  const effectiveEmbeddingUser = usesDedicatedEmbeddingCredential
    ? rawEmbeddingUser
    : parsedEnv.PG_USER;
  const effectiveEmbeddingPassword = usesDedicatedEmbeddingCredential
    ? rawEmbeddingPassword ?? ''
    : parsedEnv.PG_PASSWORD;

  return {
    parsedEnv,
    runtimeUser: parsedEnv.PG_USER,
    runtimePassword: parsedEnv.PG_PASSWORD,
    effectiveEmbeddingUser,
    effectiveEmbeddingPassword,
    usesDedicatedEmbeddingCredential,
    psqlSslMode: parsedEnv.PG_SSL ? 'require' : 'disable',
  };
}
