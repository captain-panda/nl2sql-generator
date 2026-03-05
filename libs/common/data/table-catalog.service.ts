import { Injectable, Logger } from '@nestjs/common';

import { EnvService } from '@common/config/env';
import {
  SchemaCheckConstraint,
  SchemaColumnRule,
  SchemaContextGraph,
  SchemaContextTable,
  SchemaExclusionConstraint,
  SchemaForeignKey,
  SchemaPrimaryKey,
  SchemaUniqueKey,
} from '@common/types';

import { PostgresService } from './postgres.service';

interface TableCatalogRow {
  table_schema: string;
  table_name: string;
  column_name: string | null;
  data_type: string | null;
  udt_name: string | null;
  is_nullable: string | null;
  column_default: string | null;
}

interface ColumnDescriptor {
  name: string;
  type: string;
  isNotNull: boolean;
  defaultExpression: string | null;
}

interface ConstraintRow {
  constraint_type: string;
  constraint_name: string;
  table_schema: string;
  table_name: string;
  column_name: string | null;
  column_position: number | null;
  ref_table_schema: string | null;
  ref_table_name: string | null;
  ref_column_name: string | null;
  constraint_definition: string | null;
}

interface ConstraintLoadResult {
  primaryKeys: SchemaPrimaryKey[];
  foreignKeys: SchemaForeignKey[];
  uniqueKeys: SchemaUniqueKey[];
  checkConstraints: SchemaCheckConstraint[];
  exclusionConstraints: SchemaExclusionConstraint[];
}

interface EnumColumnValueRow {
  table_schema: string;
  table_name: string;
  column_name: string;
  enum_label: string;
}

interface DistinctColumnValueRow {
  value: string | null;
}

