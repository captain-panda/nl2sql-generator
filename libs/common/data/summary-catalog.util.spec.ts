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

    const validatedCatalog = validateSummaryCatalogCoverage(catalog, tables);

    expect(applyTableDescriptionsFromCatalog(tables, validatedCatalog)).toEqual([
      {
        ...tables[0],
        description: 'Order rows.',
      },
      {
        ...tables[1],
        description: 'Ticket rows.',
      },
    ]);
    expect(buildSchemaSummariesFromCatalog(tables, validatedCatalog)).toEqual([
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

  it('normalizes and validates curated business-key joins against metadata', () => {
    const validatedCatalog = validateSummaryCatalogCoverage(
      parseSummaryCatalog(
        JSON.stringify({
          schemas: {
            sales: 'Sales domain.',
            support: 'Support domain.',
          },
          tables: {
            'sales.orders': 'Order rows.',
            'support.tickets': 'Ticket rows.',
          },
          businessKeyJoins: [
            {
              fromTableFqn: 'Sales.Orders',
              fromColumns: ['Customer_ID'],
              toTableFqn: 'support.tickets',
              toColumns: ['ID'],
              description: 'Cross-domain business join.',
            },
          ],
        }),
        'inline',
      ),
      tables,
    );

    expect(validatedCatalog.businessKeyJoins).toEqual([
      {
        fromTableFqn: 'sales.orders',
        fromColumns: ['customer_id'],
        toTableFqn: 'support.tickets',
        toColumns: ['id'],
        description: 'Cross-domain business join.',
      },
    ]);
  });

  it('fails when curated business-key joins reference an unknown table or column', () => {
    const catalog = parseSummaryCatalog(
      JSON.stringify({
        schemas: {
          sales: 'Sales domain.',
          support: 'Support domain.',
        },
        tables: {
          'sales.orders': 'Order rows.',
          'support.tickets': 'Ticket rows.',
        },
        businessKeyJoins: [
          {
            fromTableFqn: 'sales.orders',
            fromColumns: ['missing_column'],
            toTableFqn: 'support.unknown',
            toColumns: ['id'],
          },
        ],
      }),
      'inline',
    );

    expect(() => validateSummaryCatalogCoverage(catalog, tables)).toThrow(
      'references unknown table "support.unknown"',
    );
  });

  it('fails when curated business-key joins have mismatched column counts', () => {
    const catalog = parseSummaryCatalog(
      JSON.stringify({
        schemas: {
          sales: 'Sales domain.',
          support: 'Support domain.',
        },
        tables: {
          'sales.orders': 'Order rows.',
          'support.tickets': 'Ticket rows.',
        },
        businessKeyJoins: [
          {
            fromTableFqn: 'sales.orders',
            fromColumns: ['customer_id', 'id'],
            toTableFqn: 'support.tickets',
            toColumns: ['id'],
          },
        ],
      }),
      'inline',
    );

    expect(() => validateSummaryCatalogCoverage(catalog, tables)).toThrow(
      'same number of fromColumns and toColumns',
    );
  });
});
