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

  it('returns sorted unique schema names from tables', () => {
    expect(getSchemaNamesFromTables(tables)).toEqual(['sales', 'support']);
  });
});
