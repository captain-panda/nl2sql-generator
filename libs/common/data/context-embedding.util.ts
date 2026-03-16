import { createHash } from 'crypto';

import {
  EmbeddedContextItem,
  SchemaContextTable,
  SummaryCatalog,
} from '@common/types';

import { getSchemaNamesFromTables } from './summary-catalog.util';

export function buildEmbeddedContextItems(
  tables: SchemaContextTable[],
  catalog: SummaryCatalog,
): EmbeddedContextItem[] {
  const schemaItems = getSchemaNamesFromTables(tables).map((schemaName) => {
    const summary = catalog.schemas[schemaName];
    const description = `Schema ${schemaName}. ${summary}`;
    return {
      itemType: 'schema' as const,
      itemKey: schemaName,
      schemaName,
      description,
      metadataHash: hashContextItem({
        itemType: 'schema',
        itemKey: schemaName,
        schemaName,
        summary,
      }),
    };
  });

  const tableItems = [...tables]
    .sort((left, right) => left.tableFqn.localeCompare(right.tableFqn))
    .map((table) => {
      const schemaSummary = catalog.schemas[table.schemaName];
      const tableDescription = catalog.tables[table.tableFqn];
      const description = [
        `Schema ${table.schemaName}. ${schemaSummary}`,
        `Table ${table.tableFqn}. ${tableDescription}`,
      ].join(' ');

      return {
        itemType: 'table' as const,
        itemKey: table.tableFqn,
        schemaName: table.schemaName,
        description,
        metadataHash: hashContextItem({
          itemType: 'table',
          itemKey: table.tableFqn,
          schemaName: table.schemaName,
          schemaSummary,
          tableDescription,
        }),
      };
    });

  return [...schemaItems, ...tableItems];
}

function hashContextItem(payload: Record<string, string>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
