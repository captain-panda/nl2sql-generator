const mockSpanSetAttributes = jest.fn();
const mockSpanSetStatus = jest.fn();
const mockSpanEnd = jest.fn();
const mockStartActiveSpan = jest.fn(async (_name: string, callback: (span: unknown) => unknown) =>
  callback({
    setAttributes: mockSpanSetAttributes,
    setStatus: mockSpanSetStatus,
    end: mockSpanEnd,
  }),
);

jest.mock('@arizeai/phoenix-otel', () => ({
  SpanStatusCode: {
    OK: 'OK',
    ERROR: 'ERROR',
  },
  trace: {
    getTracer: jest.fn(() => ({
      startActiveSpan: mockStartActiveSpan,
    })),
  },
}));

import { BadRequestException, InternalServerErrorException } from '@nestjs/common';

import { ERROR_CODES } from '@common/constants';
import { PHOENIX_EVAL_ATTRIBUTE_KEYS, PHOENIX_EVAL_SPAN_NAME } from '@common/evals/phoenix-eval';

import { ReportingService } from './reporting.service';

describe('ReportingService', () => {
  const prompt = 'Top Spider DBs by total query count';
  const baseSchemaContext = {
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
  };

  beforeEach(() => {
    mockSpanSetAttributes.mockClear();
    mockSpanSetStatus.mockClear();
    mockSpanEnd.mockClear();
    mockStartActiveSpan.mockClear();
  });

  function createService(overrides?: {
    schemaContext?: Record<string, unknown>;
    selectedSchemas?: string[];
    agentOutput?: { sql: string; summary?: string };
    agentError?: Error;
    repairOutput?: { sql: string; summary?: string };
    repairError?: Error;
    normalizedSql?: string;
    sqlGuardError?: Error;
    queryResult?: { rowCount: number; rows: Array<Record<string, unknown>> };
    queryError?: Error;
    generateSqlMock?: jest.Mock;
    repairSqlMock?: jest.Mock;
    validateAndNormalizeMock?: jest.Mock;
    executeReportQueryMock?: jest.Mock;
  }) {
    const envService = {
      shouldLogPromptText: false,
      shouldLogResultRows: false,
      config: {
        OPENAI_PROMPT_VERSION: 'agent_sql_v1',
        OPENAI_MODEL: 'gpt-4.1-mini',
      },
    };

    const schemaContextService = {
      getContextForPrompt: jest
        .fn()
        .mockResolvedValue(overrides?.schemaContext ?? baseSchemaContext),
      getSchemaNamesFromTables: jest
        .fn()
        .mockReturnValue(overrides?.selectedSchemas ?? ['spider_meta']),
    };

    const agentService = {
      generateSql:
        overrides?.generateSqlMock ??
        (overrides?.agentError
          ? jest.fn().mockRejectedValue(overrides.agentError)
          : jest.fn().mockResolvedValue(
              overrides?.agentOutput ?? {
                sql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
                summary: 'Top databases by query count.',
              },
            )),
      repairSql:
        overrides?.repairSqlMock ??
        (overrides?.repairError
          ? jest.fn().mockRejectedValue(overrides.repairError)
          : jest.fn().mockResolvedValue(
              overrides?.repairOutput ?? {
                sql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
                summary: 'Top databases by query count.',
              },
            )),
    };

    const sqlGuardService = {
      validateAndNormalize:
        overrides?.validateAndNormalizeMock ??
        (overrides?.sqlGuardError
          ? jest.fn().mockImplementation(() => {
              throw overrides.sqlGuardError;
            })
          : jest
              .fn()
              .mockReturnValue(
                overrides?.normalizedSql ??
                  'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
              )),
    };

    const postgresService = {
      executeReportQuery:
        overrides?.executeReportQueryMock ??
        (overrides?.queryError
          ? jest.fn().mockRejectedValue(overrides.queryError)
          : jest.fn().mockResolvedValue(
              overrides?.queryResult ?? {
                rowCount: 2,
                rows: [
                  { db_id: 'scholar', total_query_count: 569 },
                  { db_id: 'geo', total_query_count: 564 },
                ],
              },
            )),
    };

    const service = new ReportingService(
      envService as never,
      schemaContextService as never,
      agentService as never,
      sqlGuardService as never,
      postgresService as never,
    );

    return {
      service,
      agentService,
      envService,
      postgresService,
      schemaContextService,
      sqlGuardService,
    };
  }

  it('executes the pipeline and traces prompt, raw sql, and normalized sql', async () => {
    const { service, agentService, sqlGuardService } = createService({
      normalizedSql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
    });

    const response = await service.execute(prompt, 'Spider KPI report');

    expect(response.status).toBe('COMPLETED');
    expect(response.result).toEqual({
      summary: 'Top databases by query count.',
      sql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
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
      availableTables: baseSchemaContext.tables,
      primaryKeys: baseSchemaContext.primaryKeys,
      foreignKeys: baseSchemaContext.foreignKeys,
      uniqueKeys: baseSchemaContext.uniqueKeys,
      checkConstraints: baseSchemaContext.checkConstraints,
      exclusionConstraints: baseSchemaContext.exclusionConstraints,
      columnRules: baseSchemaContext.columnRules,
      schemaSummaries: baseSchemaContext.schemaSummaries,
    });
    expect(sqlGuardService.validateAndNormalize).toHaveBeenCalledWith(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
      baseSchemaContext.tables,
    );

    expect(mockStartActiveSpan).toHaveBeenCalledWith(
      PHOENIX_EVAL_SPAN_NAME,
      expect.any(Function),
    );
    expect(mockSpanSetAttributes).toHaveBeenCalledTimes(3);

    const initialAttributes = mockSpanSetAttributes.mock.calls[0][0];
    expect(initialAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.requestText]).toBe(prompt);
    expect(initialAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.reportTitle]).toBe('Spider KPI report');
    expect(initialAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.selectedSchemas]).toBe('spider_meta');
    expect(initialAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.selectedTableCount]).toBe(1);
    expect(initialAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.schemaContextText]).toContain(
      'Selected schema summaries:',
    );
    expect(initialAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.schemaContextText]).toContain(
      '- spider_meta: Spider benchmark metadata and split-specific NL↔SQL examples.',
    );

    const generatedAttributes = mockSpanSetAttributes.mock.calls[1][0];
    expect(generatedAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]).toBe(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
    );
    expect(generatedAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.summary]).toBe(
      'Top databases by query count.',
    );
    expect(generatedAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql]).toBeUndefined();

    const finalAttributes = mockSpanSetAttributes.mock.calls[2][0];
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]).toBe(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
    );
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql]).toBe(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
    );
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.success]).toBe(true);

    expect(mockSpanSetStatus).toHaveBeenCalledWith({ code: 'OK' });
    expect(mockSpanEnd).toHaveBeenCalledTimes(1);
  });

  it('retries once after a SQL validation failure and returns the repaired SQL', async () => {
    const validateAndNormalizeMock = jest
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('SQL_DISALLOWED_TABLE:spider_meta.private_table');
      })
      .mockReturnValueOnce(
        'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
      );
    const { service, agentService, postgresService, sqlGuardService } = createService({
      agentOutput: {
        sql: 'SELECT * FROM private_table',
        summary: 'Broken SQL.',
      },
      repairOutput: {
        sql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
        summary: 'Repaired SQL.',
      },
      validateAndNormalizeMock,
    });

    const response = await service.execute(prompt);

    expect(response.status).toBe('COMPLETED');
    expect(response.result.summary).toBe('Repaired SQL.');
    expect(response.result.sql).toBe(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
    );
    expect(agentService.generateSql).toHaveBeenCalledTimes(1);
    expect(agentService.repairSql).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt,
        failedSql: 'SELECT * FROM private_table',
        failureStage: 'sql_validation',
        failureMessage: 'SQL_DISALLOWED_TABLE:spider_meta.private_table',
      }),
    );
    expect(sqlGuardService.validateAndNormalize).toHaveBeenCalledTimes(2);
    expect(postgresService.executeReportQuery).toHaveBeenCalledTimes(1);

    const finalAttributes =
      mockSpanSetAttributes.mock.calls[mockSpanSetAttributes.mock.calls.length - 1][0];
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]).toBe(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
    );
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql]).toBe(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
    );
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.success]).toBe(true);
    expect(mockSpanSetStatus).toHaveBeenCalledWith({ code: 'OK' });
    expect(mockSpanEnd).toHaveBeenCalledTimes(1);
  });

  it('returns bad request for retry-exhausted unknown-column SQL guard errors', async () => {
    const validateAndNormalizeMock = jest
      .fn()
      .mockImplementation(() => {
        throw new Error('SQL_UNKNOWN_COLUMN:public.customer.partnerid');
      });
    const { service, agentService } = createService({
      schemaContext: {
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
      },
      selectedSchemas: ['public'],
      agentOutput: {
        sql: 'SELECT c.partnerid FROM public.customer c',
      },
      repairOutput: {
        sql: 'SELECT c.partnerid FROM public.customer c',
      },
      validateAndNormalizeMock,
    });

    await expect(service.execute('How many customers belong to each partner?')).rejects.toMatchObject({
      response: expect.objectContaining({
        errorCode: ERROR_CODES.SQL_UNKNOWN_COLUMN,
      }),
    });

    expect(agentService.generateSql).toHaveBeenCalledTimes(1);
    expect(agentService.repairSql).toHaveBeenCalledTimes(1);
  });

  it('returns bad request for SQL constraint violations raised during generation', async () => {
    const { service, agentService } = createService({
      schemaContext: {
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
      },
      selectedSchemas: ['public'],
      agentError: new Error(
        `${ERROR_CODES.SQL_CONSTRAINT_VIOLATION}:[{"code":"JOIN_TYPE_MISMATCH","message":"type mismatch"}]`,
      ),
    });

    await expect(service.execute('pending repayments by partner')).rejects.toMatchObject({
      response: expect.objectContaining({
        errorCode: ERROR_CODES.SQL_CONSTRAINT_VIOLATION,
      }),
    });

    const finalAttributes =
      mockSpanSetAttributes.mock.calls[mockSpanSetAttributes.mock.calls.length - 1][0];
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.success]).toBe(false);
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.errorMessage]).toContain(
      ERROR_CODES.SQL_CONSTRAINT_VIOLATION,
    );
    expect(mockSpanSetStatus).toHaveBeenCalledWith({
      code: 'ERROR',
      message: expect.stringContaining(ERROR_CODES.SQL_CONSTRAINT_VIOLATION),
    });
    expect(agentService.repairSql).not.toHaveBeenCalled();
  });

  it('retries once after a retryable query execution failure and returns the repaired SQL', async () => {
    const retryableQueryError = Object.assign(
      new Error('column "bad_column" does not exist'),
      { code: '42703' },
    );
    const validateAndNormalizeMock = jest
      .fn()
      .mockReturnValueOnce('SELECT bad_column FROM spider_meta.train_gold_pairs LIMIT 10;')
      .mockReturnValueOnce(
        'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
      );
    const executeReportQueryMock = jest
      .fn()
      .mockRejectedValueOnce(retryableQueryError)
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ db_id: 'scholar', sql_query: 'SELECT 1' }],
      });
    const { service, agentService, postgresService, sqlGuardService } = createService({
      agentOutput: {
        sql: 'SELECT bad_column FROM spider_meta.train_gold_pairs LIMIT 10',
        summary: 'Broken execution SQL.',
      },
      repairOutput: {
        sql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
        summary: 'Execution repair.',
      },
      validateAndNormalizeMock,
      executeReportQueryMock,
    });

    const response = await service.execute(prompt);

    expect(response.status).toBe('COMPLETED');
    expect(response.result.summary).toBe('Execution repair.');
    expect(agentService.repairSql).toHaveBeenCalledWith(
      expect.objectContaining({
        failureStage: 'query_execution',
        failureMessage: 'column "bad_column" does not exist',
        failedSql: 'SELECT bad_column FROM spider_meta.train_gold_pairs LIMIT 10',
        normalizedSql: 'SELECT bad_column FROM spider_meta.train_gold_pairs LIMIT 10;',
      }),
    );
    expect(sqlGuardService.validateAndNormalize).toHaveBeenCalledTimes(2);
    expect(postgresService.executeReportQuery).toHaveBeenCalledTimes(2);

    const finalAttributes =
      mockSpanSetAttributes.mock.calls[mockSpanSetAttributes.mock.calls.length - 1][0];
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]).toBe(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
    );
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql]).toBe(
      'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
    );
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.success]).toBe(true);
  });

  it('returns internal server error for non-retryable execution failures and traces the normalized sql', async () => {
    const { service, agentService } = createService({
      agentOutput: {
        sql: 'SELECT * FROM spider_meta.train_gold_pairs LIMIT 10',
      },
      normalizedSql: 'SELECT * FROM spider_meta.train_gold_pairs LIMIT 10;',
      queryError: new Error('database temporarily unavailable'),
    });

    await expect(service.execute(prompt)).rejects.toBeInstanceOf(InternalServerErrorException);

    const finalAttributes =
      mockSpanSetAttributes.mock.calls[mockSpanSetAttributes.mock.calls.length - 1][0];
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]).toBe(
      'SELECT * FROM spider_meta.train_gold_pairs LIMIT 10',
    );
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql]).toBe(
      'SELECT * FROM spider_meta.train_gold_pairs LIMIT 10;',
    );
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.success]).toBe(false);
    expect(finalAttributes[PHOENIX_EVAL_ATTRIBUTE_KEYS.errorMessage]).toBe(
      'database temporarily unavailable',
    );
    expect(mockSpanSetStatus).toHaveBeenCalledWith({
      code: 'ERROR',
      message: 'database temporarily unavailable',
    });
    expect(mockSpanEnd).toHaveBeenCalledTimes(1);
    expect(agentService.repairSql).not.toHaveBeenCalled();
  });

  it('uses a single outer retry budget across validation and execution failures', async () => {
    const validateAndNormalizeMock = jest
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('SQL_UNKNOWN_COLUMN:spider_meta.train_gold_pairs.bad_col');
      })
      .mockReturnValueOnce(
        'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10;',
      );
    const retryableQueryError = Object.assign(
      new Error('column "bad_column" does not exist'),
      { code: '42703' },
    );
    const executeReportQueryMock = jest
      .fn()
      .mockRejectedValueOnce(retryableQueryError);
    const { service, agentService, postgresService, sqlGuardService } = createService({
      agentOutput: {
        sql: 'SELECT bad_col FROM spider_meta.train_gold_pairs',
        summary: 'Initial SQL.',
      },
      repairOutput: {
        sql: 'SELECT db_id, sql_query FROM spider_meta.train_gold_pairs LIMIT 10',
        summary: 'Validation repair.',
      },
      validateAndNormalizeMock,
      executeReportQueryMock,
    });

    await expect(service.execute(prompt)).rejects.toBeInstanceOf(InternalServerErrorException);

    expect(agentService.repairSql).toHaveBeenCalledTimes(1);
    expect(sqlGuardService.validateAndNormalize).toHaveBeenCalledTimes(2);
    expect(postgresService.executeReportQuery).toHaveBeenCalledTimes(1);
  });
});
