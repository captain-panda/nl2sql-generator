import { SchemaContextTable, SummaryCatalog } from '@common/types';

import { buildEmbeddedContextItems } from './context-embedding.util';

describe('context-embedding.util', () => {
  const tables: SchemaContextTable[] = [
    {
      tableFqn: 'sales.orders',
      schemaName: 'sales',
      tableName: 'orders',
      description: 'Order rows.',
      columns: ['status', 'id'],
      columnTypes: {
        id: 'integer',
        status: 'text',
      },
      categoricalValueHints: {
        status: ['PAID', 'PENDING'],
      },
    },
    {
      tableFqn: 'support.tickets',
      schemaName: 'support',
      tableName: 'tickets',
      description: 'Ticket rows.',
      columns: ['createdAt', 'id'],
      columnTypes: {
        createdAt: 'timestamp with time zone',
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
        description: 'Schema sales. Sales domain. Tables: sales.orders.',
      }),
      expect.objectContaining({
        itemType: 'schema',
        itemKey: 'support',
        schemaName: 'support',
        description: 'Schema support. Support domain. Tables: support.tickets.',
      }),
      expect.objectContaining({
        itemType: 'table',
        itemKey: 'sales.orders',
        schemaName: 'sales',
        description:
          'Schema sales. Sales domain. Table sales.orders. Description: Order rows. Columns: id: integer, status: text. Categorical value hints: status=[PAID | PENDING].',
      }),
      expect.objectContaining({
        itemType: 'table',
        itemKey: 'support.tickets',
        schemaName: 'support',
        description:
          'Schema support. Support domain. Table support.tickets. Description: Ticket rows. Columns: "createdAt": timestamp with time zone, id: integer.',
      }),
    ]);
  });

  it('updates metadata hashes when column metadata changes', () => {
    const original = buildEmbeddedContextItems(tables, catalog);
    const updated = buildEmbeddedContextItems(
      [
        {
          ...tables[0],
          columnTypes: {
            ...tables[0].columnTypes,
            status: 'varchar',
          },
        },
        tables[1],
      ],
      catalog,
    );

    const originalSalesTable = original.find((item) => item.itemKey === 'sales.orders');
    const updatedSalesTable = updated.find((item) => item.itemKey === 'sales.orders');

    expect(originalSalesTable?.metadataHash).not.toBe(updatedSalesTable?.metadataHash);
  });

  it('updates metadata hashes when categorical value hints change', () => {
    const original = buildEmbeddedContextItems(tables, catalog);
    const updated = buildEmbeddedContextItems(
      [
        {
          ...tables[0],
          categoricalValueHints: {
            status: ['PAID', 'REFUNDED'],
          },
        },
        tables[1],
      ],
      catalog,
    );

    const originalSalesTable = original.find((item) => item.itemKey === 'sales.orders');
    const updatedSalesTable = updated.find((item) => item.itemKey === 'sales.orders');

    expect(originalSalesTable?.metadataHash).not.toBe(updatedSalesTable?.metadataHash);
  });
});
