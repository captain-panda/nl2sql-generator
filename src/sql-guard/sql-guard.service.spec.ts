import { SqlGuardService } from './sql-guard.service';

describe('SqlGuardService', () => {
  const service = new SqlGuardService({
    config: { MAX_SQL_LIMIT: 1000 },
  } as never);

  it('accepts schema-qualified select query for allowlisted tables', () => {
    const sql = service.validateAndNormalize(
      'SELECT id, db_id FROM spider_meta.train_gold_pairs LIMIT 20;',
      ['spider_meta.train_gold_pairs'],
    );

    expect(sql).toContain(
      'SELECT id, db_id FROM spider_meta.train_gold_pairs LIMIT 20',
    );
  });

  it('enforces max limit when SQL asks for higher rows', () => {
    const sql = service.validateAndNormalize(
      'SELECT * FROM spider_meta.train_gold_pairs LIMIT 5000',
      ['spider_meta.train_gold_pairs'],
    );

    expect(sql).toContain('LIMIT 1000');
  });

  it('rejects disallowed SQL keywords', () => {
    expect(() =>
      service.validateAndNormalize('DELETE FROM spider_meta.train_gold_pairs', [
        'spider_meta.train_gold_pairs',
      ]),
    ).toThrow('SQL_DISALLOWED_KEYWORDS');
  });

  it('rejects unqualified table names', () => {
    expect(() =>
      service.validateAndNormalize('SELECT * FROM train_gold_pairs LIMIT 10', [
        'spider_meta.train_gold_pairs',
      ]),
    ).toThrow('SQL_TABLE_SCHEMA_REQUIRED');
  });

  it('rejects non-allowlisted tables', () => {
    expect(() =>
      service.validateAndNormalize('SELECT * FROM spider_meta.private_table', [
        'spider_meta.train_gold_pairs',
      ]),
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
      ['spider_meta.train_gold_pairs'],
    );

    expect(sql).toContain('LIMIT 50');
  });

  it('rejects multi statements', () => {
    expect(() =>
      service.validateAndNormalize(
        'SELECT * FROM spider_meta.train_gold_pairs; SELECT * FROM spider_meta.dev_gold_pairs;',
        ['spider_meta.train_gold_pairs', 'spider_meta.dev_gold_pairs'],
      ),
    ).toThrow('SQL_MULTI_STATEMENT');
  });
});
