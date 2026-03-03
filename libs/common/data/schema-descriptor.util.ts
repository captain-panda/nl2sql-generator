import { createHash } from 'crypto';

import { SchemaContextTable, SchemaSummary } from '@common/types';

export interface SchemaDescriptor {
  schemaName: string;
  description: string;
  metadataHash: string;
}

export function buildSchemaDescriptors(
  tables: SchemaContextTable[],
  schemaSummaryMap: Record<string, string>,
): SchemaDescriptor[] {
  const grouped = groupTablesBySchema(tables);
  const descriptors: SchemaDescriptor[] = [];

  for (const [schemaName, schemaTables] of grouped.entries()) {
    const sortedTables = [...schemaTables].sort((a, b) =>
      a.tableFqn.localeCompare(b.tableFqn),
    );
    const summary = resolveSchemaSummary(schemaName, sortedTables, schemaSummaryMap);
    const description = buildSchemaDescription(schemaName, sortedTables, summary);
    const metadataHash = createHash('sha256')
      .update(
        JSON.stringify({
          schemaName,
          summary,
          tables: sortedTables.map((table) => ({
            tableName: table.tableName,
            columns: buildColumnDescriptors(table),
          })),
        }),
      )
      .digest('hex');

    descriptors.push({
      schemaName,
      description,
      metadataHash,
    });
  }

  descriptors.sort((a, b) => a.schemaName.localeCompare(b.schemaName));
  return descriptors;
}

export function buildSchemaSummaries(
  tables: SchemaContextTable[],
  schemaSummaryMap: Record<string, string>,
): SchemaSummary[] {
  const grouped = groupTablesBySchema(tables);
  const summaries: SchemaSummary[] = [];

  for (const [schemaName, schemaTables] of grouped.entries()) {
    const sortedTables = [...schemaTables].sort((a, b) =>
      a.tableFqn.localeCompare(b.tableFqn),
    );

    summaries.push({
      schemaName,
      summary: resolveSchemaSummary(schemaName, sortedTables, schemaSummaryMap),
    });
  }

  summaries.sort((a, b) => a.schemaName.localeCompare(b.schemaName));
  return summaries;
}

export function getSchemaNamesFromTables(tables: SchemaContextTable[]): string[] {
  return Array.from(new Set(tables.map((table) => table.schemaName))).sort((a, b) =>
    a.localeCompare(b),
  );
}

export function buildSchemaDescription(
  schemaName: string,
  tables: SchemaContextTable[],
  summary: string,
): string {
  const tableSummaries = tables.slice(0, 40).map((table) => {
    const columnSummary = buildColumnSignatures(table, 10).join(', ');
    return `${table.tableName}(${columnSummary || 'no columns'})`;
  });

  return `Schema ${schemaName}. Summary: ${summary}. Tables: ${tableSummaries.join('; ') || 'none'}.`;
}

export function resolveSchemaSummary(
  schemaName: string,
  tables: SchemaContextTable[],
  schemaSummaryMap: Record<string, string>,
): string {
  const configuredSummary = schemaSummaryMap[schemaName];
  if (configuredSummary) {
    return configuredSummary;
  }

  return `Schema ${schemaName} contains domain data across ${tables.length} tables.`;
}

function groupTablesBySchema(
  tables: SchemaContextTable[],
): Map<string, SchemaContextTable[]> {
  const grouped = new Map<string, SchemaContextTable[]>();

  for (const table of tables) {
    const schemaTables = grouped.get(table.schemaName);
    if (schemaTables) {
      schemaTables.push(table);
      continue;
    }

    grouped.set(table.schemaName, [table]);
  }

  return grouped;
}

function buildColumnDescriptors(table: SchemaContextTable): Array<{ name: string; type: string }> {
  return table.columns.map((columnName) => ({
    name: columnName,
    type: resolveColumnType(table, columnName),
  }));
}

function buildColumnSignatures(
  table: SchemaContextTable,
  limit: number,
): string[] {
  return buildColumnDescriptors(table)
    .slice(0, limit)
    .map(({ name, type }) => `${name}:${type}`);
}

function resolveColumnType(table: SchemaContextTable, columnName: string): string {
  return table.columnTypes[columnName] ?? 'unknown';
}
