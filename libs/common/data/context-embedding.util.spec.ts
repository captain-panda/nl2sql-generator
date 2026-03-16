import { SchemaContextTable, SummaryCatalog } from '@common/types';

import { buildEmbeddedContextItems } from './context-embedding.util';

describe('context-embedding.util', () => {
  const tables: SchemaContextTable[] = [
    {
      tableFqn: 'sales.orders',
      schemaName: 'sales',
      tableName: 'orders',
      description: 'Order rows.',
      columns: ['id'],
      columnTypes: {
        id: 'integer',
      },
    },
    {
      tableFqn: 'support.tickets',
      schemaName: 'support',
      tableName: 'tickets',
      description: 'Ticket rows.',
      columns: ['id'],
      columnTypes: {
        id: 'integer',
      },
    },
  ];

  const catalog: SummaryCatalog = {
    schemas: {
      sales: 'Sales domain.',
      support: 'Support domain.',
    },
    tables: {
      'sales.orders': 'Order rows.',
      'support.tickets': 'Ticket rows.',
    },
  };

  it('builds schema and table embedding items from curated catalog text', () => {
    const items = buildEmbeddedContextItems(tables, catalog);

    expect(items).toEqual([
      expect.objectContaining({
        itemType: 'schema',
        itemKey: 'sales',
        schemaName: 'sales',
        description: 'Schema sales. Sales domain.',
      }),
      expect.objectContaining({
        itemType: 'schema',
        itemKey: 'support',
        schemaName: 'support',
        description: 'Schema support. Support domain.',
      }),
      expect.objectContaining({
        itemType: 'table',
        itemKey: 'sales.orders',
        schemaName: 'sales',
        description: 'Schema sales. Sales domain. Table sales.orders. Order rows.',
      }),
      expect.objectContaining({
        itemType: 'table',
        itemKey: 'support.tickets',
        schemaName: 'support',
        description:
          'Schema support. Support domain. Table support.tickets. Ticket rows.',
      }),
    ]);
  });

  it('updates metadata hashes when curated text changes', () => {
    const original = buildEmbeddedContextItems(tables, catalog);
    const updated = buildEmbeddedContextItems(tables, {
      ...catalog,
      tables: {
        ...catalog.tables,
        'sales.orders': 'Updated order rows.',
      },
    });

    const originalSalesTable = original.find((item) => item.itemKey === 'sales.orders');
    const updatedSalesTable = updated.find((item) => item.itemKey === 'sales.orders');

    expect(originalSalesTable?.metadataHash).not.toBe(updatedSalesTable?.metadataHash);
  });
});
