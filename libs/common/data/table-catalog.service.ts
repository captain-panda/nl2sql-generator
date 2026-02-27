import { Injectable, Logger } from '@nestjs/common';

import { EnvService } from '@common/config/env';
import {
  SchemaContextGraph,
  SchemaContextTable,
  SchemaForeignKey,
  SchemaPrimaryKey,
} from '@common/types';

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

interface PrimaryKeyRow {
  constraint_name: string;
  table_schema: string;
  table_name: string;
  column_name: string;
  column_position: number;
}

interface ForeignKeyRow {
  constraint_name: string;
  from_table_schema: string;
  from_table_name: string;
  from_column_name: string;
  to_table_schema: string;
  to_table_name: string;
  to_column_name: string;
  column_position: number;
}

@Injectable()
export class TableCatalogService {
  private readonly logger = new Logger(TableCatalogService.name);
  private readonly cacheTtlMs = 24 * 60 * 60 * 1000; // Daily refresh of the schema

  private cachedSchemaGraph: SchemaContextGraph | null = null;
  private cacheExpiresAtMs = 0;

  constructor(
    private readonly envService: EnvService,
    private readonly postgresService: PostgresService,
  ) {}

  async getAllowedSchemaGraph(
    options?: { forceRefresh?: boolean },
  ): Promise<SchemaContextGraph> {
    const forceRefresh = options?.forceRefresh ?? false;
    const now = Date.now();

    if (!forceRefresh && this.cachedSchemaGraph && now < this.cacheExpiresAtMs) {
      return this.cachedSchemaGraph;
    }

    const schemaGraph = await this.loadAllowedSchemaGraph();
    this.cachedSchemaGraph = schemaGraph;
    this.cacheExpiresAtMs = now + this.cacheTtlMs;
    return schemaGraph;
  }

  async getAllowedTables(
    options?: { forceRefresh?: boolean },
  ): Promise<SchemaContextTable[]> {
    const schemaGraph = await this.getAllowedSchemaGraph(options);
    return schemaGraph.tables;
  }

  private async loadAllowedSchemaGraph(): Promise<SchemaContextGraph> {
    const configuredSchemas = this.envService.allowedReportTableSchemas;
    const includeAllSchemas = configuredSchemas.includes('*');

    if (!includeAllSchemas && configuredSchemas.length === 0) {
      this.logger.warn('No allowed table schemas configured.');
      return this.buildEmptyGraph();
    }

    const tables = await this.loadAllowedTables(includeAllSchemas, configuredSchemas);
    if (!tables.length) {
      this.logger.warn('No allowed report tables were discovered.');
      return this.buildEmptyGraph();
    }

    const tableFqnSet = new Set(tables.map((table) => table.tableFqn));
    const [primaryKeys, foreignKeys] = await Promise.all([
      this.loadPrimaryKeys(includeAllSchemas, configuredSchemas, tableFqnSet),
      this.loadForeignKeys(includeAllSchemas, configuredSchemas, tableFqnSet),
    ]);

    this.logger.debug(
      `Loaded schema graph from metadata. tableCount=${tables.length} primaryKeyCount=${primaryKeys.length} foreignKeyCount=${foreignKeys.length} includeAllSchemas=${includeAllSchemas}`,
    );

    return {
      tables,
      primaryKeys,
      foreignKeys,
    };
  }

  private async loadAllowedTables(
    includeAllSchemas: boolean,
    configuredSchemas: string[],
  ): Promise<SchemaContextTable[]> {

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
    return tables;
  }

  private async loadPrimaryKeys(
    includeAllSchemas: boolean,
    configuredSchemas: string[],
    allowedTableSet: Set<string>,
  ): Promise<SchemaPrimaryKey[]> {
    const result = await this.postgresService.query<PrimaryKeyRow>(
      `
        SELECT
          LOWER(con.conname) AS constraint_name,
          LOWER(ns.nspname) AS table_schema,
          LOWER(cls.relname) AS table_name,
          LOWER(att.attname) AS column_name,
          cols.ordinality AS column_position
        FROM pg_constraint AS con
        JOIN pg_class AS cls
          ON cls.oid = con.conrelid
        JOIN pg_namespace AS ns
          ON ns.oid = cls.relnamespace
        JOIN unnest(con.conkey) WITH ORDINALITY AS cols(attnum, ordinality)
          ON TRUE
        JOIN pg_attribute AS att
          ON att.attrelid = cls.oid
         AND att.attnum = cols.attnum
        WHERE con.contype = 'p'
          AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
          AND ($1::boolean OR ns.nspname = ANY($2::text[]))
        ORDER BY table_schema, table_name, constraint_name, column_position
      `,
      [includeAllSchemas, configuredSchemas],
    );

    const primaryKeysByConstraint = new Map<string, SchemaPrimaryKey>();
    for (const row of result.rows) {
      const tableFqn = `${row.table_schema.toLowerCase()}.${row.table_name.toLowerCase()}`;
      if (!allowedTableSet.has(tableFqn)) {
        continue;
      }

      const constraintName = row.constraint_name.toLowerCase();
      const key = `${tableFqn}|${constraintName}`;
      const existing = primaryKeysByConstraint.get(key);
      if (existing) {
        existing.columns.push(row.column_name.toLowerCase());
      } else {
        primaryKeysByConstraint.set(key, {
          tableFqn,
          constraintName,
          columns: [row.column_name.toLowerCase()],
        });
      }
    }

    const primaryKeys = Array.from(primaryKeysByConstraint.values());
    primaryKeys.sort((a, b) => {
      const tableDiff = a.tableFqn.localeCompare(b.tableFqn);
      if (tableDiff !== 0) {
        return tableDiff;
      }
      return a.constraintName.localeCompare(b.constraintName);
    });
    return primaryKeys;
  }

