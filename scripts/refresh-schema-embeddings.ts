import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { SchemaContextService } from '@common/data';

import { AppModule } from '../src/app.module';
import { EmbeddingScriptEnv, loadEmbeddingScriptEnv } from './embedding-script-env';

const logger = new Logger('RefreshSchemaEmbeddings');

export interface RefreshSchemaEmbeddingsAppContext {
  get(typeOrToken: typeof SchemaContextService): SchemaContextService;
  close(): Promise<void>;
}

export interface RefreshSchemaEmbeddingsDependencies {
  createApplicationContext?: (
    module: typeof AppModule,
  ) => Promise<RefreshSchemaEmbeddingsAppContext>;
  logger?: Pick<Logger, 'log'>;
  targetEnv?: NodeJS.ProcessEnv;
}

export function applyRefreshSchemaEmbeddingsEnv(
  targetEnv: NodeJS.ProcessEnv,
  scriptEnv: EmbeddingScriptEnv,
): void {
  targetEnv.PG_USER = scriptEnv.effectiveEmbeddingUser;
  targetEnv.PG_PASSWORD = scriptEnv.effectiveEmbeddingPassword;
  targetEnv.SCHEMA_EMBEDDING_BOOTSTRAP_MODE = 'manual';
}

export async function refreshSchemaEmbeddingsWithEnv(
  scriptEnv: EmbeddingScriptEnv,
  dependencies: RefreshSchemaEmbeddingsDependencies = {},
): Promise<void> {
  const targetEnv = dependencies.targetEnv ?? process.env;
  const previousPgUser = targetEnv.PG_USER;
  const previousPgPassword = targetEnv.PG_PASSWORD;
  const previousBootstrapMode = targetEnv.SCHEMA_EMBEDDING_BOOTSTRAP_MODE;
  const createApplicationContext =
    dependencies.createApplicationContext ??
    ((module: typeof AppModule) => NestFactory.createApplicationContext(module));
  const log = dependencies.logger ?? logger;

  let app: RefreshSchemaEmbeddingsAppContext | null = null;
  try {
    applyRefreshSchemaEmbeddingsEnv(targetEnv, scriptEnv);

    log.log(
      `Refreshing context embeddings on ${scriptEnv.parsedEnv.PG_HOST}:${scriptEnv.parsedEnv.PG_PORT}/${scriptEnv.parsedEnv.PG_DATABASE}. runtimeUser=${scriptEnv.runtimeUser} embeddingUser=${scriptEnv.effectiveEmbeddingUser} dedicatedEmbeddingCredential=${scriptEnv.usesDedicatedEmbeddingCredential}`,
    );

    app = await createApplicationContext(AppModule);
    const schemaContextService = app.get(SchemaContextService);
    await schemaContextService.refreshSchemaEmbeddings();
    log.log('Context embeddings refreshed successfully.');
  } finally {
    if (app) {
      await app.close();
    }

    restoreRefreshSchemaEmbeddingsEnv(
      targetEnv,
      previousPgUser,
      previousPgPassword,
      previousBootstrapMode,
    );
  }
}

export async function refreshSchemaEmbeddings(): Promise<void> {
  try {
    const scriptEnv = loadEmbeddingScriptEnv();
    await refreshSchemaEmbeddingsWithEnv(scriptEnv);
  } catch (error) {
    logger.error(
      `Context embedding refresh script failed: ${(error as Error).message}`,
      error instanceof Error ? error.stack : undefined,
    );
    process.exitCode = 1;
  }
}

function restoreRefreshSchemaEmbeddingsEnv(
  targetEnv: NodeJS.ProcessEnv,
  previousPgUser: string | undefined,
  previousPgPassword: string | undefined,
  previousBootstrapMode: string | undefined,
): void {
  restoreEnvVariable(targetEnv, 'PG_USER', previousPgUser);
  restoreEnvVariable(targetEnv, 'PG_PASSWORD', previousPgPassword);
  restoreEnvVariable(
    targetEnv,
    'SCHEMA_EMBEDDING_BOOTSTRAP_MODE',
    previousBootstrapMode,
  );
}

function restoreEnvVariable(
  targetEnv: NodeJS.ProcessEnv,
  key: keyof NodeJS.ProcessEnv,
  value: string | undefined,
): void {
  if (value === undefined) {
    delete targetEnv[key];
    return;
  }

  targetEnv[key] = value;
}

if (require.main === module) {
  void refreshSchemaEmbeddings();
}
