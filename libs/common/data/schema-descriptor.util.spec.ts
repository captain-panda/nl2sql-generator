import { SchemaContextTable } from '@common/types';

import {
  buildSchemaDescriptors,
  buildSchemaSummaries,
  getSchemaNamesFromTables,
} from './schema-descriptor.util';

describe('schema-descriptor.util', () => {
  const tables: SchemaContextTable[] = [
    {
      tableFqn: 'sales.orders',
      schemaName: 'sales',
      tableName: 'orders',
      description: 'Orders table',
      columns: ['id', 'customer_id', 'total'],
      columnTypes: {
        id: 'integer',
        customer_id: 'integer',
        total: 'numeric',
      },
    },
    {
      tableFqn: 'sales.customers',
      schemaName: 'sales',
      tableName: 'customers',
      description: 'Customers table',
      columns: ['id', 'name'],
      columnTypes: {
        id: 'integer',
        name: 'text',
      },
    },
    {
      tableFqn: 'support.tickets',
      schemaName: 'support',
      tableName: 'tickets',
      description: 'Tickets table',
      columns: ['id', 'subject'],
      columnTypes: {
        id: 'integer',
        subject: 'text',
      },
    },
  ];

  it('uses configured summaries and deterministic fallback summaries', () => {
    const summaries = buildSchemaSummaries(tables, {
      sales: 'Sales orders and customer records.',
    });

    expect(summaries).toEqual([
      {
        schemaName: 'sales',
        summary: 'Sales orders and customer records.',
      },
      {
        schemaName: 'support',
        summary: 'Schema support contains domain data across 1 tables.',
      },
    ]);
  });

  it('updates metadata hashes when schema summaries change', () => {
    const withConfiguredSummary = buildSchemaDescriptors(tables, {
      sales: 'Sales orders and customer records.',
    });
    const withDifferentSummary = buildSchemaDescriptors(tables, {
      sales: 'Support-oriented sales summary.',
    });

    expect(withConfiguredSummary[0]?.schemaName).toBe('sales');
    expect(withDifferentSummary[0]?.schemaName).toBe('sales');
    expect(withConfiguredSummary[0]?.metadataHash).not.toBe(
      withDifferentSummary[0]?.metadataHash,
    );
  });

  it('includes column names and datatypes in the embedding description text', () => {
    const descriptors = buildSchemaDescriptors(tables, {
      sales: 'Sales orders and customer records.',
    });

    expect(descriptors[0]?.description).toContain(
      'customers(id:integer, name:text); orders(id:integer, customer_id:integer, total:numeric)',
    );
  });

  it('updates metadata hashes when only a column datatype changes', () => {
    const withOriginalTypes = buildSchemaDescriptors(tables, {
      sales: 'Sales orders and customer records.',
    });
    const withChangedTypes = buildSchemaDescriptors(
      tables.map((table) =>
        table.tableFqn === 'sales.orders'
          ? {
              ...table,
              columnTypes: {
                ...table.columnTypes,
                total: 'double precision',
              },
            }
          : table,
      ),
      {
        sales: 'Sales orders and customer records.',
      },
    );

    expect(withOriginalTypes[0]?.schemaName).toBe('sales');
    expect(withChangedTypes[0]?.schemaName).toBe('sales');
    expect(withOriginalTypes[0]?.metadataHash).not.toBe(
      withChangedTypes[0]?.metadataHash,
    );
    expect(withChangedTypes[0]?.description).toContain('total:double precision');
  });

  it('falls back to unknown when a column type is missing', () => {
    const descriptors = buildSchemaDescriptors(
      tables.map((table) =>
        table.tableFqn === 'support.tickets'
          ? {
              ...table,
              columnTypes: {
                id: 'integer',
              },
            }
          : table,
      ),
      {},
    );

    expect(descriptors[1]?.schemaName).toBe('support');
    expect(descriptors[1]?.description).toContain('tickets(id:integer, subject:unknown)');
  });

  it('includes categorical value hints in the embedding description text', () => {
    const descriptors = buildSchemaDescriptors(
      tables.map((table) =>
        table.tableFqn === 'sales.orders'
          ? {
              ...table,
              categoricalValueHints: {
                status: ['PRESENTATION_PENDING', 'COLLECTION_FAILED'],
              },
            }
          : table,
      ),
      {
        sales: 'Sales orders and customer records.',
      },
    );

    expect(descriptors[0]?.description).toContain(
      'orders(id:integer, customer_id:integer, total:numeric; categorical=status:[PRESENTATION_PENDING|COLLECTION_FAILED])',
    );
  });

  it('updates metadata hashes when categorical value hints change', () => {
    const withOriginalHints = buildSchemaDescriptors(
      tables.map((table) =>
        table.tableFqn === 'sales.orders'
          ? {
              ...table,
              categoricalValueHints: {
                status: ['PRESENTATION_PENDING'],
              },
            }
          : table,
      ),
      {
        sales: 'Sales orders and customer records.',
      },
    );
    const withUpdatedHints = buildSchemaDescriptors(
      tables.map((table) =>
        table.tableFqn === 'sales.orders'
          ? {
              ...table,
              categoricalValueHints: {
                status: ['COLLECTION_FAILED'],
              },
            }
          : table,
      ),
      {
        sales: 'Sales orders and customer records.',
      },
    );

    expect(withOriginalHints[0]?.metadataHash).not.toBe(withUpdatedHints[0]?.metadataHash);
  });

  it('returns sorted unique schema names from tables', () => {
    expect(getSchemaNamesFromTables(tables)).toEqual(['sales', 'support']);
  });
});
