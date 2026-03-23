import { SchemaContextTable } from '@common/types';

import { SqlGuardService } from './sql-guard.service';

describe('SqlGuardService', () => {
  const service = new SqlGuardService({
    config: { MAX_SQL_LIMIT: 1000 },
  } as never);
  const spiderTables: SchemaContextTable[] = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'train_gold_pairs',
      description: 'Spider train gold SQL pairs.',
      columns: ['id', 'db_id', 'sql_query'],
      columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
    },
    {
      tableFqn: 'spider_meta.dev_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'dev_gold_pairs',
      description: 'Spider dev gold SQL pairs.',
      columns: ['id', 'db_id', 'sql_query'],
      columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
    },
  ];
  const customerTables: SchemaContextTable[] = [
    {
      tableFqn: 'public.customer',
      schemaName: 'public',
      tableName: 'customer',
      description: 'Customer table.',
      columns: ['id', 'partnerId', 'partnerCustomerId'],
      columnTypes: { id: 'integer', partnerId: 'uuid', partnerCustomerId: 'text' },
    },
    {
      tableFqn: 'public.partner',
      schemaName: 'public',
      tableName: 'partner',
      description: 'Partner table.',
      columns: ['id', 'name'],
      columnTypes: { id: 'uuid', name: 'text' },
    },
  ];
  const mixedCaseTables: SchemaContextTable[] = [
    {
      tableFqn: 'public.mixed_case_example',
      schemaName: 'public',
      tableName: 'mixed_case_example',
      description: 'Mixed-case column example table.',
      columns: [
        'id',
        'customerId',
        'createdAt',
        'loanType',
        'maskedAadhaar',
        'smsType',
        'faaConsentReferenceId',
      ],
      columnTypes: {
        id: 'integer',
        customerId: 'uuid',
        createdAt: 'timestamp with time zone',
        loanType: 'text',
        maskedAadhaar: 'text',
        smsType: 'text',
        faaConsentReferenceId: 'text',
      },
    },
  ];

  it('accepts schema-qualified select query for allowlisted tables', () => {
    const sql = service.validateAndNormalize(
      'SELECT id, db_id FROM spider_meta.train_gold_pairs LIMIT 20;',
      [spiderTables[0]],
    );

    expect(sql).toContain(
      'SELECT "id", "db_id" FROM "spider_meta"."train_gold_pairs" LIMIT 20',
    );
  });

  it('enforces max limit when SQL asks for higher rows', () => {
    const sql = service.validateAndNormalize(
      'SELECT * FROM spider_meta.train_gold_pairs LIMIT 5000',
      [spiderTables[0]],
    );

    expect(sql).toContain('LIMIT 1000');
  });

  it('rejects disallowed SQL keywords', () => {
    expect(() =>
      service.validateAndNormalize('DELETE FROM spider_meta.train_gold_pairs', [spiderTables[0]]),
    ).toThrow('SQL_DISALLOWED_KEYWORDS');
  });

  it('rejects unqualified table names', () => {
    expect(() =>
      service.validateAndNormalize('SELECT * FROM train_gold_pairs LIMIT 10', [spiderTables[0]]),
    ).toThrow('SQL_TABLE_SCHEMA_REQUIRED');
  });

  it('rejects non-allowlisted tables', () => {
    expect(() =>
      service.validateAndNormalize('SELECT * FROM spider_meta.private_table', [spiderTables[0]]),
    ).toThrow('SQL_DISALLOWED_TABLE');
  });

  it('allows cte references with schema-qualified source tables', () => {
    const sql = service.validateAndNormalize(
      `
        WITH pairs AS (
          SELECT * FROM spider_meta.train_gold_pairs
        )
        SELECT * FROM pairs LIMIT 50
      `,
      [spiderTables[0]],
    );

    expect(sql).toContain('LIMIT 50');
  });

  it('rejects multi statements', () => {
    expect(() =>
      service.validateAndNormalize(
        'SELECT * FROM spider_meta.train_gold_pairs; SELECT * FROM spider_meta.dev_gold_pairs;',
        spiderTables,
      ),
    ).toThrow('SQL_MULTI_STATEMENT');
  });

  it('rejects unknown columns before the database sees the query', () => {
    expect(() =>
      service.validateAndNormalize(
        'SELECT c.partnerIdentifier, COUNT(*) FROM public.customer c GROUP BY c.partnerIdentifier',
        customerTables,
      ),
    ).toThrow('SQL_UNKNOWN_COLUMN');
  });

  it('rejects unresolved aliases before the database sees the query', () => {
    expect(() =>
      service.validateAndNormalize(
        'SELECT x.customerId FROM public.mixed_case_example m',
        mixedCaseTables,
      ),
    ).toThrow('SQL_UNKNOWN_COLUMN:x.customerId');
  });

  it('rejects ambiguous unqualified columns before the database sees the query', () => {
    expect(() =>
      service.validateAndNormalize(
        'SELECT id FROM public.customer c JOIN public.partner p ON c.id = p.id',
        customerTables,
      ),
    ).toThrow('SQL_UNKNOWN_COLUMN:ambiguous unqualified column reference "id"');
  });

  it('normalizes case-mismatched column identifiers to quoted PostgreSQL-safe SQL', () => {
    const sql = service.validateAndNormalize(
      'SELECT c.partnerid, COUNT(*) AS cnt FROM public.customer c GROUP BY c.partnerid ORDER BY cnt DESC',
      customerTables,
    );

    expect(sql).toContain('"c"."partnerId"');
    expect(sql).toContain('FROM "public"."customer" AS "c"');
  });

  it.each([
    ['customerid', 'customerId'],
    ['createdat', 'createdAt'],
    ['loantype', 'loanType'],
    ['maskedaadhaar', 'maskedAadhaar'],
    ['smstype', 'smsType'],
    ['faaconsentreferenceid', 'faaConsentReferenceId'],
  ])(
    'normalizes lowercase %s to exact quoted mixed-case column %s',
    (rawColumnName, expectedColumnName) => {
      const sql = service.validateAndNormalize(
        `SELECT m.${rawColumnName} FROM public.mixed_case_example m`,
        mixedCaseTables,
      );

      expect(sql).toContain(`"m"."${expectedColumnName}"`);
      expect(sql).toContain('FROM "public"."mixed_case_example" AS "m"');
    },
  );

  it('allows valid cte aliases without treating them as unresolved aliases', () => {
    const sql = service.validateAndNormalize(
      `
        WITH customer_cte AS (
          SELECT c."partnerId" AS partner_id FROM public.customer c
        )
        SELECT customer_cte.partner_id FROM customer_cte LIMIT 10
      `,
      customerTables,
    );

    expect(sql).toContain('WITH "customer_cte" AS');
    expect(sql).toContain('SELECT "customer_cte".partner_id FROM "customer_cte" LIMIT 10');
  });

  it('allows valid derived table aliases without treating them as unresolved aliases', () => {
    const sql = service.validateAndNormalize(
      `
        SELECT sq.partner_id
        FROM (
          SELECT c."partnerId" AS partner_id FROM public.customer c
        ) sq
        LIMIT 10
      `,
      customerTables,
    );

    expect(sql).toContain('SELECT "sq".partner_id');
    expect(sql).toContain('FROM (SELECT "c"."partnerId" AS "partner_id" FROM "public"."customer" AS "c") AS "sq" LIMIT 10');
  });
});
