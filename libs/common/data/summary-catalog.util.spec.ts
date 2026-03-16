import { SchemaContextTable } from '@common/types';

import {
  applyTableDescriptionsFromCatalog,
  buildSchemaSummariesFromCatalog,
  getSchemaNamesFromTables,
  parseSummaryCatalog,
  validateSummaryCatalogCoverage,
} from './summary-catalog.util';

describe('summary-catalog.util', () => {
  const tables: SchemaContextTable[] = [
    {
      tableFqn: 'sales.orders',
      schemaName: 'sales',
      tableName: 'orders',
      description: '',
      columns: ['id', 'customer_id'],
      columnTypes: {
        id: 'integer',
        customer_id: 'integer',
      },
    },
    {
      tableFqn: 'support.tickets',
      schemaName: 'support',
      tableName: 'tickets',
      description: '',
      columns: ['id'],
      columnTypes: {
        id: 'integer',
      },
    },
  ];

  it('normalizes summary catalog keys and values', () => {
    const catalog = parseSummaryCatalog(
      JSON.stringify({
        schemas: {
          Sales: ' Sales domain. ',
        },
        tables: {
          'Sales.Orders': ' Order rows. ',
        },
      }),
      'inline',
    );

    expect(catalog).toEqual({
      schemas: {
        sales: 'Sales domain.',
      },
      tables: {
        'sales.orders': 'Order rows.',
      },
    });
  });

  it('fails when coverage does not match the allowed graph exactly', () => {
    const catalog = {
      schemas: {
        sales: 'Sales domain.',
      },
      tables: {
        'sales.orders': 'Order rows.',
        'support.tickets': 'Ticket rows.',
      },
    };

    expect(() => validateSummaryCatalogCoverage(catalog, tables)).toThrow(
      'missing schema summaries: support',
    );
  });

  it('applies curated descriptions and schema summaries from the catalog', () => {
    const catalog = {
      schemas: {
        sales: 'Sales domain.',
        support: 'Support domain.',
      },
      tables: {
        'sales.orders': 'Order rows.',
        'support.tickets': 'Ticket rows.',
      },
    };

    validateSummaryCatalogCoverage(catalog, tables);

    expect(applyTableDescriptionsFromCatalog(tables, catalog)).toEqual([
      {
        ...tables[0],
        description: 'Order rows.',
      },
      {
        ...tables[1],
        description: 'Ticket rows.',
      },
    ]);
    expect(buildSchemaSummariesFromCatalog(tables, catalog)).toEqual([
      {
        schemaName: 'sales',
        summary: 'Sales domain.',
      },
      {
        schemaName: 'support',
        summary: 'Support domain.',
      },
    ]);
  });

  it('returns sorted schema names from tables', () => {
    expect(getSchemaNamesFromTables(tables)).toEqual(['sales', 'support']);
  });
});
