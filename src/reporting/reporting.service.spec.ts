import { BadRequestException, InternalServerErrorException } from '@nestjs/common';

import { ERROR_CODES } from '@common/constants';

import { ReportingService } from './reporting.service';

describe('ReportingService', () => {
  const prompt = 'Top Spider DBs by total query count';

  it('executes pipeline and returns completed response with rows as objects', async () => {
    const envService = {
      shouldLogPromptText: false,
      shouldLogResultRows: false,
    };

    const schemaContextService = {
      getContextForPrompt: jest.fn().mockResolvedValue({
        tables: [
          {
            tableFqn: 'spider_meta.train_gold_pairs',
            schemaName: 'spider_meta',
            tableName: 'train_gold_pairs',
            description: 'Spider train gold SQL pairs.',
            columns: ['id', 'db_id', 'sql_query'],
            columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
          },
        ],
        primaryKeys: [
          {
            tableFqn: 'spider_meta.train_gold_pairs',
            constraintName: 'train_gold_pairs_pkey',
            columns: ['id'],
          },
        ],
        foreignKeys: [],
        uniqueKeys: [],
        checkConstraints: [],
        exclusionConstraints: [],
        columnRules: [
          {
            tableFqn: 'spider_meta.train_gold_pairs',
            columnName: 'id',
            ruleType: 'NOT_NULL',
          },
        ],
        schemaSummaries: [
          {
            schemaName: 'spider_meta',
            summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
          },
        ],
      }),
      getSchemaNamesFromTables: jest.fn().mockReturnValue(['spider_meta']),
    };

    const agentService = {
      generateSql: jest.fn().mockResolvedValue({
        sql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
        summary: 'Top databases by query count.',
      }),
    };

    const sqlGuardService = {
      validateAndNormalize: jest
        .fn()
        .mockReturnValue('SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10'),
    };

    const postgresService = {
      executeReportQuery: jest.fn().mockResolvedValue({
        rowCount: 2,
        rows: [
          { db_id: 'scholar', total_query_count: 569 },
          { db_id: 'geo', total_query_count: 564 },
        ],
      }),
    };

    const service = new ReportingService(
      envService as never,
      schemaContextService as never,
      agentService as never,
      sqlGuardService as never,
      postgresService as never,
    );

    const response = await service.execute(prompt, 'Spider KPI report');

    expect(response.status).toBe('COMPLETED');
    expect(response.result).toEqual({
      summary: 'Top databases by query count.',
      sql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
      rowCount: 2,
      rows: [
        { db_id: 'scholar', total_query_count: 569 },
        { db_id: 'geo', total_query_count: 564 },
      ],
    });
    expect(Array.isArray(response.result.rows)).toBe(true);
    expect(response.result.rows[0]).toEqual(
      expect.objectContaining({ db_id: 'scholar' }),
    );
    expect(agentService.generateSql).toHaveBeenCalledWith({
      prompt,
      title: 'Spider KPI report',
      availableTables: [
        {
          tableFqn: 'spider_meta.train_gold_pairs',
          schemaName: 'spider_meta',
          tableName: 'train_gold_pairs',
          description: 'Spider train gold SQL pairs.',
          columns: ['id', 'db_id', 'sql_query'],
          columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
        },
      ],
      primaryKeys: [
        {
          tableFqn: 'spider_meta.train_gold_pairs',
          constraintName: 'train_gold_pairs_pkey',
          columns: ['id'],
        },
      ],
      foreignKeys: [],
      uniqueKeys: [],
      checkConstraints: [],
      exclusionConstraints: [],
      columnRules: [
        {
          tableFqn: 'spider_meta.train_gold_pairs',
          columnName: 'id',
          ruleType: 'NOT_NULL',
        },
      ],
      schemaSummaries: [
        {
          schemaName: 'spider_meta',
          summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
        },
      ],
    });
    expect(sqlGuardService.validateAndNormalize).toHaveBeenCalledWith(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
      [
        {
          tableFqn: 'spider_meta.train_gold_pairs',
          schemaName: 'spider_meta',
          tableName: 'train_gold_pairs',
          description: 'Spider train gold SQL pairs.',
          columns: ['id', 'db_id', 'sql_query'],
          columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
        },
      ],
    );
  });

  it('returns bad request for SQL guard errors', async () => {
    const envService = {
      shouldLogPromptText: false,
      shouldLogResultRows: false,
    };

    const schemaContextService = {
      getContextForPrompt: jest.fn().mockResolvedValue({
        tables: [
          {
            tableFqn: 'spider_meta.train_gold_pairs',
            schemaName: 'spider_meta',
            tableName: 'train_gold_pairs',
            description: 'Spider train gold SQL pairs.',
            columns: ['id', 'db_id', 'sql_query'],
            columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
          },
        ],
        primaryKeys: [],
        foreignKeys: [],
        uniqueKeys: [],
        checkConstraints: [],
        exclusionConstraints: [],
        columnRules: [],
        schemaSummaries: [
          {
            schemaName: 'spider_meta',
            summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
          },
        ],
      }),
      getSchemaNamesFromTables: jest.fn().mockReturnValue(['spider_meta']),
    };

    const agentService = {
      generateSql: jest.fn().mockResolvedValue({
        sql: 'SELECT * FROM private_table',
      }),
    };

    const sqlGuardService = {
      validateAndNormalize: jest
        .fn()
        .mockImplementation(() => {
          throw new Error('SQL_DISALLOWED_TABLE:spider_meta.private_table');
        }),
    };

    const postgresService = {
      executeReportQuery: jest.fn(),
    };

    const service = new ReportingService(
      envService as never,
      schemaContextService as never,
      agentService as never,
      sqlGuardService as never,
      postgresService as never,
    );

    try {
      await service.execute(prompt);
      fail('Expected BadRequestException');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      const exception = error as BadRequestException;
      expect(exception.getStatus()).toBe(400);
      expect(exception.getResponse()).toMatchObject({
        errorCode: ERROR_CODES.SQL_DISALLOWED_TABLE,
      });
    }
  });

  it('returns bad request for unknown-column SQL guard errors', async () => {
    const envService = {
      shouldLogPromptText: false,
      shouldLogResultRows: false,
    };

    const schemaContextService = {
      getContextForPrompt: jest.fn().mockResolvedValue({
        tables: [
          {
            tableFqn: 'public.customer',
            schemaName: 'public',
            tableName: 'customer',
            description: 'Customer table.',
            columns: ['id', 'partnerId'],
            columnTypes: { id: 'integer', partnerId: 'uuid' },
          },
        ],
        primaryKeys: [],
        foreignKeys: [],
        uniqueKeys: [],
        checkConstraints: [],
        exclusionConstraints: [],
        columnRules: [],
        schemaSummaries: [
          {
            schemaName: 'public',
            summary: 'Customer and partner operational data.',
          },
        ],
      }),
      getSchemaNamesFromTables: jest.fn().mockReturnValue(['public']),
    };

    const agentService = {
      generateSql: jest.fn().mockResolvedValue({
        sql: 'SELECT c.partnerid FROM public.customer c',
      }),
    };

    const sqlGuardService = {
      validateAndNormalize: jest.fn().mockImplementation(() => {
        throw new Error('SQL_UNKNOWN_COLUMN:public.customer.partnerid');
      }),
    };

    const postgresService = {
      executeReportQuery: jest.fn(),
    };

    const service = new ReportingService(
      envService as never,
      schemaContextService as never,
      agentService as never,
      sqlGuardService as never,
      postgresService as never,
    );

    await expect(service.execute('How many customers belong to each partner?')).rejects.toMatchObject({
      response: expect.objectContaining({
        errorCode: ERROR_CODES.SQL_UNKNOWN_COLUMN,
      }),
    });
  });

  it('returns bad request for SQL constraint violations raised during generation', async () => {
    const envService = {
      shouldLogPromptText: false,
      shouldLogResultRows: false,
    };

    const schemaContextService = {
      getContextForPrompt: jest.fn().mockResolvedValue({
        tables: [
          {
            tableFqn: 'public.loan_application_mandate',
            schemaName: 'public',
            tableName: 'loan_application_mandate',
            description: 'Loan application mandate table.',
            columns: ['loanApplicationId'],
            columnTypes: { loanApplicationId: 'integer' },
          },
          {
            tableFqn: 'public.loan_application',
            schemaName: 'public',
            tableName: 'loan_application',
            description: 'Loan application table.',
            columns: ['id', 'loanApplicationId'],
            columnTypes: { id: 'uuid', loanApplicationId: 'text' },
          },
        ],
        primaryKeys: [],
        foreignKeys: [],
        uniqueKeys: [],
        checkConstraints: [],
        exclusionConstraints: [],
        columnRules: [],
        schemaSummaries: [
          {
            schemaName: 'public',
            summary: 'Lending schema.',
          },
        ],
      }),
      getSchemaNamesFromTables: jest.fn().mockReturnValue(['public']),
    };

    const agentService = {
      generateSql: jest.fn().mockRejectedValue(
        new Error(
          `${ERROR_CODES.SQL_CONSTRAINT_VIOLATION}:[{"code":"JOIN_TYPE_MISMATCH","message":"type mismatch"}]`,
        ),
      ),
    };

    const sqlGuardService = {
      validateAndNormalize: jest.fn(),
    };

    const postgresService = {
      executeReportQuery: jest.fn(),
    };

    const service = new ReportingService(
      envService as never,
      schemaContextService as never,
      agentService as never,
      sqlGuardService as never,
      postgresService as never,
    );

    await expect(service.execute('pending repayments by partner')).rejects.toMatchObject({
      response: expect.objectContaining({
        errorCode: ERROR_CODES.SQL_CONSTRAINT_VIOLATION,
      }),
    });
  });

  it('returns internal server error for execution failures', async () => {
    const envService = {
      shouldLogPromptText: false,
      shouldLogResultRows: false,
    };

    const schemaContextService = {
      getContextForPrompt: jest.fn().mockResolvedValue({
        tables: [
          {
            tableFqn: 'spider_meta.train_gold_pairs',
            schemaName: 'spider_meta',
            tableName: 'train_gold_pairs',
            description: 'Spider train gold SQL pairs.',
            columns: ['id', 'db_id', 'sql_query'],
            columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
          },
        ],
        primaryKeys: [],
        foreignKeys: [],
        uniqueKeys: [],
        checkConstraints: [],
        exclusionConstraints: [],
        columnRules: [],
        schemaSummaries: [
          {
            schemaName: 'spider_meta',
            summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
          },
        ],
      }),
      getSchemaNamesFromTables: jest.fn().mockReturnValue(['spider_meta']),
    };

    const agentService = {
      generateSql: jest.fn().mockResolvedValue({
        sql: 'SELECT * FROM spider_meta.train_gold_pairs LIMIT 10',
      }),
    };

    const sqlGuardService = {
      validateAndNormalize: jest
        .fn()
        .mockReturnValue('SELECT * FROM spider_meta.train_gold_pairs LIMIT 10'),
    };

    const postgresService = {
      executeReportQuery: jest
        .fn()
        .mockRejectedValue(new Error('database temporarily unavailable')),
    };

    const service = new ReportingService(
      envService as never,
      schemaContextService as never,
      agentService as never,
      sqlGuardService as never,
      postgresService as never,
    );

    try {
      await service.execute(prompt);
      fail('Expected InternalServerErrorException');
    } catch (error) {
      expect(error).toBeInstanceOf(InternalServerErrorException);
      const exception = error as InternalServerErrorException;
      expect(exception.getStatus()).toBe(500);
      expect(exception.getResponse()).toMatchObject({
        errorCode: ERROR_CODES.REPORT_EXECUTION_FAILED,
      });
    }
  });
});
