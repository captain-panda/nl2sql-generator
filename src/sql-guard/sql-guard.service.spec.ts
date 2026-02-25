import { SqlGuardService } from './sql-guard.service';

describe('SqlGuardService', () => {
  const service = new SqlGuardService({
    config: { MAX_SQL_LIMIT: 1000 },
  } as never);

  it('accepts a select query for allowlisted views', () => {
    const sql = service.validateAndNormalize(
      'SELECT id, total FROM report_sales LIMIT 20;',
      ['report_sales'],
    );

    expect(sql).toContain('SELECT id, total FROM report_sales LIMIT 20');
  });

  it('enforces max limit when SQL asks for higher rows', () => {
    const sql = service.validateAndNormalize(
      'SELECT * FROM report_sales LIMIT 5000',
      ['report_sales'],
    );

    expect(sql).toContain('LIMIT 1000');
  });

  it('rejects disallowed SQL keywords', () => {
    expect(() =>
      service.validateAndNormalize('DELETE FROM report_sales', ['report_sales']),
    ).toThrow('SQL_DISALLOWED_KEYWORDS');
  });

  it('rejects non-allowlisted relations', () => {
    expect(() =>
      service.validateAndNormalize('SELECT * FROM customer_private', ['report_sales']),
    ).toThrow('SQL_DISALLOWED_VIEW');
  });

  it('rejects multi statements', () => {
    expect(() =>
      service.validateAndNormalize(
        'SELECT * FROM report_sales; SELECT * FROM report_customers;',
        ['report_sales', 'report_customers'],
      ),
    ).toThrow('SQL_MULTI_STATEMENT');
  });
});
