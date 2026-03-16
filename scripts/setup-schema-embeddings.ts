import 'reflect-metadata';

import { spawn } from 'child_process';
import { Logger } from '@nestjs/common';
import { resolve } from 'path';

import { EmbeddingScriptEnv, loadEmbeddingScriptEnv } from './embedding-script-env';
import { refreshSchemaEmbeddingsWithEnv } from './refresh-schema-embeddings';

const logger = new Logger('SetupSchemaEmbeddings');

export interface SetupSchemaEmbeddingsSpawnConfig {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface VectorExtensionAvailability {
  serverVersion: string;
  dataDirectory: string;
  defaultVersion: string | null;
}

export interface SetupSchemaEmbeddingsDependencies {
  checkVectorExtensionAvailability?: (
    scriptEnv: EmbeddingScriptEnv,
  ) => Promise<VectorExtensionAvailability>;
  refreshSchemaEmbeddingsWithEnv?: (
    scriptEnv: EmbeddingScriptEnv,
  ) => Promise<void>;
  runPsql?: (spawnConfig: SetupSchemaEmbeddingsSpawnConfig) => Promise<void>;
  logger?: Pick<Logger, 'log' | 'error'>;
}

const VECTOR_AVAILABILITY_SQL = `
  SELECT json_build_object(
    'serverVersion', current_setting('server_version'),
    'dataDirectory', current_setting('data_directory'),
    'defaultVersion', (
      SELECT default_version
      FROM pg_available_extensions
      WHERE name = 'vector'
    )
  )::text
`;

export function buildSetupSchemaEmbeddingsSpawnConfig(
  scriptEnv: EmbeddingScriptEnv,
  parentEnv: NodeJS.ProcessEnv = process.env,
  sqlFilePath = resolve(__dirname, 'create-schema-embeddings.sql'),
): SetupSchemaEmbeddingsSpawnConfig {
  return {
    command: 'psql',
    args: [
      '-h',
      scriptEnv.parsedEnv.PG_HOST,
      '-p',
      String(scriptEnv.parsedEnv.PG_PORT),
      '-U',
      scriptEnv.effectiveEmbeddingUser,
      '-d',
      scriptEnv.parsedEnv.PG_DATABASE,
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      `runtime_pg_user=${scriptEnv.runtimeUser}`,
      '-f',
      sqlFilePath,
    ],
    env: {
      ...parentEnv,
      PGPASSWORD: scriptEnv.effectiveEmbeddingPassword,
      PGSSLMODE: scriptEnv.psqlSslMode,
    },
  };
}

export function buildTruncateSchemaEmbeddingsSpawnConfig(
  scriptEnv: EmbeddingScriptEnv,
  parentEnv: NodeJS.ProcessEnv = process.env,
): SetupSchemaEmbeddingsSpawnConfig {
  return {
    command: 'psql',
    args: [
      '-h',
      scriptEnv.parsedEnv.PG_HOST,
      '-p',
      String(scriptEnv.parsedEnv.PG_PORT),
      '-U',
      scriptEnv.effectiveEmbeddingUser,
      '-d',
      scriptEnv.parsedEnv.PG_DATABASE,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'TRUNCATE TABLE public.report_context_embeddings',
    ],
    env: {
      ...parentEnv,
      PGPASSWORD: scriptEnv.effectiveEmbeddingPassword,
      PGSSLMODE: scriptEnv.psqlSslMode,
    },
  };
}

export function buildVectorAvailabilityCheckSpawnConfig(
  scriptEnv: EmbeddingScriptEnv,
  parentEnv: NodeJS.ProcessEnv = process.env,
): SetupSchemaEmbeddingsSpawnConfig {
  return {
    command: 'psql',
    args: [
      '-h',
      scriptEnv.parsedEnv.PG_HOST,
      '-p',
      String(scriptEnv.parsedEnv.PG_PORT),
      '-U',
      scriptEnv.effectiveEmbeddingUser,
      '-d',
      scriptEnv.parsedEnv.PG_DATABASE,
      '-Atc',
      VECTOR_AVAILABILITY_SQL,
    ],
    env: {
      ...parentEnv,
      PGPASSWORD: scriptEnv.effectiveEmbeddingPassword,
      PGSSLMODE: scriptEnv.psqlSslMode,
    },
  };
}

export function parseVectorAvailabilityOutput(
  stdout: string,
): VectorExtensionAvailability {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error(
      'Unable to determine pgvector availability: psql returned no output.',
    );
  }

  return JSON.parse(trimmed) as VectorExtensionAvailability;
}

