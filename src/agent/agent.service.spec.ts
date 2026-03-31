import { buildSchemaJoinOptionKey } from '@common/utils';

import { AgentService } from './agent.service';

describe('AgentService', () => {
  const childParentJoinOption = {
    optionKey: buildSchemaJoinOptionKey({
      fromTableFqn: 'spider_meta.child',
      fromColumns: ['parent_id', 'parent_seq'],
      toTableFqn: 'spider_meta.parent',
      toColumns: ['id', 'seq'],
    }),
    source: 'foreign_key' as const,
    fromTableFqn: 'spider_meta.child',
    fromColumns: ['parent_id', 'parent_seq'],
    toTableFqn: 'spider_meta.parent',
    toColumns: ['id', 'seq'],
    constraintName: 'child_parent_fk',
  };

  const baseInput = {
    prompt: 'Show child rows joined with parent rows',
    title: 'Join report',
    queryComplexityProfile: {
      level: 'complex' as const,
      matchedCueIds: ['join_relation'],
    },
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
    joinOptions: [childParentJoinOption],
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

  function createIntentPlan(
    overrides?: Partial<{
      intentSummary: string;
      selectedTables: string[];
      joins: Array<{
        fromTableFqn: string;
        toTableFqn: string;
        fromColumns: string[];
        toColumns: string[];
        joinType: string;
      }>;
      dimensions: Array<{ tableFqn: string; columnName: string; alias: string }>;
      metrics: Array<{
        aggregate: string;
        tableFqn?: string;
        columnName?: string;
        alias: string;
      }>;
      filters: Array<{
        tableFqn: string;
        columnName: string;
        operator: string;
        value?: unknown;
        values?: unknown[];
        start?: unknown;
        end?: unknown;
      }>;
      groupBy: Array<{ tableFqn: string; columnName: string }>;
      orderBy: Array<{ alias: string; direction: string }>;
      limit: number | null;
      ambiguities: string[];
    }>,
  ): Record<string, unknown> {
    return {
      intentSummary: 'Join child rows with parent rows.',
      selectedTables: ['spider_meta.child', 'spider_meta.parent'],
      joins: [
        {
          fromTableFqn: 'spider_meta.child',
          toTableFqn: 'spider_meta.parent',
          fromColumns: ['parent_id', 'parent_seq'],
          toColumns: ['id', 'seq'],
          joinType: 'inner',
        },
      ],
      dimensions: [
        {
          tableFqn: 'spider_meta.child',
          columnName: 'parent_id',
          alias: 'parent_id',
        },
      ],
      metrics: [],
      filters: [],
      groupBy: [],
      orderBy: [],
      limit: null,
      ambiguities: [],
      ...overrides,
    };
  }

  function createService(overrides?: {
    responsesParse?: jest.Mock;
    checkSql?: jest.Mock;
    config?: Record<string, unknown>;
    intentPlanOutput?: Record<string, unknown>;
    sqlOutput?: { sql: string; summary?: string | null };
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
      jest
        .fn()
        .mockResolvedValueOnce({
          output_parsed: overrides?.intentPlanOutput ?? createIntentPlan(),
        })
        .mockResolvedValueOnce({
          output_parsed: overrides?.sqlOutput ?? {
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

  it('plans intent first and then generates SQL with full constraint context and a binding validated plan', async () => {
    const { service, responsesParse, checkSql } = createService();

    const result = await service.generateSql(baseInput);

    expect(result).toEqual({
      sql: 'SELECT 1',
      summary: 'Health check query.',
    });
    expect(responsesParse).toHaveBeenCalledTimes(2);
    expect(checkSql).toHaveBeenCalledWith(
      'SELECT 1',
      baseInput.foreignKeys,
      baseInput.availableTables,
    );

    const plannerPayload = responsesParse.mock.calls[0][0];
    const plannerPrompt = plannerPayload.instructions as string;
    expect(plannerPayload.input).toContain('Report title: Join report');
    expect(plannerPayload.input).toContain(
      'User question: Show child rows joined with parent rows',
    );
    expect(plannerPayload.store).toBe(false);
    expect(plannerPayload.metadata).toBeUndefined();
    expect(plannerPayload.text.format.name).toBe('agent_intent_plan');
    expect(plannerPrompt).toContain('Do not generate SQL.');
    expect(plannerPrompt).toContain(
      'The user is a non-technical business user and may describe dates, times, periods, quarters, and reporting cutoffs in plain language.',
    );
    expect(plannerPrompt).toContain(
      'Do not expect the user to mention SQL syntax or database type names in the request.',
    );
    expect(plannerPrompt).toContain(
      'Never add date, time, or period filters unless the user explicitly requests them.',
    );
    expect(plannerPrompt).toContain(
      'When the user specifies a calendar date without a time and the chosen field stores both date and time, treat that request as covering the full business day.',
    );
    expect(plannerPrompt).toContain(
      "For full-day filtering on date-and-time fields, prefer half-open boundaries such as ts_col < ('2017-07-09'::date + INTERVAL '1 day') instead of same-day midnight comparisons like ts_col <= '2017-07-09'::timestamp.",
    );
    expect(plannerPrompt).toContain(
      'When the user specifies an explicit time, preserve that exact time in the planned predicate.',
    );
    expect(plannerPrompt).toContain(
      'Copy table and column names verbatim from the provided schema context.',
    );
    expect(plannerPrompt).toContain(
      'Never invent lowercase, snake_case, de-camelCased, or paraphrased identifier variants.',
    );
    expect(plannerPrompt).toContain(
      'Prefer the Exact column map below over prose when selecting identifiers.',
    );
    expect(plannerPrompt).toContain('Selected schema summaries:');
    expect(plannerPrompt).toContain(
      '- spider_meta: Spider benchmark metadata and split-specific NL↔SQL examples.',
    );
    expect(plannerPrompt).toContain('Selected tables:');
    expect(plannerPrompt).toContain('- spider_meta.child');
    expect(plannerPrompt).toContain('  Description: Child table.');
    expect(plannerPrompt).toContain('  Columns: parent_id: integer, parent_seq: integer');
    expect(plannerPrompt).toContain('- spider_meta.parent');
    expect(plannerPrompt).toContain('  Columns: id: integer, seq: integer');
    expect(plannerPrompt).toContain('Date-only fields:');
    expect(plannerPrompt).toContain('Date-and-time fields:');
    expect(plannerPrompt).toContain('- none');
    expect(plannerPrompt).toContain(
      'Constraint context (machine-readable, scoped to selected tables):',
    );
    expect(plannerPrompt).toContain('"spider_meta.child"');
    expect(plannerPrompt).toContain('"primaryKeys"');
    expect(plannerPrompt).toContain('"foreignKeysOutgoing"');
    expect(plannerPrompt).toContain('"uniqueKeys"');
    expect(plannerPrompt).toContain('"checkConstraints"');
    expect(plannerPrompt).toContain('"exclusionConstraints"');
    expect(plannerPrompt).toContain('"notNullColumns"');
    expect(plannerPrompt).toContain('"defaultExpressions"');
    expect(plannerPrompt).toContain('Exact column map (copy identifiers verbatim from here):');
    expect(plannerPrompt).toContain('"spider_meta.child": [');
    expect(plannerPrompt).toContain('"parent_id"');
    expect(plannerPrompt).toContain('"parent_seq"');
    expect(plannerPrompt).toContain(
      'Use the provided foreign-key mappings when joins are required.',
    );
    expect(plannerPrompt).toContain('Candidate join options:');
    expect(plannerPrompt).toContain(
      '[foreign_key:child_parent_fk] spider_meta.child(parent_id, parent_seq) -> spider_meta.parent(id, seq)',
    );
    expect(plannerPrompt).toContain(
      'For complex requests, select joins only from the Candidate join options section below.',
    );
    expect(plannerPrompt).toContain(
      'Do not infer join paths from prose descriptions, identifier similarity, or generic table.id conventions.',
    );

    const sqlPayload = responsesParse.mock.calls[1][0];
    expect(sqlPayload.store).toBe(false);
    expect(sqlPayload.metadata).toEqual({
      app: 'nl2sql-report-generator',
      route: 'v1_reports',
      prompt_version: 'agent_sql_v2',
    });
    expect(sqlPayload.text.format.name).toBe('agent_sql_output');
    expect(sqlPayload.instructions).toContain('The validated intent plan is binding.');
    expect(sqlPayload.instructions).toContain(
      'Do not deviate from selectedTables, joins, filters, groupBy, orderBy, limit, or output grain.',
    );
    expect(sqlPayload.input).toContain('Validated intent plan (JSON):');
    expect(sqlPayload.input).toContain('"selectedTables": [');
    expect(sqlPayload.input).toContain('"spider_meta.child"');
    expect(sqlPayload.input).toContain('Do not deviate from the validated intent plan.');
    expect(sqlPayload.instructions).toContain('Candidate join options:');
  });

  it('lists date-only and date-and-time fields in the planner prompt', async () => {
    const { service, responsesParse, checkSql } = createService({
      intentPlanOutput: createIntentPlan({
        selectedTables: ['spider_meta.child'],
        joins: [],
      }),
    });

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
      joinOptions: [],
    });

    const plannerPrompt = responsesParse.mock.calls[0][0].instructions as string;
    expect(plannerPrompt).toContain('Date-only fields:');
    expect(plannerPrompt).toContain('- spider_meta.child.business_date');
    expect(plannerPrompt).toContain('Date-and-time fields:');
    expect(plannerPrompt).toContain('- spider_meta.child.created_at');
    expect(checkSql).toHaveBeenCalledWith(
      'SELECT 1',
      baseInput.foreignKeys,
      expect.any(Array),
    );
  });

  it('stores only the SQL-stage response metadata when response storage is enabled', async () => {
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
        store: false,
      });
      expect(responsesParse.mock.calls[0][0].metadata).toBeUndefined();
      expect(responsesParse.mock.calls[1][0]).toMatchObject({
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

  it('quotes mixed-case identifiers in the planner prompt context', async () => {
    const { service, responsesParse } = createService({
      intentPlanOutput: createIntentPlan({
        selectedTables: ['public.customer'],
        joins: [],
        dimensions: [
          {
            tableFqn: 'public.customer',
            columnName: 'partnerId',
            alias: 'partnerId',
          },
        ],
      }),
    });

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
      joinOptions: [],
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

    const plannerPrompt = responsesParse.mock.calls[0][0].instructions as string;
    expect(plannerPrompt).toContain('- public.customer');
    expect(plannerPrompt).toContain('  Columns: id: integer, "partnerId": uuid');
    expect(plannerPrompt).toContain(
      'If a column name contains uppercase letters or other special characters, preserve it exactly as shown.',
    );
    expect(plannerPrompt).toContain('Exact column map (copy identifiers verbatim from here):');
    expect(plannerPrompt).toContain('"public.customer": [');
    expect(plannerPrompt).toContain('"partnerId"');
  });

  it('includes categorical value hints in the planner prompt context', async () => {
    const { service, responsesParse } = createService({
      intentPlanOutput: createIntentPlan({
        selectedTables: ['public.customer'],
        joins: [],
        dimensions: [
          {
            tableFqn: 'public.customer',
            columnName: 'status',
            alias: 'status',
          },
        ],
      }),
    });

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
      joinOptions: [],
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

    const plannerPrompt = responsesParse.mock.calls[0][0].instructions as string;
    expect(plannerPrompt).toContain('  Columns: id: integer, status: text');
    expect(plannerPrompt).toContain(
      '  Categorical value hints: status=[ACTIVE | INACTIVE]',
    );
    expect(plannerPrompt).toContain(
      'Constraint context (machine-readable, scoped to selected tables):',
    );
  });

  it('retries SQL generation only and reuses the original validated intent plan when constraint checks fail', async () => {
    const intentPlan = createIntentPlan();
    const responsesParse = jest
      .fn()
      .mockResolvedValueOnce({
        output_parsed: intentPlan,
      })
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

    expect(result).toEqual({
      sql: 'SELECT * FROM spider_meta.child c JOIN spider_meta.parent p ON c.parent_id = p.id AND c.parent_seq = p.seq',
      summary: 'Fixed composite join.',
    });
    expect(responsesParse).toHaveBeenCalledTimes(3);
    expect(
      responsesParse.mock.calls.map((call) => call[0].text.format.name),
    ).toEqual(['agent_intent_plan', 'agent_sql_output', 'agent_sql_output']);
    expect(checkSql).toHaveBeenCalledTimes(2);

    const initialSqlPrompt = responsesParse.mock.calls[1][0].input as string;
    const retrySqlPrompt = responsesParse.mock.calls[2][0].input as string;
    expect(initialSqlPrompt).toContain('Validated intent plan (JSON):');
    expect(initialSqlPrompt).toContain('"spider_meta.child"');
    expect(retrySqlPrompt).toContain('Validated intent plan (JSON):');
    expect(retrySqlPrompt).toContain('"spider_meta.child"');
    expect(retrySqlPrompt).toContain(
      'The previous SQL failed deterministic constraint checks.',
    );
    expect(retrySqlPrompt).toContain(
      '[FK_COMPOSITE_PARTIAL_JOIN] Composite FK missing one key pair.',
    );
    expect(retrySqlPrompt).toContain(
      'Regenerate SQL that fixes every violation without changing the validated intent plan.',
    );
  });

  it('throws SQL constraint violation when violations persist after the SQL-only retry', async () => {
    const responsesParse = jest
      .fn()
      .mockResolvedValueOnce({
        output_parsed: createIntentPlan(),
      })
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

    expect(responsesParse).toHaveBeenCalledTimes(3);
    expect(checkSql).toHaveBeenCalledTimes(2);
  });

  it('fails when the intent plan references an unknown selected table', async () => {
    const responsesParse = jest.fn().mockResolvedValueOnce({
      output_parsed: createIntentPlan({
        selectedTables: ['spider_meta.missing'],
        joins: [],
        dimensions: [
          {
            tableFqn: 'spider_meta.missing',
            columnName: 'id',
            alias: 'id',
          },
        ],
      }),
    });
    const { service, checkSql } = createService({ responsesParse });

    await expect(service.generateSql(baseInput)).rejects.toThrow(
      /^SQL_CONSTRAINT_VIOLATION:/,
    );

    expect(responsesParse).toHaveBeenCalledTimes(1);
    expect(checkSql).not.toHaveBeenCalled();
  });

  it('fails when the intent plan references an unknown column', async () => {
    const responsesParse = jest.fn().mockResolvedValueOnce({
      output_parsed: createIntentPlan({
        dimensions: [
          {
            tableFqn: 'spider_meta.child',
            columnName: 'missing_column',
            alias: 'missing_column',
          },
        ],
      }),
    });
    const { service, checkSql } = createService({ responsesParse });

    await expect(service.generateSql(baseInput)).rejects.toThrow(
      /^SQL_CONSTRAINT_VIOLATION:/,
    );

    expect(responsesParse).toHaveBeenCalledTimes(1);
    expect(checkSql).not.toHaveBeenCalled();
  });

  it('fails when the intent plan orderBy alias does not resolve to a planned output', async () => {
    const responsesParse = jest.fn().mockResolvedValueOnce({
      output_parsed: createIntentPlan({
        orderBy: [
          {
            alias: 'unknown_alias',
            direction: 'desc',
          },
        ],
      }),
    });
    const { service, checkSql } = createService({ responsesParse });

    await expect(service.generateSql(baseInput)).rejects.toThrow(
      /^SQL_CONSTRAINT_VIOLATION:/,
    );

    expect(responsesParse).toHaveBeenCalledTimes(1);
    expect(checkSql).not.toHaveBeenCalled();
  });

  it('throws when the planner response does not return parsed output', async () => {
    const { service } = createService({
      responsesParse: jest.fn().mockResolvedValueOnce({
        output_parsed: null,
      }),
    });

    await expect(service.generateSql(baseInput)).rejects.toThrow(
      'Failed to generate SQL: OpenAI response did not contain parsed output.',
    );
  });

  it('throws when the SQL-stage response does not return parsed output', async () => {
    const responsesParse = jest
      .fn()
      .mockResolvedValueOnce({
        output_parsed: createIntentPlan(),
      })
      .mockResolvedValueOnce({
        output_parsed: null,
      });
    const { service } = createService({ responsesParse });

    await expect(service.generateSql(baseInput)).rejects.toThrow(
      'Failed to generate SQL: OpenAI response did not contain parsed output.',
    );
  });

  it('rejects joins that do not match the enumerated candidate join options', async () => {
    const responsesParse = jest.fn().mockResolvedValueOnce({
      output_parsed: createIntentPlan({
        joins: [
          {
            fromTableFqn: 'spider_meta.child',
            toTableFqn: 'spider_meta.parent',
            fromColumns: ['parent_id'],
            toColumns: ['id'],
            joinType: 'inner',
          },
        ],
      }),
    });
    const { service, checkSql } = createService({ responsesParse });

    await expect(service.generateSql(baseInput)).rejects.toThrow(
      /^SQL_CONSTRAINT_VIOLATION:/,
    );

    expect(responsesParse).toHaveBeenCalledTimes(1);
    expect(checkSql).not.toHaveBeenCalled();
  });

  it('rejects selected tables that do not form one connected join graph', async () => {
    const responsesParse = jest.fn().mockResolvedValueOnce({
      output_parsed: createIntentPlan({
        selectedTables: ['spider_meta.child', 'spider_meta.parent', 'spider_meta.orphan'],
      }),
    });
    const { service, checkSql } = createService({ responsesParse });

    await expect(
      service.generateSql({
        ...baseInput,
        availableTables: [
          ...baseInput.availableTables,
          {
            tableFqn: 'spider_meta.orphan',
            schemaName: 'spider_meta',
            tableName: 'orphan',
            description: 'Orphan table.',
            columns: ['id'],
            columnTypes: {
              id: 'integer',
            } as Record<string, string>,
          },
        ],
      }),
    ).rejects.toThrow(/^SQL_CONSTRAINT_VIOLATION:/);

    expect(responsesParse).toHaveBeenCalledTimes(1);
    expect(checkSql).not.toHaveBeenCalled();
  });
});
