import { readFileSync } from 'fs';
import { resolve } from 'path';

import {
  BusinessKeyJoin,
  SchemaContextTable,
  SchemaSummary,
  SummaryCatalog,
} from '@common/types';

const SUMMARY_CATALOG_PATH = resolve(process.cwd(), 'docs/summary-map.json');
const MAX_COVERAGE_ERROR_LIST_SIZE = 10;

export function getSummaryCatalogPath(): string {
  return SUMMARY_CATALOG_PATH;
}

export function loadSummaryCatalogFromFile(
  filePath = SUMMARY_CATALOG_PATH,
): SummaryCatalog {
  let raw: string;

  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read summary catalog at ${filePath}: ${message}`);
  }

  return parseSummaryCatalog(raw, filePath);
}

export function parseSummaryCatalog(
  raw: string,
  sourceLabel = SUMMARY_CATALOG_PATH,
): SummaryCatalog {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Summary catalog ${sourceLabel} is not valid JSON: ${message}`);
  }

  if (!isPlainObject(parsed)) {
    throw new Error(
      `Summary catalog ${sourceLabel} must be a JSON object with "schemas" and "tables" sections.`,
    );
  }

  const extraRootKeys = Object.keys(parsed)
    .map((key) => key.trim())
    .filter((key) => key !== 'schemas' && key !== 'tables' && key !== 'businessKeyJoins');
  if (extraRootKeys.length > 0) {
    throw new Error(
      `Summary catalog ${sourceLabel} contains unsupported root keys: ${extraRootKeys.join(', ')}.`,
    );
  }

  const schemas = normalizeStringMap(parsed.schemas, 'schemas', sourceLabel);
  const tables = normalizeStringMap(parsed.tables, 'tables', sourceLabel);
  const businessKeyJoins = normalizeBusinessKeyJoins(
    parsed.businessKeyJoins,
    sourceLabel,
  );

  return { schemas, tables, ...(businessKeyJoins ? { businessKeyJoins } : {}) };
}

export function validateSummaryCatalogCoverage(
  catalog: SummaryCatalog,
  tables: SchemaContextTable[],
): SummaryCatalog {
  const allowedSchemaNames = getSchemaNamesFromTables(tables);
  const allowedSchemaSet = new Set(allowedSchemaNames);
  const allowedTableNames = tables.map((table) => table.tableFqn).sort((a, b) =>
    a.localeCompare(b),
  );
  const allowedTableSet = new Set(allowedTableNames);
  const tableByFqn = new Map(tables.map((table) => [table.tableFqn, table]));

  const catalogSchemaNames = Object.keys(catalog.schemas).sort((a, b) =>
    a.localeCompare(b),
  );
  const catalogTableNames = Object.keys(catalog.tables).sort((a, b) =>
    a.localeCompare(b),
  );

  const missingSchemas = allowedSchemaNames.filter(
    (schemaName) => !catalog.schemas[schemaName],
  );
  const extraSchemas = catalogSchemaNames.filter(
    (schemaName) => !allowedSchemaSet.has(schemaName),
  );
  const missingTables = allowedTableNames.filter(
    (tableFqn) => !catalog.tables[tableFqn],
  );
  const extraTables = catalogTableNames.filter(
    (tableFqn) => !allowedTableSet.has(tableFqn),
  );

  const issues: string[] = [];

  if (missingSchemas.length > 0) {
    issues.push(
      `missing schema summaries: ${formatCoverageValues(missingSchemas)}`,
    );
  }

  if (extraSchemas.length > 0) {
    issues.push(
      `extra schema summaries outside the allowed set: ${formatCoverageValues(extraSchemas)}`,
    );
  }

  if (missingTables.length > 0) {
    issues.push(
      `missing table descriptions: ${formatCoverageValues(missingTables)}`,
    );
  }

  if (extraTables.length > 0) {
    issues.push(
      `extra table descriptions outside the allowed set: ${formatCoverageValues(extraTables)}`,
    );
  }

  if (issues.length > 0) {
    throw new Error(`Summary catalog coverage mismatch: ${issues.join('; ')}.`);
  }

  const businessKeyJoins = (catalog.businessKeyJoins ?? []).map((join, index) =>
    resolveBusinessKeyJoin(join, tableByFqn, index),
  );

  return businessKeyJoins.length
    ? {
        ...catalog,
        businessKeyJoins,
      }
    : {
        ...catalog,
      };
}

export function applyTableDescriptionsFromCatalog(
  tables: SchemaContextTable[],
  catalog: SummaryCatalog,
): SchemaContextTable[] {
  return tables.map((table) => ({
    ...table,
    description: catalog.tables[table.tableFqn],
  }));
}

export function buildSchemaSummariesFromCatalog(
  tables: SchemaContextTable[],
  catalog: SummaryCatalog,
): SchemaSummary[] {
  return getSchemaNamesFromTables(tables).map((schemaName) => ({
    schemaName,
    summary: catalog.schemas[schemaName],
  }));
}

export function getSchemaNamesFromTables(tables: SchemaContextTable[]): string[] {
  return Array.from(new Set(tables.map((table) => table.schemaName))).sort((a, b) =>
    a.localeCompare(b),
  );
}