export function assertVectorExtensionAvailable(
  availability: VectorExtensionAvailability,
): void {
  if (availability.defaultVersion) {
    return;
  }

  throw new Error(
    `pgvector extension is not available on PostgreSQL ${availability.serverVersion} (data_directory=${availability.dataDirectory}). Install pgvector for this PostgreSQL major version and restart the server before rerunning npm run setup:schemas.`,
  );
}

export async function setupSchemaEmbeddings(): Promise<void> {
  try {
    const scriptEnv = loadEmbeddingScriptEnv();
    await setupSchemaEmbeddingsWithEnv(scriptEnv);
  } catch (error) {
    logger.error(
      `Context embedding setup failed: ${(error as Error).message}`,
      error instanceof Error ? error.stack : undefined,
    );
    process.exitCode = 1;
  }
}

async function checkVectorExtensionAvailability(
  scriptEnv: EmbeddingScriptEnv,
): Promise<VectorExtensionAvailability> {
  const result = await runPsqlCapture(
    buildVectorAvailabilityCheckSpawnConfig(scriptEnv),
  );
  const availability = parseVectorAvailabilityOutput(result.stdout);
  assertVectorExtensionAvailable(availability);
  return availability;
}

export async function setupSchemaEmbeddingsWithEnv(
  scriptEnv: EmbeddingScriptEnv,
  dependencies: SetupSchemaEmbeddingsDependencies = {},
): Promise<void> {
  const checkVectorAvailability =
    dependencies.checkVectorExtensionAvailability ?? checkVectorExtensionAvailability;
  const refreshEmbeddings =
    dependencies.refreshSchemaEmbeddingsWithEnv ?? refreshSchemaEmbeddingsWithEnv;
  const runConfiguredPsql = dependencies.runPsql ?? runPsql;
  const activeLogger = dependencies.logger ?? logger;
  const provisioningConfig = buildSetupSchemaEmbeddingsSpawnConfig(scriptEnv);
  const truncateConfig = buildTruncateSchemaEmbeddingsSpawnConfig(scriptEnv);
  const availability = await checkVectorAvailability(scriptEnv);

  activeLogger.log(
    `Provisioning context embeddings on ${scriptEnv.parsedEnv.PG_HOST}:${scriptEnv.parsedEnv.PG_PORT}/${scriptEnv.parsedEnv.PG_DATABASE}. runtimeUser=${scriptEnv.runtimeUser} embeddingUser=${scriptEnv.effectiveEmbeddingUser} dedicatedEmbeddingCredential=${scriptEnv.usesDedicatedEmbeddingCredential} pgvectorVersion=${availability.defaultVersion}`,
  );

  activeLogger.log('Provisioning context embedding infrastructure.');
  await runConfiguredPsql(provisioningConfig);
  activeLogger.log('Context embedding objects provisioned successfully.');

  activeLogger.log('Clearing existing context embedding rows.');
  await runConfiguredPsql(truncateConfig);
  activeLogger.log('Existing context embedding rows cleared successfully.');

  activeLogger.log('Rebuilding context embeddings.');
  try {
    await refreshEmbeddings(scriptEnv);
  } catch (error) {
    activeLogger.error(
      'Context embedding rebuild failed after existing rows were cleared. The embedding table may now be empty. Rerun npm run setup:schemas or npm run refresh:schemas to repopulate embeddings.',
      error instanceof Error ? error.stack : undefined,
    );
    throw error;
  }

  activeLogger.log('Context embedding setup completed successfully.');
}

async function runPsql(
  spawnConfig: SetupSchemaEmbeddingsSpawnConfig,
): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(spawnConfig.command, spawnConfig.args, {
      env: spawnConfig.env,
      stdio: 'inherit',
    });

    child.once('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        rejectPromise(createPsqlNotFoundError());
        return;
      }

      rejectPromise(error);
    });

    child.once('close', (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }

      rejectPromise(
        new Error(`psql exited with status code ${code ?? 'unknown'}.`),
      );
    });
  });
}

async function runPsqlCapture(
  spawnConfig: SetupSchemaEmbeddingsSpawnConfig,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(spawnConfig.command, spawnConfig.args, {
      env: spawnConfig.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.once('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        rejectPromise(createPsqlNotFoundError());
        return;
      }

      rejectPromise(error);
    });

    child.once('close', (code) => {
      if (code === 0) {
        resolvePromise({ stdout, stderr });
        return;
      }

      rejectPromise(
        new Error(
          `psql availability check exited with status code ${code ?? 'unknown'}.${stderr ? ` stderr=${stderr.trim()}` : ''}`,
        ),
      );
    });
  });
}

function createPsqlNotFoundError(): Error {
  return new Error(
    'psql command not found. Install PostgreSQL client tools or ensure psql is available on PATH.',
  );
}

if (require.main === module) {
  void setupSchemaEmbeddings();
}
