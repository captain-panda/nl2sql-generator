import { SqlConstraintCheckService } from './sql-constraint-check.service';

describe('SqlConstraintCheckService', () => {
  const service = new SqlConstraintCheckService();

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

    const violations = service.checkSql(sql, foreignKeys);

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'FK_COMPOSITE_PARTIAL_JOIN' }),
      ]),
    );
  });

  it('does not flag complete composite foreign-key joins', () => {
    const sql =
      'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id AND c.parent_seq = p.seq';

    const violations = service.checkSql(sql, foreignKeys);

    expect(violations).toEqual([]);
  });

  it('flags invalid null comparisons using equals operators', () => {
    const sql = 'SELECT * FROM spider_meta.child c WHERE c.parent_id = NULL';

    const violations = service.checkSql(sql, foreignKeys);

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'INVALID_NULL_COMPARISON' }),
      ]),
    );
  });

  it('returns no violations for non-join valid SQL', () => {
    const sql = 'SELECT parent_id FROM spider_meta.child LIMIT 10';

    const violations = service.checkSql(sql, foreignKeys);

    expect(violations).toEqual([]);
  });
});
