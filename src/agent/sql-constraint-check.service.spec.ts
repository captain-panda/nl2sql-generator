import { SchemaContextTable } from '@common/types';

import { SqlConstraintCheckService } from './sql-constraint-check.service';

describe('SqlConstraintCheckService', () => {
  const service = new SqlConstraintCheckService();

  const availableTables: SchemaContextTable[] = [
    {
      tableFqn: 'spider_meta.child',
      schemaName: 'spider_meta',
      tableName: 'child',
      description: 'Child table',
      columns: ['parent_id', 'parent_seq'],
      columnTypes: { parent_id: 'integer', parent_seq: 'integer' },
    },
    {
      tableFqn: 'spider_meta.parent',
      schemaName: 'spider_meta',
      tableName: 'parent',
      description: 'Parent table',
      columns: ['id', 'seq'],
      columnTypes: { id: 'integer', seq: 'integer' },
    },
    {
      tableFqn: 'public.loan_application_mandate',
      schemaName: 'public',
      tableName: 'loan_application_mandate',
      description: 'Loan application mandate table',
      columns: ['loanApplicationId'],
      columnTypes: { loanApplicationId: 'integer' },
    },
    {
      tableFqn: 'public.loan_application',
      schemaName: 'public',
      tableName: 'loan_application',
      description: 'Loan application table',
      columns: ['id', 'loanApplicationId'],
      columnTypes: { id: 'uuid', loanApplicationId: 'text' },
    },
  ];

  const foreignKeys = [
    {
      constraintName: 'child_parent_fk',
      fromTableFqn: 'spider_meta.child',
      fromColumns: ['parent_id', 'parent_seq'],
      toTableFqn: 'spider_meta.parent',
      toColumns: ['id', 'seq'],
    },
  ];

  it('flags partial composite foreign-key joins', () => {
    const sql =
      'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id';

    const violations = service.checkSql(sql, foreignKeys, availableTables);

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'FK_COMPOSITE_PARTIAL_JOIN' }),
      ]),
    );
  });

  it('does not flag complete composite foreign-key joins', () => {
    const sql =
      'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id AND c.parent_seq = p.seq';

    const violations = service.checkSql(sql, foreignKeys, availableTables);

    expect(violations).toEqual([]);
  });

  it('flags invalid null comparisons using equals operators', () => {
    const sql = 'SELECT * FROM spider_meta.child c WHERE c.parent_id = NULL';

    const violations = service.checkSql(sql, foreignKeys, availableTables);

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_NULL_COMPARISON' }),
      ]),
    );
  });

  it('returns no violations for non-join valid SQL', () => {
    const sql = 'SELECT parent_id FROM spider_meta.child LIMIT 10';

    const violations = service.checkSql(sql, foreignKeys, availableTables);

    expect(violations).toEqual([]);
  });

  it('flags join type mismatches for incompatible id comparisons', () => {
    const sql = `
      SELECT *
      FROM public.loan_application_mandate lam
      JOIN public.loan_application la
        ON lam."loanApplicationId" = la.id
    `;

    const violations = service.checkSql(sql, foreignKeys, availableTables);

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'JOIN_TYPE_MISMATCH' }),
      ]),
    );
    expect(violations.find((violation) => violation.code === 'JOIN_TYPE_MISMATCH')?.message).toContain(
      'loanApplicationId',
    );
  });

  it('does not flag join type mismatches when explicit cast aligns types', () => {
    const sql = `
      SELECT *
      FROM public.loan_application_mandate lam
      JOIN public.loan_application la
        ON lam."loanApplicationId"::text = la."loanApplicationId"
    `;

    const violations = service.checkSql(sql, foreignKeys, availableTables);

    expect(violations).toEqual([]);
  });
});