function normalizeStringMap(
  value: unknown,
  sectionName: 'schemas' | 'tables',
  sourceLabel: string,
): Record<string, string> {
  if (!isPlainObject(value)) {
    throw new Error(
      `Summary catalog ${sourceLabel} section "${sectionName}" must be a JSON object.`,
    );
  }

  const normalized: Record<string, string> = {};

  for (const [rawKey, rawValue] of Object.entries(value)) {
    if (typeof rawValue !== 'string') {
      throw new Error(
        `Summary catalog ${sourceLabel} section "${sectionName}" has a non-string value for key "${rawKey}".`,
      );
    }

    const normalizedKey = rawKey.trim().toLowerCase();
    const normalizedValue = rawValue.trim();

    if (!normalizedKey) {
      throw new Error(
        `Summary catalog ${sourceLabel} section "${sectionName}" contains an empty key.`,
      );
    }

    if (!normalizedValue) {
      throw new Error(
        `Summary catalog ${sourceLabel} section "${sectionName}" contains an empty value for key "${normalizedKey}".`,
      );
    }

    normalized[normalizedKey] = normalizedValue;
  }

  return normalized;
}

function normalizeBusinessKeyJoins(
  value: unknown,
  sourceLabel: string,
): BusinessKeyJoin[] | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new Error(
      `Summary catalog ${sourceLabel} section "businessKeyJoins" must be an array.`,
    );
  }

  return value.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new Error(
        `Summary catalog ${sourceLabel} section "businessKeyJoins" contains a non-object entry at index ${index}.`,
      );
    }

    const fromTableFqn = normalizeRequiredString(
      entry.fromTableFqn,
      sourceLabel,
      index,
      'fromTableFqn',
      true,
    );
    const toTableFqn = normalizeRequiredString(
      entry.toTableFqn,
      sourceLabel,
      index,
      'toTableFqn',
      true,
    );
    const fromColumns = normalizeColumnList(
      entry.fromColumns,
      sourceLabel,
      index,
      'fromColumns',
    );
    const toColumns = normalizeColumnList(
      entry.toColumns,
      sourceLabel,
      index,
      'toColumns',
    );
    const description = normalizeOptionalString(
      entry.description,
      sourceLabel,
      index,
      'description',
    );

    return description
      ? {
          fromTableFqn,
          fromColumns,
          toTableFqn,
          toColumns,
          description,
        }
      : {
          fromTableFqn,
          fromColumns,
          toTableFqn,
          toColumns,
        };
  });
}

function resolveBusinessKeyJoin(
  join: BusinessKeyJoin,
  tableByFqn: Map<string, SchemaContextTable>,
  index: number,
): BusinessKeyJoin {
  const fromTable = tableByFqn.get(join.fromTableFqn);
  if (!fromTable) {
    throw new Error(
      `Summary catalog businessKeyJoins[${index}] references unknown table "${join.fromTableFqn}".`,
    );
  }

  const toTable = tableByFqn.get(join.toTableFqn);
  if (!toTable) {
    throw new Error(
      `Summary catalog businessKeyJoins[${index}] references unknown table "${join.toTableFqn}".`,
    );
  }

  if (join.fromColumns.length !== join.toColumns.length) {
    throw new Error(
      `Summary catalog businessKeyJoins[${index}] must provide the same number of fromColumns and toColumns.`,
    );
  }

  return {
    ...join,
    fromColumns: join.fromColumns.map((columnName) =>
      resolveColumnName(fromTable, columnName, index, join.fromTableFqn),
    ),
    toColumns: join.toColumns.map((columnName) =>
      resolveColumnName(toTable, columnName, index, join.toTableFqn),
    ),
  };
}

function resolveColumnName(
  table: SchemaContextTable,
  rawColumnName: string,
  index: number,
  tableFqn: string,
): string {
  const resolvedColumnName = table.columns.find(
    (columnName) => columnName.toLowerCase() === rawColumnName.toLowerCase(),
  );
  if (!resolvedColumnName) {
    throw new Error(
      `Summary catalog businessKeyJoins[${index}] references unknown column "${tableFqn}.${rawColumnName}".`,
    );
  }

  return resolvedColumnName;
}

function normalizeRequiredString(
  value: unknown,
  sourceLabel: string,
  index: number,
  fieldName: string,
  lowerCase = false,
): string {
  if (typeof value !== 'string') {
    throw new Error(
      `Summary catalog ${sourceLabel} section "businessKeyJoins" entry ${index} has a non-string "${fieldName}".`,
    );
  }

  const normalized = value.trim();
  if (!normalized) {
    throw new Error(
      `Summary catalog ${sourceLabel} section "businessKeyJoins" entry ${index} contains an empty "${fieldName}".`,
    );
  }

  return lowerCase ? normalized.toLowerCase() : normalized;
}

function normalizeOptionalString(
  value: unknown,
  sourceLabel: string,
  index: number,
  fieldName: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  return normalizeRequiredString(value, sourceLabel, index, fieldName);
}

function normalizeColumnList(
  value: unknown,
  sourceLabel: string,
  index: number,
  fieldName: string,
): string[] {
  if (!Array.isArray(value)) {
    throw new Error(
      `Summary catalog ${sourceLabel} section "businessKeyJoins" entry ${index} field "${fieldName}" must be an array.`,
    );
  }

  if (value.length === 0) {
    throw new Error(
      `Summary catalog ${sourceLabel} section "businessKeyJoins" entry ${index} field "${fieldName}" must not be empty.`,
    );
  }

  return value.map((entry) =>
    normalizeRequiredString(entry, sourceLabel, index, fieldName),
  );
}

function formatCoverageValues(values: string[]): string {
  const rendered = values.slice(0, MAX_COVERAGE_ERROR_LIST_SIZE).join(', ');
  if (values.length <= MAX_COVERAGE_ERROR_LIST_SIZE) {
    return rendered;
  }

  return `${rendered} ...`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
