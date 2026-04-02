import { AgentService } from './agent.service';

describe('AgentService', () => {
  const baseInput = {
    prompt: 'Show child rows joined with parent rows',
    title: 'Join report',
    availableTables: [
      {
        tableFqn: 'spider_meta.child',
        schemaName: 'spider_meta',
        tableName: 'child',
        description: 'Child table.',
        columns: ['parent_id', 'parent_seq'],
        columnTypes: {
          parent_id: 'integer',
          parent_seq: 'integer',
        } as Record<string, string>,
      },
      {
        tableFqn: 'spider_meta.parent',
        schemaName: 'spider_meta',
        tableName: 'parent',
        description: 'Parent table.',
        columns: ['id', 'seq'],
        columnTypes: {
          id: 'integer',
          seq: 'integer',
        } as Record<string, string>,
      },
    ],
    primaryKeys: [
      {
        tableFqn: 'spider_meta.parent',
        constraintName: 'parent_pkey',
        columns: ['id', 'seq'],
      },
    ],
    foreignKeys: [
      {
        constraintName: 'child_parent_fk',
        fromTableFqn: 'spider_meta.child',
        fromColumns: ['parent_id', 'parent_seq'],
        toTableFqn: 'spider_meta.parent',
        toColumns: ['id', 'seq'],
      },
    ],
    uniqueKeys: [
      {
        tableFqn: 'spider_meta.child',
        constraintName: 'child_parent_unique',
        columns: ['parent_id', 'parent_seq'],
      },
    ],
    checkConstraints: [
      {
        tableFqn: 'spider_meta.child',
        constraintName: 'child_parent_id_check',
        columns: ['parent_id'],
        expression: 'CHECK (parent_id > 0)',
      },
    ],
    exclusionConstraints: [
      {
        tableFqn: 'spider_meta.child',
        constraintName: 'child_parent_excl',
        columns: ['parent_id'],
        definition: 'EXCLUDE USING gist (parent_id WITH =)',
      },
    ],
    columnRules: [
      {
        tableFqn: 'spider_meta.child',
        columnName: 'parent_id',
        ruleType: 'NOT_NULL' as const,
      },
      {
        tableFqn: 'spider_meta.child',
        columnName: 'parent_id',
        ruleType: 'DEFAULT' as const,
        expression: '0',
      },
    ],
    schemaSummaries: [
      {
        schemaName: 'spider_meta',
        summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
      },
    ],
  };

  function createService(overrides?: {
    responsesParse?: jest.Mock;
    checkSql?: jest.Mock;
    config?: Record<string, unknown>;
  }): {
    service: AgentService;
    responsesParse: jest.Mock;
    checkSql: jest.Mock;
  } {
    const envService = {
      config: {
        OPENAI_API_KEY: 'test-key',
        OPENAI_MODEL: 'gpt-4.1-mini',
        OPENAI_RESPONSES_STORE: false,
        OPENAI_PROMPT_VERSION: 'agent_sql_v2',
        ...overrides?.config,
      },
    };

    const service = new AgentService(envService as never, {
      checkSql: overrides?.checkSql ?? jest.fn().mockReturnValue([]),
    } as never);

    const responsesParse =
      overrides?.responsesParse ??
      jest.fn().mockResolvedValue({
        output_parsed: {
          sql: 'SELECT 1',
          summary: 'Health check query.',
        },
      });

    (service as any).openai = {
      responses: {
        parse: responsesParse,
      },
    };

    return {
      service,
      responsesParse,
      checkSql: (service as any).sqlConstraintCheckService.checkSql,
    };
  }

  it('includes full compact constraint context in the system prompt', async () => {
    const { service, responsesParse, checkSql } = createService();

    const result = await service.generateSql(baseInput);

    expect(result).toEqual({
      sql: 'SELECT 1',
      summary: 'Health check query.',
    });
    expect(responsesParse).toHaveBeenCalledTimes(1);
    expect(checkSql).toHaveBeenCalledWith(
      'SELECT 1',
      baseInput.foreignKeys,
      baseInput.availableTables,
    );

    const payload = responsesParse.mock.calls[0][0];
    const systemPrompt = payload.instructions as string;
    expect(payload.input).toContain('Report title: Join report');
    expect(payload.input).toContain('User question: Show child rows joined with parent rows');
    expect(payload.store).toBe(false);
    expect(payload.metadata).toEqual({
      app: 'nl2sql-report-generator',
      route: 'v1_reports',
      prompt_version: 'agent_sql_v2',
    });
    expect(payload.text.format.name).toBe('agent_sql_output');
    expect(systemPrompt).toContain(
      'The user is a non-technical business user and may describe dates, times, periods, quarters, and reporting cutoffs in plain language.',
    );
    expect(systemPrompt).toContain(
      'Do not expect the user to mention SQL syntax or database type names in the request.',
    );
    expect(systemPrompt).toContain(
      'Never add date, time, or period filters unless the user explicitly requests them.',
    );
    expect(systemPrompt).toContain(
      'When the user specifies a calendar date without a time and the chosen field stores both date and time, treat that request as covering the full business day.',
    );
    expect(systemPrompt).toContain(
      "For full-day filtering on date-and-time fields, prefer half-open boundaries such as ts_col < ('2017-07-09'::date + INTERVAL '1 day') instead of same-day midnight comparisons like ts_col <= '2017-07-09'::timestamp.",
    );
    expect(systemPrompt).toContain(
      'When the user specifies an explicit time, preserve that exact time in the predicate.',
    );
    expect(systemPrompt).toContain(
      'Copy table and column names verbatim from the provided schema context.',
    );
    expect(systemPrompt).toContain(
      'Never invent lowercase, snake_case, de-camelCased, or paraphrased identifier variants.',
    );
    expect(systemPrompt).toContain(
      'Prefer the Exact column map below over prose when selecting identifiers.',
    );
    expect(systemPrompt).toContain('Selected schema summaries:');
    expect(systemPrompt).toContain(
      '- spider_meta: Spider benchmark metadata and split-specific NL↔SQL examples.',
    );
    expect(systemPrompt).toContain('Selected tables:');
    expect(systemPrompt).toContain('- spider_meta.child');
    expect(systemPrompt).toContain('  Description: Child table.');
    expect(systemPrompt).toContain('  Columns: parent_id: integer, parent_seq: integer');
    expect(systemPrompt).toContain('- spider_meta.parent');
    expect(systemPrompt).toContain('  Columns: id: integer, seq: integer');
    expect(systemPrompt).toContain('Date-only fields:');
    expect(systemPrompt).toContain('Date-and-time fields:');
    expect(systemPrompt).toContain('- none');
    expect(systemPrompt).toContain('Constraint context (machine-readable, scoped to selected tables):');
    expect(systemPrompt).toContain('"spider_meta.child"');
    expect(systemPrompt).toContain('"primaryKeys"');
    expect(systemPrompt).toContain('"foreignKeysOutgoing"');
    expect(systemPrompt).toContain('"uniqueKeys"');
    expect(systemPrompt).toContain('"checkConstraints"');
    expect(systemPrompt).toContain('"exclusionConstraints"');
    expect(systemPrompt).toContain('"notNullColumns"');
    expect(systemPrompt).toContain('"defaultExpressions"');
    expect(systemPrompt).toContain('Exact column map (copy identifiers verbatim from here):');
    expect(systemPrompt).toContain('"spider_meta.child": [');
    expect(systemPrompt).toContain('"parent_id"');
    expect(systemPrompt).toContain('"parent_seq"');
    expect(systemPrompt).toContain(
      'When joins are required, use the provided foreign-key mappings and include all key pairs for composite relationships.',
    );
  });

  it('lists date-only and date-and-time fields in the system prompt', async () => {
    const { service, responsesParse, checkSql } = createService();

    await service.generateSql({
      ...baseInput,
      prompt: 'As of 9 July 2017 show child rows',
      availableTables: [
        {
          tableFqn: 'spider_meta.child',
          schemaName: 'spider_meta',
          tableName: 'child',
          description: 'Child table.',
          columns: ['parent_id', 'parent_seq', 'created_at', 'business_date'],
          columnTypes: {
            parent_id: 'integer',
            parent_seq: 'integer',
            created_at: 'timestamp with time zone',
            business_date: 'date',
          } as Record<string, string>,
        },
        baseInput.availableTables[1],
      ],
    });

    const systemPrompt = responsesParse.mock.calls[0][0].instructions as string;
    expect(systemPrompt).toContain('Date-only fields:');
    expect(systemPrompt).toContain('- spider_meta.child.business_date');
    expect(systemPrompt).toContain('Date-and-time fields:');
    expect(systemPrompt).toContain('- spider_meta.child.created_at');
    expect(checkSql).toHaveBeenCalledWith(
      'SELECT 1',
      baseInput.foreignKeys,
      expect.any(Array),
    );
  });

  it('forwards env-controlled response storage metadata including git sha', async () => {
    const originalGitSha = process.env.GIT_SHA;
    process.env.GIT_SHA = 'abc123';

    try {
      const { service, responsesParse } = createService({
        config: {
          OPENAI_RESPONSES_STORE: true,
          OPENAI_PROMPT_VERSION: 'agent_sql_v2',
        },
      });

      await service.generateSql(baseInput);

      expect(responsesParse.mock.calls[0][0]).toMatchObject({
        store: true,
        metadata: {
          app: 'nl2sql-report-generator',
          route: 'v1_reports',
          prompt_version: 'agent_sql_v2',
          git_sha: 'abc123',
        },
      });
    } finally {
      if (originalGitSha === undefined) {
        delete process.env.GIT_SHA;
      } else {
        process.env.GIT_SHA = originalGitSha;
      }
    }
  });

  it('quotes mixed-case identifiers in the system prompt context', async () => {
    const { service, responsesParse } = createService();

    await service.generateSql({
      ...baseInput,
      availableTables: [
        {
          tableFqn: 'public.customer',
          schemaName: 'public',
          tableName: 'customer',
          description: 'Customer table with columns: id:integer, "partnerId":uuid.',
          columns: ['id', 'partnerId'],
          columnTypes: {
            id: 'integer',
            partnerId: 'uuid',
          } as Record<string, string>,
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
    });

    const systemPrompt = responsesParse.mock.calls[0][0].instructions as string;
    expect(systemPrompt).toContain('- public.customer');
    expect(systemPrompt).toContain('  Columns: id: integer, "partnerId": uuid');
    expect(systemPrompt).toContain(
      'If a column name contains uppercase letters or other special characters, always emit it double-quoted exactly as shown.',
    );
    expect(systemPrompt).toContain('Exact column map (copy identifiers verbatim from here):');
    expect(systemPrompt).toContain('"public.customer": [');
    expect(systemPrompt).toContain('"partnerId"');
  });

  it('includes categorical value hints in the system prompt context', async () => {
    const { service, responsesParse } = createService();

    await service.generateSql({
      ...baseInput,
      availableTables: [
        {
          tableFqn: 'public.customer',
          schemaName: 'public',
          tableName: 'customer',
          description: 'Customer table.',
          columns: ['id', 'status'],
          columnTypes: {
            id: 'integer',
            status: 'text',
          } as Record<string, string>,
          categoricalValueHints: {
            status: ['INACTIVE', 'ACTIVE'],
          },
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
    });

    const systemPrompt = responsesParse.mock.calls[0][0].instructions as string;
    expect(systemPrompt).toContain('  Columns: id: integer, status: text');
    expect(systemPrompt).toContain(
      '  Categorical value hints: status=[ACTIVE | INACTIVE]',
    );
    expect(systemPrompt).toContain('Constraint context (machine-readable, scoped to selected tables):');
  });

  it('retries once with deterministic violation feedback and returns retry SQL when fixed', async () => {
    const responsesParse = jest
      .fn()
      .mockResolvedValueOnce({
        output_parsed: {
          sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id',
          summary: 'Partial join.',
        },
      })
      .mockResolvedValueOnce({
        output_parsed: {
          sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id AND c.parent_seq = p.seq',
          summary: 'Fixed composite join.',
        },
      });

    const checkSql = jest
      .fn()
      .mockReturnValueOnce([
        {
          code: 'FK_COMPOSITE_PARTIAL_JOIN',
          message: 'Composite FK missing one key pair.',
        },
      ])
      .mockReturnValueOnce([]);

    const { service } = createService({ responsesParse, checkSql });

    const result = await service.generateSql(baseInput);

    expect(responsesParse).toHaveBeenCalledTimes(2);
    expect(checkSql).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id AND c.parent_seq = p.seq',
      summary: 'Fixed composite join.',
    });

    const retryUserPrompt = responsesParse.mock.calls[1][0].input as string;
    expect(retryUserPrompt).toContain('The previous SQL failed deterministic constraint checks.');
    expect(retryUserPrompt).toContain('[FK_COMPOSITE_PARTIAL_JOIN] Composite FK missing one key pair.');
  });

  it('throws SQL constraint violation when violations persist after retry', async () => {
    const responsesParse = jest
      .fn()
      .mockResolvedValueOnce({
        output_parsed: {
          sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.seq',
          summary: 'Wrong pair.',
        },
      })
      .mockResolvedValueOnce({
        output_parsed: {
          sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.seq AND c.parent_seq = p.id',
          summary: 'Still mismatched.',
        },
      });

    const checkSql = jest
      .fn()
      .mockReturnValueOnce([
        {
          code: 'FK_COLUMN_MISMATCH',
          message: 'Wrong FK pair in join.',
        },
      ])
      .mockReturnValueOnce([
        {
          code: 'FK_COLUMN_MISMATCH',
          message: 'Wrong FK pair in join.',
        },
      ]);

    const { service } = createService({ responsesParse, checkSql });

    await expect(service.generateSql(baseInput)).rejects.toThrow(
      /^SQL_CONSTRAINT_VIOLATION:/,
    );

    expect(responsesParse).toHaveBeenCalledTimes(2);
    expect(checkSql).toHaveBeenCalledTimes(2);
  });

  it('includes failure stage, failure message, failed sql, and normalized sql in the repair prompt', async () => {
    const { service, responsesParse, checkSql } = createService();

    const result = await service.repairSql({
      ...baseInput,
      failedSql: 'SELECT bad_column FROM spider_meta.child',
      failureStage: 'query_execution',
      failureMessage: 'column "bad_column" does not exist',
      normalizedSql: 'SELECT bad_column FROM spider_meta.child LIMIT 1000;',
    });

    expect(result).toEqual({
      sql: 'SELECT 1',
      summary: 'Health check query.',
    });
    expect(checkSql).toHaveBeenCalledWith(
      'SELECT 1',
      baseInput.foreignKeys,
      baseInput.availableTables,
    );

    const repairUserPrompt = responsesParse.mock.calls[0][0].input as string;
    expect(repairUserPrompt).toContain('Generate SQL and a short summary sentence for the report.');
    expect(repairUserPrompt).toContain('The previous SQL failed after generation.');
    expect(repairUserPrompt).toContain('Failure stage: query_execution');
    expect(repairUserPrompt).toContain(
      'Failure message: column "bad_column" does not exist',
    );
    expect(repairUserPrompt).toContain('Failed SQL:');
    expect(repairUserPrompt).toContain('SELECT bad_column FROM spider_meta.child');
    expect(repairUserPrompt).toContain('Normalized SQL executed by the system:');
    expect(repairUserPrompt).toContain(
      'SELECT bad_column FROM spider_meta.child LIMIT 1000;',
    );
  });

  it('retries repaired SQL once with deterministic violation feedback and returns the repaired retry SQL', async () => {
    const responsesParse = jest
      .fn()
      .mockResolvedValueOnce({
        output_parsed: {
          sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id',
          summary: 'Initial repair candidate.',
        },
      })
      .mockResolvedValueOnce({
        output_parsed: {
          sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id AND c.parent_seq = p.seq',
          summary: 'Fixed repair candidate.',
        },
      });

    const checkSql = jest
      .fn()
      .mockReturnValueOnce([
        {
          code: 'FK_COMPOSITE_PARTIAL_JOIN',
          message: 'Composite FK missing one key pair.',
        },
      ])
      .mockReturnValueOnce([]);

    const { service } = createService({ responsesParse, checkSql });

    const result = await service.repairSql({
      ...baseInput,
      failedSql: 'SELECT parent_id FROM spider_meta.child',
      failureStage: 'sql_validation',
      failureMessage: 'SQL_UNKNOWN_COLUMN:spider_meta.child.parentid',
    });

    expect(result).toEqual({
      sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id AND c.parent_seq = p.seq',
      summary: 'Fixed repair candidate.',
    });
    expect(responsesParse).toHaveBeenCalledTimes(2);
    expect(checkSql).toHaveBeenCalledTimes(2);

    const repairRetryPrompt = responsesParse.mock.calls[1][0].input as string;
    expect(repairRetryPrompt).toContain('Failure stage: sql_validation');
    expect(repairRetryPrompt).toContain(
      'Failure message: SQL_UNKNOWN_COLUMN:spider_meta.child.parentid',
    );
    expect(repairRetryPrompt).toContain(
      'The previous SQL failed deterministic constraint checks.',
    );
    expect(repairRetryPrompt).toContain(
      '[FK_COMPOSITE_PARTIAL_JOIN] Composite FK missing one key pair.',
    );
  });

  it('throws when the Responses API does not return parsed output', async () => {
    const { service } = createService({
      responsesParse: jest.fn().mockResolvedValue({
        output_parsed: null,
      }),
    });

    await expect(service.generateSql(baseInput)).rejects.toThrow(
      'Failed to generate SQL: OpenAI response did not contain parsed output.',
    );
  });
});
