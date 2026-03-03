import dotenv from 'dotenv';
dotenv.config();

import { EnvService, parseEnv } from '@common/config/env';
import { PostgresService } from '@common/data/postgres.service';
import { buildSchemaDescriptors, getSchemaNamesFromTables } from '@common/data/schema-descriptor.util';
import { TableCatalogService } from '@common/data/table-catalog.service';

interface VisibleSchemaRow {
  schema_name: string;
}

interface TablePrivilegeRow {
  table_schema: string;
  table_name: string;
  has_select: boolean;
}

interface EmbeddingTableStateRow {
  relation_name: string | null;
}

interface EmbeddingMetadataRow {
  schema_name: string;
  metadata_hash: string;
}

type CheckLevel = 'PASS' | 'WARN' | 'ERROR';

async function main(): Promise<void> {
  let postgresService: PostgresService | null = null;
  let errorCount = 0;
  let warningCount = 0;

  const report = (level: CheckLevel, message: string): void => {
    if (level === 'ERROR') {
      errorCount += 1;
    }

    if (level === 'WARN') {
      warningCount += 1;
    }

    const symbol =
      level === 'PASS' ? '[pass]' : level === 'WARN' ? '[warn]' : '[error]';
    console.log(`${symbol} ${message}`);
  };

  try {
    const parsedEnv = parseEnv(process.env);
    report('PASS', 'Environment configuration parsed successfully.');

    if (parsedEnv.SCHEMA_EMBEDDING_BOOTSTRAP_MODE !== 'manual') {
      report(
        'WARN',
        `SCHEMA_EMBEDDING_BOOTSTRAP_MODE=${parsedEnv.SCHEMA_EMBEDDING_BOOTSTRAP_MODE}. "manual" is the safest first-cut setting when switching databases.`,
      );
    } else {
      report('PASS', 'SCHEMA_EMBEDDING_BOOTSTRAP_MODE is set to manual.');
    }

    if (parsedEnv.ALLOWED_REPORT_TABLE_SCHEMAS === '*') {
      report(
        'WARN',
        'ALLOWED_REPORT_TABLE_SCHEMAS=* exposes every visible schema outside pg_catalog and information_schema. Prefer an explicit list when switching between database A and B.',
      );
    }

    if (Object.keys(parsedEnv.SCHEMA_SUMMARY_MAP).length === 0) {
      report(
        'WARN',
        'SCHEMA_SUMMARY_MAP is empty. This is safe for the first cutover and will use fallback schema descriptions.',
      );
    } else {
      report(
        'PASS',
        `SCHEMA_SUMMARY_MAP contains ${Object.keys(parsedEnv.SCHEMA_SUMMARY_MAP).length} configured schema summaries.`,
      );
    }

    const envService = new EnvService();
    postgresService = new PostgresService(envService);
    const tableCatalogService = new TableCatalogService(envService, postgresService);

    await postgresService.healthCheck();
    report(
      'PASS',
      `Connected to PostgreSQL database "${parsedEnv.PG_DATABASE}" at ${parsedEnv.PG_HOST}:${parsedEnv.PG_PORT}.`,
    );

    const configuredSchemas = envService.allowedReportTableSchemas;
    const includeAllSchemas = configuredSchemas.includes('*');
    const visibleSchemaResult = await postgresService.query<VisibleSchemaRow>(
      `
        SELECT LOWER(schema_name) AS schema_name
        FROM information_schema.schemata
        WHERE schema_name NOT IN ('pg_catalog', 'information_schema')
        ORDER BY schema_name
      `,
    );
    const visibleSchemas = visibleSchemaResult.rows.map((row) => row.schema_name);
    const visibleSchemaSet = new Set(visibleSchemas);
    report(
      'PASS',
      `Discovered ${visibleSchemas.length} visible schema(s) outside pg_catalog/information_schema: ${joinList(visibleSchemas)}.`,
    );

    if (!includeAllSchemas) {
      const missingConfiguredSchemas = configuredSchemas.filter(
        (schemaName) => !visibleSchemaSet.has(schemaName),
      );

      if (missingConfiguredSchemas.length > 0) {
        report(
          'ERROR',
          `ALLOWED_REPORT_TABLE_SCHEMAS references schema(s) that are not visible in the target database: ${joinList(missingConfiguredSchemas)}.`,
        );
      } else {
        report(
          'PASS',
          `All configured allowed schemas are visible in the target database: ${joinList(configuredSchemas)}.`,
        );
      }
    }

    const allowedTables = await tableCatalogService.getAllowedTables({ forceRefresh: true });
    if (!allowedTables.length) {
      report(
        'ERROR',
        'No allowed report tables were discovered. The app would start, but report generation would not succeed against this database.',
      );
    } else {
      const discoveredAllowedSchemas = getSchemaNamesFromTables(allowedTables);
      report(
        'PASS',
        `Discovered ${allowedTables.length} allowed table(s) across ${discoveredAllowedSchemas.length} schema(s): ${joinList(discoveredAllowedSchemas)}.`,
      );
    }

    const tablePrivilegeResult = await postgresService.query<TablePrivilegeRow>(
      `
        SELECT
          LOWER(ns.nspname) AS table_schema,
          LOWER(cls.relname) AS table_name,
          has_table_privilege(
            format('%I.%I', ns.nspname, cls.relname),
            'SELECT'
          ) AS has_select
        FROM pg_class AS cls
        JOIN pg_namespace AS ns
          ON ns.oid = cls.relnamespace
        WHERE cls.relkind IN ('r', 'p')
          AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
          AND ($1::boolean OR ns.nspname = ANY($2::text[]))
        ORDER BY table_schema, table_name
      `,
      [includeAllSchemas, configuredSchemas],
    );
    const tablesWithoutSelect = tablePrivilegeResult.rows.filter(
      (row) => !row.has_select,
    );

    if (tablesWithoutSelect.length > 0) {
      const deniedTables = tablesWithoutSelect
        .slice(0, 10)
        .map((row) => `${row.table_schema}.${row.table_name}`);
      const truncated = tablesWithoutSelect.length > deniedTables.length ? ' ...' : '';
      report(
        'ERROR',
        `Runtime user lacks SELECT on ${tablesWithoutSelect.length} allowed table(s): ${joinList(deniedTables)}${truncated}.`,
      );
    } else {
      report('PASS', 'Runtime user has SELECT privilege on all allowed tables.');
    }

    const summaryMapKeys = Object.keys(parsedEnv.SCHEMA_SUMMARY_MAP).sort();
    if (summaryMapKeys.length > 0 && allowedTables.length > 0) {
      const allowedSchemaSet = new Set(getSchemaNamesFromTables(allowedTables));
      const unusedSummarySchemas = summaryMapKeys.filter(
        (schemaName) => !allowedSchemaSet.has(schemaName),
      );
      const missingSummarySchemas = Array.from(allowedSchemaSet).filter(
        (schemaName) => !parsedEnv.SCHEMA_SUMMARY_MAP[schemaName],
      );

      if (unusedSummarySchemas.length > 0) {
        report(
          'WARN',
          `SCHEMA_SUMMARY_MAP contains schema(s) that are not part of the current allowed schema set: ${joinList(unusedSummarySchemas)}.`,
        );
      }

      if (missingSummarySchemas.length > 0) {
        report(
          'WARN',
          `Allowed schema(s) without configured summary text will fall back to generated descriptions: ${joinList(missingSummarySchemas)}.`,
        );
      } else {
        report('PASS', 'Every allowed schema has a configured summary.');
      }
    }

    const embeddingTableResult = await postgresService.query<EmbeddingTableStateRow>(
      `SELECT to_regclass('public.report_schema_embeddings') AS relation_name`,
    );
    const embeddingTableName = embeddingTableResult.rows[0]?.relation_name ?? null;

    if (!embeddingTableName) {
      report(
        'WARN',
        'Embedding table public.report_schema_embeddings does not exist. Runtime will fall back to non-embedding schema selection.',
      );
    } else {
      report('PASS', `Embedding table ${embeddingTableName} exists.`);

      const embeddingRows = await postgresService.query<EmbeddingMetadataRow>(
        `
          SELECT LOWER(schema_name) AS schema_name, metadata_hash
          FROM public.report_schema_embeddings
          ORDER BY schema_name
        `,
      );

      if (!embeddingRows.rows.length) {
        report(
          'WARN',
          'Embedding table exists but contains no rows. Runtime will fall back until embeddings are refreshed.',
        );
      } else if (!allowedTables.length) {
        report(
          'WARN',
          `Embedding table contains ${embeddingRows.rows.length} row(s), but no allowed tables were discovered to validate freshness.`,
        );
      } else {
        const expectedDescriptors = buildSchemaDescriptors(
          allowedTables,
          parsedEnv.SCHEMA_SUMMARY_MAP,
        );
        const expectedBySchema = new Map(
          expectedDescriptors.map((descriptor) => [
            descriptor.schemaName,
            descriptor.metadataHash,
          ]),
        );
        const actualBySchema = new Map(
          embeddingRows.rows.map((row) => [row.schema_name, row.metadata_hash]),
        );

        const missingEmbeddingSchemas = expectedDescriptors
          .map((descriptor) => descriptor.schemaName)
          .filter((schemaName) => !actualBySchema.has(schemaName));
        const extraEmbeddingSchemas = embeddingRows.rows
          .map((row) => row.schema_name)
          .filter((schemaName) => !expectedBySchema.has(schemaName));
        const staleEmbeddingSchemas = expectedDescriptors
          .filter(
            (descriptor) =>
              actualBySchema.has(descriptor.schemaName) &&
              actualBySchema.get(descriptor.schemaName) !== descriptor.metadataHash,
          )
          .map((descriptor) => descriptor.schemaName);

        if (
          missingEmbeddingSchemas.length > 0 ||
          extraEmbeddingSchemas.length > 0 ||
          staleEmbeddingSchemas.length > 0
        ) {
          if (missingEmbeddingSchemas.length > 0) {
            report(
              'ERROR',
              `Embedding rows are missing for allowed schema(s): ${joinList(missingEmbeddingSchemas)}.`,
            );
          }

          if (extraEmbeddingSchemas.length > 0) {
            report(
              'ERROR',
              `Embedding table contains schema(s) outside the current allowed set: ${joinList(extraEmbeddingSchemas)}.`,
            );
          }

          if (staleEmbeddingSchemas.length > 0) {
            report(
              'ERROR',
              `Embedding metadata hash mismatch detected for schema(s): ${joinList(staleEmbeddingSchemas)}.`,
            );
          }

          report(
            'WARN',
            'Refresh embeddings with a sufficiently privileged database B credential: npm run setup:schemas && npm run refresh:schemas.',
          );
        } else {
          report(
            'PASS',
            `Embedding table contains ${embeddingRows.rows.length} fresh row(s) for the current allowed schema set.`,
          );
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report('ERROR', message);
  } finally {
    if (postgresService) {
      await postgresService.onModuleDestroy();
    }
  }

  if (errorCount > 0) {
    console.error(
      `Validation failed with ${errorCount} error(s) and ${warningCount} warning(s).`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(`Validation passed with ${warningCount} warning(s).`);
}

function joinList(values: string[]): string {
  if (!values.length) {
    return 'none';
  }

  return values.join(', ');
}

void main();
