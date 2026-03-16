import dotenv from 'dotenv';
dotenv.config();

import { EnvService, parseEnv } from '@common/config/env';
import {
  buildEmbeddedContextItems,
  getSummaryCatalogPath,
  getSchemaNamesFromTables,
  loadSummaryCatalogFromFile,
  validateSummaryCatalogCoverage,
} from '@common/data';
import { PostgresService } from '@common/data/postgres.service';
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
  item_type: 'schema' | 'table';
  item_key: string;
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
        'ALLOWED_REPORT_TABLE_SCHEMAS=* exposes every visible schema outside pg_catalog and information_schema. Prefer an explicit list when switching between databases.',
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
    const allowedTableSet = new Set(allowedTables.map((table) => table.tableFqn));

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
    const tablesWithoutSelect = tablePrivilegeResult.rows.filter((row) => {
      const tableFqn = `${row.table_schema}.${row.table_name}`;
      return allowedTableSet.has(tableFqn) && !row.has_select;
    });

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

    const summaryCatalogPath = getSummaryCatalogPath();
    let catalog = null;
    try {
      catalog = loadSummaryCatalogFromFile(summaryCatalogPath);
      validateSummaryCatalogCoverage(catalog, allowedTables);
      report(
        'PASS',
        `Summary catalog ${summaryCatalogPath} covers ${Object.keys(catalog.schemas).length} schema(s) and ${Object.keys(catalog.tables).length} table(s) exactly.`,
      );
    } catch (error) {
      report(
        'ERROR',
        error instanceof Error ? error.message : String(error),
      );
    }

    const embeddingTableResult = await postgresService.query<EmbeddingTableStateRow>(
      `SELECT to_regclass('public.report_context_embeddings') AS relation_name`,
    );
    const embeddingTableName = embeddingTableResult.rows[0]?.relation_name ?? null;

    if (!embeddingTableName) {
      report(
        'WARN',
        'Embedding table public.report_context_embeddings does not exist. Runtime will fall back to non-embedding context selection.',
      );
    } else {
      report('PASS', `Embedding table ${embeddingTableName} exists.`);

      const embeddingRows = await postgresService.query<EmbeddingMetadataRow>(
        `
          SELECT LOWER(item_type) AS item_type, LOWER(item_key) AS item_key, metadata_hash
          FROM public.report_context_embeddings
          ORDER BY item_type, item_key
        `,
      );

      if (!embeddingRows.rows.length) {
        report(
          'WARN',
          'Embedding table exists but contains no rows. Runtime will fall back until embeddings are refreshed.',
        );
      } else if (!allowedTables.length || !catalog) {
        report(
          'WARN',
          `Embedding table contains ${embeddingRows.rows.length} row(s), but allowed tables or summary catalog validation were unavailable for freshness checks.`,
        );
      } else {
        const expectedItems = buildEmbeddedContextItems(allowedTables, catalog);
        const expectedByKey = new Map(
          expectedItems.map((item) => [
            `${item.itemType}|${item.itemKey}`,
            item.metadataHash,
          ]),
        );
        const actualByKey = new Map(
          embeddingRows.rows.map((row) => [
            `${row.item_type}|${row.item_key}`,
            row.metadata_hash,
          ]),
        );

        const missingEmbeddingItems = expectedItems
          .map((item) => `${item.itemType}|${item.itemKey}`)
          .filter((key) => !actualByKey.has(key));
        const extraEmbeddingItems = embeddingRows.rows
          .map((row) => `${row.item_type}|${row.item_key}`)
          .filter((key) => !expectedByKey.has(key));
        const staleEmbeddingItems = expectedItems
          .filter(
            (item) =>
              actualByKey.has(`${item.itemType}|${item.itemKey}`) &&
              actualByKey.get(`${item.itemType}|${item.itemKey}`) !== item.metadataHash,
          )
          .map((item) => `${item.itemType}|${item.itemKey}`);

        if (
          missingEmbeddingItems.length > 0 ||
          extraEmbeddingItems.length > 0 ||
          staleEmbeddingItems.length > 0
        ) {
          if (missingEmbeddingItems.length > 0) {
            report(
              'ERROR',
              `Embedding rows are missing for curated context items: ${joinList(missingEmbeddingItems)}.`,
            );
          }

          if (extraEmbeddingItems.length > 0) {
            report(
              'ERROR',
              `Embedding table contains rows outside the current curated context set: ${joinList(extraEmbeddingItems)}.`,
            );
          }

          if (staleEmbeddingItems.length > 0) {
            report(
              'ERROR',
              `Embedding metadata hash mismatch detected for curated context items: ${joinList(staleEmbeddingItems)}.`,
            );
          }

          report(
            'WARN',
            'Refresh embeddings with a sufficiently privileged credential: npm run setup:schemas or npm run refresh:schemas.',
          );
        } else {
          report(
            'PASS',
            `Embedding table contains ${embeddingRows.rows.length} fresh row(s) for the current curated context set.`,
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