const CATEGORICAL_VALUE_HINT_LIMIT = 30;
const CATEGORICAL_VALUE_HINT_QUERY_LIMIT = CATEGORICAL_VALUE_HINT_LIMIT + 1;
const CATEGORICAL_TEXT_COLUMN_NAME_REGEX = /(status|state|type)/i;
const TEXT_LIKE_COLUMN_TYPES = new Set([
  'text',
  'character varying',
  'character',
  'varchar',
  'bpchar',
  'citext',
]);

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

    const { tables, columnRules } = await this.loadAllowedTables(
      includeAllSchemas,
      configuredSchemas,
    );
    if (!tables.length) {
      this.logger.warn('No allowed report tables were discovered.');
      return this.buildEmptyGraph();
    }

    const tableFqnSet = new Set(tables.map((table) => table.tableFqn));
    const {
      primaryKeys,
      foreignKeys,
      uniqueKeys,
      checkConstraints,
      exclusionConstraints,
    } = await this.loadConstraints(includeAllSchemas, configuredSchemas, tableFqnSet);

    this.logger.debug(
      `Loaded schema graph from metadata. tableCount=${tables.length} primaryKeyCount=${primaryKeys.length} foreignKeyCount=${foreignKeys.length} uniqueKeyCount=${uniqueKeys.length} checkConstraintCount=${checkConstraints.length} exclusionConstraintCount=${exclusionConstraints.length} columnRuleCount=${columnRules.length} includeAllSchemas=${includeAllSchemas}`,
    );

    return {
      tables,
      primaryKeys,
      foreignKeys,
      uniqueKeys,
      checkConstraints,
      exclusionConstraints,
      columnRules,
      schemaSummaries: [],
    };
  }

  private async loadAllowedTables(
    includeAllSchemas: boolean,
    configuredSchemas: string[],
  ): Promise<{ tables: SchemaContextTable[]; columnRules: SchemaColumnRule[] }> {
    const baseQuery = `
      SELECT
        t.table_schema,
        t.table_name,
        c.column_name,
        c.data_type,
        c.udt_name,
        c.is_nullable,
        c.column_default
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
    const userDefinedColumnSet = new Set<string>();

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
          columnTypes: {},
        });
      }

      if (row.column_name) {
        const columnName = row.column_name;
        const columnType = this.resolveColumnType(row.data_type, row.udt_name);
        tableMap.get(tableFqn)?.columns.push(columnName);
        tableMap.get(tableFqn)!.columnTypes[columnName] = columnType;
        if (row.data_type?.toLowerCase().trim() === 'user-defined') {
          userDefinedColumnSet.add(`${tableFqn}.${columnName.toLowerCase()}`);
        }

        const descriptors = columnDescriptorsByTable.get(tableFqn) ?? [];
        descriptors.push({
          name: columnName,
          type: columnType,
          isNotNull: row.is_nullable?.toUpperCase() === 'NO',
          defaultExpression: row.column_default?.trim() ?? null,
        });
        columnDescriptorsByTable.set(tableFqn, descriptors);
      }
    }

    const discoveredTables = Array.from(tableMap.values());
    const categoricalValueHintsByTable = await this.loadCategoricalValueHints(
      discoveredTables,
      includeAllSchemas,
      configuredSchemas,
      userDefinedColumnSet,
    );

    const tables = Array.from(tableMap.values()).map((table) => {
      const categoricalValueHints = categoricalValueHintsByTable.get(table.tableFqn);
      return {
        ...table,
        ...(categoricalValueHints ? { categoricalValueHints } : {}),
        description: this.buildTableDescription(
          table.schemaName,
          table.tableName,
          columnDescriptorsByTable.get(table.tableFqn) ?? [],
          categoricalValueHints,
        ),
      };
    });

    tables.sort((a, b) => a.tableFqn.localeCompare(b.tableFqn));

    const columnRules: SchemaColumnRule[] = [];
    for (const [tableFqn, descriptors] of columnDescriptorsByTable.entries()) {
      for (const descriptor of descriptors) {
        if (descriptor.isNotNull) {
          columnRules.push({
            tableFqn,
            columnName: descriptor.name,
            ruleType: 'NOT_NULL',
          });
        }

        if (descriptor.defaultExpression) {
          columnRules.push({
            tableFqn,
            columnName: descriptor.name,
            ruleType: 'DEFAULT',
            expression: descriptor.defaultExpression,
          });
        }
      }
    }

    columnRules.sort((a, b) => {
      const tableDiff = a.tableFqn.localeCompare(b.tableFqn);
      if (tableDiff !== 0) {
        return tableDiff;
      }

      const columnDiff = a.columnName.localeCompare(b.columnName);
      if (columnDiff !== 0) {
        return columnDiff;
      }

      return a.ruleType.localeCompare(b.ruleType);
    });

    return { tables, columnRules };
  }

  private async loadConstraints(
    includeAllSchemas: boolean,
    configuredSchemas: string[],
    allowedTableSet: Set<string>,
  ): Promise<ConstraintLoadResult> {
    const result = await this.postgresService.query<ConstraintRow>(
      `
        SELECT
          LOWER(con.contype::text) AS constraint_type,
          LOWER(con.conname) AS constraint_name,
          LOWER(src_ns.nspname) AS table_schema,
          LOWER(src_cls.relname) AS table_name,
          src_att.attname AS column_name,
          key_cols.ordinality AS column_position,
          LOWER(dst_ns.nspname) AS ref_table_schema,
          LOWER(dst_cls.relname) AS ref_table_name,
          dst_att.attname AS ref_column_name,
          pg_get_constraintdef(con.oid, true) AS constraint_definition
        FROM pg_constraint AS con
        JOIN pg_class AS src_cls
          ON src_cls.oid = con.conrelid
        JOIN pg_namespace AS src_ns
          ON src_ns.oid = src_cls.relnamespace
        LEFT JOIN pg_class AS dst_cls
          ON dst_cls.oid = con.confrelid
        LEFT JOIN pg_namespace AS dst_ns
          ON dst_ns.oid = dst_cls.relnamespace
        LEFT JOIN LATERAL (
          SELECT
            src_cols.attnum AS src_attnum,
            src_cols.ordinality,
            CASE
              WHEN con.contype = 'f'
              THEN con.confkey[src_cols.ordinality]
              ELSE NULL::smallint
            END AS dst_attnum
          FROM unnest(
            CASE
              WHEN con.conkey IS NULL OR array_length(con.conkey, 1) = 0
              THEN ARRAY[NULL::smallint]
              ELSE con.conkey
            END
          ) WITH ORDINALITY AS src_cols(attnum, ordinality)
        ) AS key_cols
          ON TRUE
        LEFT JOIN pg_attribute AS src_att
          ON src_att.attrelid = src_cls.oid
         AND src_att.attnum = key_cols.src_attnum
        LEFT JOIN pg_attribute AS dst_att
          ON dst_att.attrelid = dst_cls.oid
         AND dst_att.attnum = key_cols.dst_attnum
        WHERE con.contype IN ('p', 'f', 'u', 'c', 'x')
          AND src_ns.nspname NOT IN ('pg_catalog', 'information_schema')
          AND ($1::boolean OR src_ns.nspname = ANY($2::text[]))
          AND (
            con.contype <> 'f'
            OR (
              dst_ns.nspname IS NOT NULL
              AND dst_ns.nspname NOT IN ('pg_catalog', 'information_schema')
              AND ($1::boolean OR dst_ns.nspname = ANY($2::text[]))
            )
          )
        ORDER BY table_schema, table_name, constraint_type, constraint_name, column_position NULLS FIRST
      `,
      [includeAllSchemas, configuredSchemas],
    );

    const primaryKeysByConstraint = new Map<string, SchemaPrimaryKey>();
    const foreignKeysByConstraint = new Map<string, SchemaForeignKey>();
    const uniqueKeysByConstraint = new Map<string, SchemaUniqueKey>();
    const checkConstraintsByConstraint = new Map<string, SchemaCheckConstraint>();
    const exclusionConstraintsByConstraint = new Map<string, SchemaExclusionConstraint>();

    for (const row of result.rows) {
      const tableFqn = `${row.table_schema.toLowerCase()}.${row.table_name.toLowerCase()}`;
      if (!allowedTableSet.has(tableFqn)) {
        continue;
      }

      const constraintName = row.constraint_name.toLowerCase();

      if (row.constraint_type === 'p') {
        const key = `${tableFqn}|${constraintName}`;
        const existing = primaryKeysByConstraint.get(key);
        if (existing) {
          this.appendColumnIfPresent(existing.columns, row.column_name);
        } else {
          const primaryKey: SchemaPrimaryKey = {
            tableFqn,
            constraintName,
            columns: [],
          };
          this.appendColumnIfPresent(primaryKey.columns, row.column_name);
          primaryKeysByConstraint.set(key, primaryKey);
        }
        continue;
      }

      if (row.constraint_type === 'f') {
        const toTableSchema = row.ref_table_schema?.toLowerCase();
        const toTableName = row.ref_table_name?.toLowerCase();
        const fromColumnName = row.column_name;
        const toColumnName = row.ref_column_name;

        if (!toTableSchema || !toTableName || !fromColumnName || !toColumnName) {
          continue;
        }

        const toTableFqn = `${toTableSchema}.${toTableName}`;
        if (!allowedTableSet.has(toTableFqn)) {
          continue;
        }

        const key = `${tableFqn}|${toTableFqn}|${constraintName}`;
        const existing = foreignKeysByConstraint.get(key);
        if (existing) {
          existing.fromColumns.push(fromColumnName);
          existing.toColumns.push(toColumnName);
        } else {
          foreignKeysByConstraint.set(key, {
            constraintName,
            fromTableFqn: tableFqn,
            fromColumns: [fromColumnName],
            toTableFqn,
            toColumns: [toColumnName],
          });
        }
        continue;
      }

      if (row.constraint_type === 'u') {
        const key = `${tableFqn}|${constraintName}`;
        const existing = uniqueKeysByConstraint.get(key);
        if (existing) {
          this.appendColumnIfPresent(existing.columns, row.column_name);
        } else {
          const uniqueKey: SchemaUniqueKey = {
            tableFqn,
            constraintName,
            columns: [],
          };
          this.appendColumnIfPresent(uniqueKey.columns, row.column_name);
          uniqueKeysByConstraint.set(key, uniqueKey);
        }
        continue;
      }

      if (row.constraint_type === 'c') {
        const key = `${tableFqn}|${constraintName}`;
        const existing = checkConstraintsByConstraint.get(key);
        if (existing) {
          this.appendColumnIfPresent(existing.columns, row.column_name);
        } else {
          const checkConstraint: SchemaCheckConstraint = {
            tableFqn,
            constraintName,
            columns: [],
            expression: row.constraint_definition ?? '',
          };
          this.appendColumnIfPresent(checkConstraint.columns, row.column_name);
          checkConstraintsByConstraint.set(key, checkConstraint);
        }
        continue;
      }

      if (row.constraint_type === 'x') {
        const key = `${tableFqn}|${constraintName}`;
        const existing = exclusionConstraintsByConstraint.get(key);
        if (existing) {
          this.appendColumnIfPresent(existing.columns, row.column_name);
        } else {
          const exclusionConstraint: SchemaExclusionConstraint = {
            tableFqn,
            constraintName,
            columns: [],
            definition: row.constraint_definition ?? '',
          };
          this.appendColumnIfPresent(exclusionConstraint.columns, row.column_name);
          exclusionConstraintsByConstraint.set(key, exclusionConstraint);
        }
      }
    }

    const primaryKeys = Array.from(primaryKeysByConstraint.values());
    primaryKeys.sort((a, b) => this.compareByTableAndConstraint(a, b));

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

    const uniqueKeys = Array.from(uniqueKeysByConstraint.values());
    uniqueKeys.sort((a, b) => this.compareByTableAndConstraint(a, b));

    const checkConstraints = Array.from(checkConstraintsByConstraint.values());
    checkConstraints.sort((a, b) => this.compareByTableAndConstraint(a, b));

    const exclusionConstraints = Array.from(exclusionConstraintsByConstraint.values());
    exclusionConstraints.sort((a, b) => this.compareByTableAndConstraint(a, b));

    return {
      primaryKeys,
      foreignKeys,
      uniqueKeys,
      checkConstraints,
      exclusionConstraints,
    };
  }

  private async loadCategoricalValueHints(
    tables: SchemaContextTable[],
    includeAllSchemas: boolean,
    configuredSchemas: string[],
    userDefinedColumnSet: Set<string>,
  ): Promise<Map<string, Record<string, string[]>>> {
    if (!tables.length) {
      return new Map();
    }

    const allowedTableSet = new Set(tables.map((table) => table.tableFqn));
    const hintsByTable = new Map<string, Map<string, string[]>>();

    if (userDefinedColumnSet.size) {
      const enumRows = await this.loadEnumCategoricalValueHints(
        includeAllSchemas,
        configuredSchemas,
      );
      for (const row of enumRows) {
        const tableFqn = `${row.table_schema.toLowerCase()}.${row.table_name.toLowerCase()}`;
        const columnName = row.column_name;
        if (!allowedTableSet.has(tableFqn)) {
          continue;
        }

        const normalizedKey = `${tableFqn}.${columnName.toLowerCase()}`;
        if (!userDefinedColumnSet.has(normalizedKey)) {
          continue;
        }

        this.addCategoricalHint(hintsByTable, tableFqn, columnName, [row.enum_label]);
      }
    }

    const sortedTables = [...tables].sort((a, b) => a.tableFqn.localeCompare(b.tableFqn));
    for (const table of sortedTables) {
      for (const columnName of table.columns) {
        if (!CATEGORICAL_TEXT_COLUMN_NAME_REGEX.test(columnName)) {
          continue;
        }

        if (!this.isTextLikeColumnType(table.columnTypes[columnName])) {
          continue;
        }

        const existingHints = hintsByTable.get(table.tableFqn)?.get(columnName);
        if (existingHints?.length) {
          continue;
        }

        try {
          const values = await this.loadDistinctColumnValues(
            table.schemaName,
            table.tableName,
            columnName,
          );
          if (values.length === 0 || values.length > CATEGORICAL_VALUE_HINT_LIMIT) {
            continue;
          }

          this.addCategoricalHint(hintsByTable, table.tableFqn, columnName, values);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `Skipping categorical profiling for ${table.tableFqn}.${columnName}. reason=${message}`,
          );
        }
      }
    }

    const normalizedHintsByTable = new Map<string, Record<string, string[]>>();
    for (const [tableFqn, columnHintMap] of hintsByTable.entries()) {
      const normalizedEntries = Array.from(columnHintMap.entries())
        .map(([columnName, values]) => {
          const normalizedValues = Array.from(
            new Set(
              values
                .map((value) => value.trim())
                .filter((value) => value.length > 0),
            ),
          ).slice(0, CATEGORICAL_VALUE_HINT_LIMIT);

          return [columnName, normalizedValues] as const;
        })
        .filter(([, values]) => values.length > 0)
        .sort((left, right) => left[0].localeCompare(right[0]));

      if (!normalizedEntries.length) {
        continue;
      }

      normalizedHintsByTable.set(tableFqn, Object.fromEntries(normalizedEntries));
    }

    return normalizedHintsByTable;
  }

  private async loadEnumCategoricalValueHints(
    includeAllSchemas: boolean,
    configuredSchemas: string[],
  ): Promise<EnumColumnValueRow[]> {
    const result = await this.postgresService.query<EnumColumnValueRow>(
      `
        SELECT
          LOWER(ns.nspname) AS table_schema,
          LOWER(cls.relname) AS table_name,
          att.attname AS column_name,
          enum.enumlabel AS enum_label
        FROM pg_attribute AS att
        JOIN pg_class AS cls
          ON cls.oid = att.attrelid
        JOIN pg_namespace AS ns
          ON ns.oid = cls.relnamespace
        JOIN pg_type AS typ
          ON typ.oid = att.atttypid
        JOIN pg_enum AS enum
          ON enum.enumtypid = typ.oid
        WHERE att.attnum > 0
          AND NOT att.attisdropped
          AND cls.relkind IN ('r', 'p')
          AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
          AND ($1::boolean OR ns.nspname = ANY($2::text[]))
        ORDER BY table_schema, table_name, column_name, enum.enumsortorder
      `,
      [includeAllSchemas, configuredSchemas],
    );

    return result.rows;
  }

  private async loadDistinctColumnValues(
    schemaName: string,
    tableName: string,
    columnName: string,
  ): Promise<string[]> {
    const columnIdentifier = this.formatSqlIdentifier(columnName);
    const query = `
      SELECT DISTINCT CAST(${columnIdentifier} AS text) AS value
      FROM ${this.formatSqlIdentifier(schemaName)}.${this.formatSqlIdentifier(tableName)}
      WHERE ${columnIdentifier} IS NOT NULL
      ORDER BY 1
      LIMIT ${CATEGORICAL_VALUE_HINT_QUERY_LIMIT}
    `;

    const result = await this.postgresService.query<DistinctColumnValueRow>(query);
    return result.rows
      .map((row) => row.value ?? '')
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
  }

  private addCategoricalHint(
    hintsByTable: Map<string, Map<string, string[]>>,
    tableFqn: string,
    columnName: string,
    values: string[],
  ): void {
    if (!values.length) {
      return;
    }

    let tableHints = hintsByTable.get(tableFqn);
    if (!tableHints) {
      tableHints = new Map<string, string[]>();
      hintsByTable.set(tableFqn, tableHints);
    }

    const existingValues = tableHints.get(columnName) ?? [];
    tableHints.set(columnName, [...existingValues, ...values]);
  }

  private compareByTableAndConstraint(
    left: { tableFqn: string; constraintName: string },
    right: { tableFqn: string; constraintName: string },
  ): number {
    const tableDiff = left.tableFqn.localeCompare(right.tableFqn);
    if (tableDiff !== 0) {
      return tableDiff;
    }

    return left.constraintName.localeCompare(right.constraintName);
  }

  private appendColumnIfPresent(columns: string[], columnName: string | null): void {
    if (!columnName) {
      return;
    }

    columns.push(columnName);
  }

  private buildTableDescription(
    schemaName: string,
    tableName: string,
    columns: ColumnDescriptor[],
    categoricalValueHints?: Record<string, string[]>,
  ): string {
    const trimmedColumns = columns.slice(0, 50);
    const columnsPart = trimmedColumns.length
      ? `columns: ${trimmedColumns
          .map((column) => `${this.formatSqlIdentifier(column.name)}:${column.type}`)
          .join(', ')}`
      : 'columns unavailable';
    const categoricalHintEntries = Object.entries(categoricalValueHints ?? {})
      .filter(([, values]) => values.length > 0)
      .sort((left, right) => left[0].localeCompare(right[0]));
    const categoricalHintsPart = categoricalHintEntries.length
      ? ` Categorical value hints: ${categoricalHintEntries
          .map(
            ([columnName, values]) =>
              `${this.formatSqlIdentifier(columnName)}=[${values.join(' | ')}]`,
          )
          .join(', ')}.`
      : '';

    return `Table ${schemaName}.${tableName} with ${columnsPart}.${categoricalHintsPart}`;
  }

  private formatSqlIdentifier(identifier: string): string {
    return /^[a-z_][a-z0-9_]*$/.test(identifier)
      ? identifier
      : `"${identifier.replace(/"/g, '""')}"`;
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

  private isTextLikeColumnType(columnType: string | undefined): boolean {
    if (!columnType) {
      return false;
    }

    const normalized = columnType.toLowerCase().trim();
    return (
      TEXT_LIKE_COLUMN_TYPES.has(normalized) ||
      normalized.startsWith('character varying') ||
      normalized.startsWith('varchar')
    );
  }

  private buildEmptyGraph(): SchemaContextGraph {
    return {
      tables: [],
      primaryKeys: [],
      foreignKeys: [],
      uniqueKeys: [],
      checkConstraints: [],
      exclusionConstraints: [],
      columnRules: [],
      schemaSummaries: [],
    };
  }
}
