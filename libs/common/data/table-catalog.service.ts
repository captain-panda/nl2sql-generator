import { Injectable, Logger } from '@nestjs/common';

import { EnvService } from '@common/config/env';
import { SchemaContextTable } from '@common/types';

import { PostgresService } from './postgres.service';

interface TableCatalogRow {
  table_schema: string;
  table_name: string;
  column_name: string | null;
  data_type: string | null;
  udt_name: string | null;
}

interface ColumnDescriptor {
  name: string;
  type: string;
}

@Injectable()
export class TableCatalogService {
  private readonly logger = new Logger(TableCatalogService.name);
  private readonly cacheTtlMs = 24 * 60 * 60 * 1000; // Daily refresh of the schema

  private cachedTables: SchemaContextTable[] = [];
  private cacheExpiresAtMs = 0;

  constructor(
    private readonly envService: EnvService,
    private readonly postgresService: PostgresService,
  ) {}

  async getAllowedTables(
    options?: { forceRefresh?: boolean },
  ): Promise<SchemaContextTable[]> {
    const forceRefresh = options?.forceRefresh ?? false;
    const now = Date.now();

    if (!forceRefresh && this.cachedTables.length > 0 && now < this.cacheExpiresAtMs) {
      return this.cachedTables;
    }

    const tables = await this.loadAllowedTables();
    this.cachedTables = tables;
    this.cacheExpiresAtMs = now + this.cacheTtlMs;
    return tables;
  }

  private async loadAllowedTables(): Promise<SchemaContextTable[]> {
    const configuredSchemas = this.envService.allowedReportTableSchemas;
    const includeAllSchemas = configuredSchemas.includes('*');

    if (!includeAllSchemas && configuredSchemas.length === 0) {
      this.logger.warn('No allowed table schemas configured.');
      return [];
    }

    const baseQuery = `
      SELECT
        t.table_schema,
        t.table_name,
        c.column_name,
        c.data_type,
        c.udt_name
      FROM information_schema.tables AS t
      LEFT JOIN information_schema.columns AS c
        ON c.table_schema = t.table_schema
       AND c.table_name = t.table_name
      WHERE t.table_type = 'BASE TABLE'
        AND t.table_schema NOT IN ('pg_catalog', 'information_schema')
    `;

    const query = includeAllSchemas
      ? `${baseQuery}
         ORDER BY t.table_schema, t.table_name, c.ordinal_position`
      : `${baseQuery}
         AND t.table_schema = ANY($1::text[])
         ORDER BY t.table_schema, t.table_name, c.ordinal_position`;

    const result = await this.postgresService.query<TableCatalogRow>(
      query,
      includeAllSchemas ? [] : [configuredSchemas],
    );

    const tableMap = new Map<string, SchemaContextTable>();
    const columnDescriptorsByTable = new Map<string, ColumnDescriptor[]>();

    for (const row of result.rows) {
      const schemaName = row.table_schema.toLowerCase();
      const tableName = row.table_name.toLowerCase();
      const tableFqn = `${schemaName}.${tableName}`;

      const existing = tableMap.get(tableFqn);
      if (!existing) {
        tableMap.set(tableFqn, {
          tableFqn,
          schemaName,
          tableName,
          description: '',
          columns: [],
        });
      }

      if (row.column_name) {
        const columnName = row.column_name.toLowerCase();
        tableMap.get(tableFqn)?.columns.push(columnName);

        const descriptors = columnDescriptorsByTable.get(tableFqn) ?? [];
        descriptors.push({
          name: columnName,
          type: this.resolveColumnType(row.data_type, row.udt_name),
        });
        columnDescriptorsByTable.set(tableFqn, descriptors);
      }
    }

    const tables = Array.from(tableMap.values()).map((table) => ({
      ...table,
      description: this.buildTableDescription(
        table.schemaName,
        table.tableName,
        columnDescriptorsByTable.get(table.tableFqn) ?? [],
      ),
    }));

    tables.sort((a, b) => a.tableFqn.localeCompare(b.tableFqn));
    this.logger.debug(
      `Loaded allowed tables from metadata. count=${tables.length} includeAllSchemas=${includeAllSchemas}`,
    );
    return tables;
  }

  private buildTableDescription(
    schemaName: string,
    tableName: string,
    columns: ColumnDescriptor[],
  ): string {
    const trimmedColumns = columns.slice(0, 50);
    const columnsPart = trimmedColumns.length
      ? `columns: ${trimmedColumns
          .map((column) => `${column.name}:${column.type}`)
          .join(', ')}`
      : 'columns unavailable';
    return `Table ${schemaName}.${tableName} with ${columnsPart}.`;
  }

  private resolveColumnType(dataType: string | null, udtName: string | null): string {
    const normalizedDataType = dataType?.toLowerCase().trim();
    const normalizedUdtName = udtName?.toLowerCase().trim();

    if (!normalizedDataType) {
      return normalizedUdtName || 'unknown';
    }

    if (normalizedDataType === 'user-defined') {
      return normalizedUdtName || normalizedDataType;
    }

    return normalizedDataType;
  }
}
