import { createHash } from 'crypto';

import {
  EmbeddedContextItem,
  SchemaContextTable,
  SummaryCatalog,
} from '@common/types';

import { getSchemaNamesFromTables } from './summary-catalog.util';
import {
  buildSchemaEmbeddingDescription,
  buildTableEmbeddingDescription,
  getNormalizedTableEmbeddingMetadata,
} from './schema-context-render.util';

export function buildEmbeddedContextItems(
  tables: SchemaContextTable[],
  catalog: SummaryCatalog,
): EmbeddedContextItem[] {
  const schemaItems = getSchemaNamesFromTables(tables).map((schemaName) => {
    const summary = catalog.schemas[schemaName];
    const description = buildSchemaEmbeddingDescription({
      schemaName,
      schemaSummary: summary,
      tables,
    });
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
        tables: tables
          .filter((table) => table.schemaName === schemaName)
          .map((table) => table.tableFqn)
          .sort((left, right) => left.localeCompare(right)),
      }),
    };
  });

  const tableItems = [...tables]
    .sort((left, right) => left.tableFqn.localeCompare(right.tableFqn))
    .map((table) => {
      const schemaSummary = catalog.schemas[table.schemaName];
      const tableDescription = table.description || catalog.tables[table.tableFqn];
      const description = buildTableEmbeddingDescription({
        table: {
          ...table,
          description: tableDescription,
        },
        schemaSummary,
      });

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
          ...getNormalizedTableEmbeddingMetadata(table),
        }),
      };
    });

  return [...schemaItems, ...tableItems];
}

function hashContextItem(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
