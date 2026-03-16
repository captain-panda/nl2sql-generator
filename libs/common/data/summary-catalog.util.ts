import { readFileSync } from 'fs';
import { resolve } from 'path';

import {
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
    .filter((key) => key !== 'schemas' && key !== 'tables');
  if (extraRootKeys.length > 0) {
    throw new Error(
      `Summary catalog ${sourceLabel} contains unsupported root keys: ${extraRootKeys.join(', ')}.`,
    );
  }

  const schemas = normalizeStringMap(parsed.schemas, 'schemas', sourceLabel);
  const tables = normalizeStringMap(parsed.tables, 'tables', sourceLabel);

  return { schemas, tables };
}

export function validateSummaryCatalogCoverage(
  catalog: SummaryCatalog,
  tables: SchemaContextTable[],
): void {
  const allowedSchemaNames = getSchemaNamesFromTables(tables);
  const allowedSchemaSet = new Set(allowedSchemaNames);
  const allowedTableNames = tables.map((table) => table.tableFqn).sort((a, b) =>
    a.localeCompare(b),
  );
  const allowedTableSet = new Set(allowedTableNames);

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