  private async loadForeignKeys(
    includeAllSchemas: boolean,
    configuredSchemas: string[],
    allowedTableSet: Set<string>,
  ): Promise<SchemaForeignKey[]> {
    const result = await this.postgresService.query<ForeignKeyRow>(
      `
        SELECT
          LOWER(con.conname) AS constraint_name,
          LOWER(src_ns.nspname) AS from_table_schema,
          LOWER(src_cls.relname) AS from_table_name,
          LOWER(src_att.attname) AS from_column_name,
          LOWER(dst_ns.nspname) AS to_table_schema,
          LOWER(dst_cls.relname) AS to_table_name,
          LOWER(dst_att.attname) AS to_column_name,
          src_cols.ordinality AS column_position
        FROM pg_constraint AS con
        JOIN pg_class AS src_cls
          ON src_cls.oid = con.conrelid
        JOIN pg_namespace AS src_ns
          ON src_ns.oid = src_cls.relnamespace
        JOIN pg_class AS dst_cls
          ON dst_cls.oid = con.confrelid
        JOIN pg_namespace AS dst_ns
          ON dst_ns.oid = dst_cls.relnamespace
        JOIN unnest(con.conkey) WITH ORDINALITY AS src_cols(attnum, ordinality)
          ON TRUE
        JOIN unnest(con.confkey) WITH ORDINALITY AS dst_cols(attnum, ordinality)
          ON dst_cols.ordinality = src_cols.ordinality
        JOIN pg_attribute AS src_att
          ON src_att.attrelid = src_cls.oid
         AND src_att.attnum = src_cols.attnum
        JOIN pg_attribute AS dst_att
          ON dst_att.attrelid = dst_cls.oid
         AND dst_att.attnum = dst_cols.attnum
        WHERE con.contype = 'f'
          AND src_ns.nspname NOT IN ('pg_catalog', 'information_schema')
          AND dst_ns.nspname NOT IN ('pg_catalog', 'information_schema')
          AND ($1::boolean OR (src_ns.nspname = ANY($2::text[]) AND dst_ns.nspname = ANY($2::text[])))
        ORDER BY from_table_schema, from_table_name, constraint_name, column_position
      `,
      [includeAllSchemas, configuredSchemas],
    );

    const foreignKeysByConstraint = new Map<string, SchemaForeignKey>();
    for (const row of result.rows) {
      const fromTableFqn =
        `${row.from_table_schema.toLowerCase()}.${row.from_table_name.toLowerCase()}`;
      const toTableFqn = `${row.to_table_schema.toLowerCase()}.${row.to_table_name.toLowerCase()}`;
      if (!allowedTableSet.has(fromTableFqn) || !allowedTableSet.has(toTableFqn)) {
        continue;
      }

      const constraintName = row.constraint_name.toLowerCase();
      const key = `${fromTableFqn}|${toTableFqn}|${constraintName}`;
      const existing = foreignKeysByConstraint.get(key);
      if (existing) {
        existing.fromColumns.push(row.from_column_name.toLowerCase());
        existing.toColumns.push(row.to_column_name.toLowerCase());
      } else {
        foreignKeysByConstraint.set(key, {
          constraintName,
          fromTableFqn,
          fromColumns: [row.from_column_name.toLowerCase()],
          toTableFqn,
          toColumns: [row.to_column_name.toLowerCase()],
        });
      }
    }

    const foreignKeys = Array.from(foreignKeysByConstraint.values());
    foreignKeys.sort((a, b) => {
      const fromDiff = a.fromTableFqn.localeCompare(b.fromTableFqn);
      if (fromDiff !== 0) {
        return fromDiff;
      }

      const toDiff = a.toTableFqn.localeCompare(b.toTableFqn);
      if (toDiff !== 0) {
        return toDiff;
      }

      return a.constraintName.localeCompare(b.constraintName);
    });
    return foreignKeys;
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

  private buildEmptyGraph(): SchemaContextGraph {
    return {
      tables: [],
      primaryKeys: [],
      foreignKeys: [],
    };
  }
}
