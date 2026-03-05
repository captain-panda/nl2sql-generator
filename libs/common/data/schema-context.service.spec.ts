import { SchemaContextService } from './schema-context.service';

describe('SchemaContextService', () => {
  const tables = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'train_gold_pairs',
      description: 'Train SQL gold pairs.',
      columns: ['id', 'db_id', 'sql_query'],
      columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
    },
    {
      tableFqn: 'spider_meta.dev_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'dev_gold_pairs',
      description: 'Dev SQL gold pairs.',
      columns: ['id', 'db_id', 'sql_query'],
      columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
    },
    {
      tableFqn: 'academic.author',
      schemaName: 'academic',
      tableName: 'author',
      description: 'Author details.',
      columns: ['aid', 'name'],
      columnTypes: { aid: 'integer', name: 'text' },
    },
    {
      tableFqn: 'world.country',
      schemaName: 'world',
      tableName: 'country',
      description: 'Country details.',
      columns: ['code', 'name'],
      columnTypes: { code: 'text', name: 'text' },
    },
  ];

  const primaryKeys = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      constraintName: 'train_gold_pairs_pkey',
      columns: ['id'],
    },
    {
      tableFqn: 'spider_meta.dev_gold_pairs',
      constraintName: 'dev_gold_pairs_pkey',
      columns: ['id'],
    },
    {
      tableFqn: 'academic.author',
      constraintName: 'author_pkey',
      columns: ['aid'],
    },
    {
      tableFqn: 'world.country',
      constraintName: 'country_pkey',
      columns: ['code'],
    },
  ];

  const foreignKeys = [
    {
      constraintName: 'dev_to_train_fk',
      fromTableFqn: 'spider_meta.dev_gold_pairs',
      fromColumns: ['id'],
      toTableFqn: 'spider_meta.train_gold_pairs',
      toColumns: ['id'],
    },
    {
      constraintName: 'train_to_country_fk',
      fromTableFqn: 'spider_meta.train_gold_pairs',
      fromColumns: ['db_id'],
      toTableFqn: 'world.country',
      toColumns: ['code'],
    },
  ];

  const uniqueKeys = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      constraintName: 'train_gold_pairs_db_id_key',
      columns: ['db_id'],
    },
    {
      tableFqn: 'spider_meta.dev_gold_pairs',
      constraintName: 'dev_gold_pairs_db_id_key',
      columns: ['db_id'],
    },
    {
      tableFqn: 'academic.author',
      constraintName: 'author_name_key',
      columns: ['name'],
    },
    {
      tableFqn: 'world.country',
      constraintName: 'country_name_key',
      columns: ['name'],
    },
  ];

  const checkConstraints = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      constraintName: 'train_gold_pairs_id_check',
      columns: ['id'],
      expression: 'CHECK (id > 0)',
    },
    {
      tableFqn: 'spider_meta.dev_gold_pairs',
      constraintName: 'dev_gold_pairs_id_check',
      columns: ['id'],
      expression: 'CHECK (id > 0)',
    },
    {
      tableFqn: 'academic.author',
      constraintName: 'author_name_check',
      columns: ['name'],
      expression: `CHECK (name <> ''::text)`,
    },
    {
      tableFqn: 'world.country',
      constraintName: 'country_code_check',
      columns: ['code'],
      expression: `CHECK (code <> ''::text)`,
    },
  ];

  const exclusionConstraints = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      constraintName: 'train_gold_pairs_excl',
      columns: ['db_id'],
      definition: 'EXCLUDE USING gist (db_id WITH =)',
    },
    {
      tableFqn: 'world.country',
      constraintName: 'country_name_excl',
      columns: ['name'],
      definition: 'EXCLUDE USING gist (name WITH =)',
    },
  ];

  const columnRules = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      columnName: 'id',
      ruleType: 'NOT_NULL' as const,
    },
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      columnName: 'id',
      ruleType: 'DEFAULT' as const,
      expression: "nextval('spider_meta.train_gold_pairs_id_seq'::regclass)",
    },
    {
      tableFqn: 'spider_meta.dev_gold_pairs',
      columnName: 'id',
      ruleType: 'NOT_NULL' as const,
    },
    {
      tableFqn: 'academic.author',
      columnName: 'aid',
      ruleType: 'NOT_NULL' as const,
    },
    {
      tableFqn: 'world.country',
      columnName: 'code',
      ruleType: 'NOT_NULL' as const,
    },
  ];

  function createService(overrides?: {
    postgresQuery?: jest.Mock;
    embeddingCreate?: jest.Mock;
    bootstrapMode?: 'manual' | 'startup';
    schemaSummaryMap?: Record<string, string>;
  }) {
    const envService = {
      config: {
        OPENAI_API_KEY: 'test-key',
        OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
        PGVECTOR_TOP_K: 8,
      },
      schemaEmbeddingBootstrapMode: overrides?.bootstrapMode ?? 'manual',
      schemaSummaryMap: overrides?.schemaSummaryMap ?? {
        spider_meta: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
        academic: 'Academic publication graph with papers, authors, and citations.',
      },
    };

    const postgresQuery =
      overrides?.postgresQuery ??
      jest.fn().mockResolvedValue({
        rows: [],
      });
    const postgresService = {
      query: postgresQuery,
    };

    const schemaGraph = {
      tables,
      primaryKeys,
      foreignKeys,
      uniqueKeys,
      checkConstraints,
      exclusionConstraints,
      columnRules,
      schemaSummaries: [],
    };
    const tableCatalogService = {
      getAllowedSchemaGraph: jest.fn().mockResolvedValue(schemaGraph),
      getAllowedTables: jest.fn().mockResolvedValue(tables),
    };

    const service = new SchemaContextService(
      envService as never,
      postgresService as never,
      tableCatalogService as never,
    );

    const embeddingCreate =
      overrides?.embeddingCreate ??
      jest.fn().mockResolvedValue({
        data: [{ embedding: [0.1, 0.2, 0.3] }],
      });

    (service as any).openai = {
      embeddings: {
        create: embeddingCreate,
      },
    };

    // Prevent bootstrap side-effects in unit tests.
    (service as any).bootstrapPromise = Promise.resolve();

    return { service, postgresQuery, embeddingCreate, tableCatalogService };
  }

  it('returns scoped context from top-2 selected schemas when schema embeddings are available', async () => {
    const postgresQuery = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('SELECT 1 AS available FROM public.report_schema_embeddings')) {
        return Promise.resolve({ rows: [{ available: 1 }] });
      }

      if (sql.includes('ORDER BY embedding <=>')) {
        return Promise.resolve({
          rows: [
            {
              schema_name: 'spider_meta',
              description: 'Spider metadata schema',
            },
            {
              schema_name: 'academic',
              description: 'Academic schema',
            },
          ],
        });
      }

      return Promise.resolve({ rows: [] });
    });

    const { service, embeddingCreate } = createService({ postgresQuery });
    const context = await service.getContextForPrompt('top train gold queries');

    expect(embeddingCreate).toHaveBeenCalledTimes(1);
    expect(postgresQuery).toHaveBeenCalledWith(
      expect.stringContaining('SELECT 1 AS available FROM public.report_schema_embeddings'),
    );
    expect(postgresQuery).toHaveBeenCalledWith(
      expect.stringContaining('FROM public.report_schema_embeddings'),
      [expect.arrayContaining(['academic', 'spider_meta', 'world']), expect.any(String), 8, expect.any(String)],
    );
    expect(context.tables.map((table) => table.tableFqn)).toEqual([
      'spider_meta.train_gold_pairs',
      'spider_meta.dev_gold_pairs',
      'academic.author',
    ]);
    expect(context.primaryKeys.map((key) => key.tableFqn)).toEqual([
      'spider_meta.train_gold_pairs',
      'spider_meta.dev_gold_pairs',
      'academic.author',
    ]);
    expect(context.foreignKeys).toEqual([
      {
        constraintName: 'dev_to_train_fk',
        fromTableFqn: 'spider_meta.dev_gold_pairs',
        fromColumns: ['id'],
        toTableFqn: 'spider_meta.train_gold_pairs',
        toColumns: ['id'],
      },
    ]);
    expect(context.uniqueKeys.map((key) => key.tableFqn)).toEqual([
      'spider_meta.train_gold_pairs',
      'spider_meta.dev_gold_pairs',
      'academic.author',
    ]);
    expect(context.checkConstraints.map((constraint) => constraint.tableFqn)).toEqual([
      'spider_meta.train_gold_pairs',
      'spider_meta.dev_gold_pairs',
      'academic.author',
    ]);
    expect(context.exclusionConstraints).toEqual([
      {
        tableFqn: 'spider_meta.train_gold_pairs',
        constraintName: 'train_gold_pairs_excl',
        columns: ['db_id'],
        definition: 'EXCLUDE USING gist (db_id WITH =)',
      },
    ]);
    expect(context.columnRules).toEqual([
      {
        tableFqn: 'spider_meta.train_gold_pairs',
        columnName: 'id',
        ruleType: 'NOT_NULL',
      },
      {
        tableFqn: 'spider_meta.train_gold_pairs',
        columnName: 'id',
        ruleType: 'DEFAULT',
        expression: "nextval('spider_meta.train_gold_pairs_id_seq'::regclass)",
      },
      {
        tableFqn: 'spider_meta.dev_gold_pairs',
        columnName: 'id',
        ruleType: 'NOT_NULL',
      },
      {
        tableFqn: 'academic.author',
        columnName: 'aid',
        ruleType: 'NOT_NULL',
      },
    ]);
    expect(context.schemaSummaries).toEqual([
      {
        schemaName: 'academic',
        summary: 'Academic publication graph with papers, authors, and citations.',
      },
      {
        schemaName: 'spider_meta',
        summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
      },
    ]);
  });

  it('falls back to all schemas and skips prompt embedding when schema embeddings are empty', async () => {
    const postgresQuery = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('SELECT 1 AS available FROM public.report_schema_embeddings')) {
        return Promise.resolve({ rows: [] });
      }

      return Promise.resolve({ rows: [] });
    });
    const { service, embeddingCreate } = createService({ postgresQuery });

    const context = await service.getContextForPrompt('show train gold sql query by db');

    expect(context.tables).toHaveLength(4);
    expect(context.primaryKeys).toHaveLength(4);
    expect(context.foreignKeys).toHaveLength(2);
    expect(context.uniqueKeys).toHaveLength(4);
    expect(context.checkConstraints).toHaveLength(4);
    expect(context.exclusionConstraints).toHaveLength(2);
    expect(context.columnRules).toHaveLength(5);
    expect(context.schemaSummaries).toEqual([
      {
        schemaName: 'academic',
        summary: 'Academic publication graph with papers, authors, and citations.',
      },
      {
        schemaName: 'spider_meta',
        summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
      },
      {
        schemaName: 'world',
        summary: 'Schema world contains domain data across 1 tables.',
      },
    ]);
    expect(embeddingCreate).not.toHaveBeenCalled();
  });

  it('falls back to all schemas when embeddings table is missing', async () => {
    const postgresQuery = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('SELECT 1 AS available FROM public.report_schema_embeddings')) {
        return Promise.reject({ code: '42P01', message: 'relation does not exist' });
      }

      return Promise.resolve({ rows: [] });
    });
    const { service, embeddingCreate } = createService({ postgresQuery });

    const context = await service.getContextForPrompt('show author records');

    expect(context.tables).toHaveLength(4);
    expect(context.primaryKeys).toHaveLength(4);
    expect(context.foreignKeys).toHaveLength(2);
    expect(context.uniqueKeys).toHaveLength(4);
    expect(context.checkConstraints).toHaveLength(4);
    expect(context.exclusionConstraints).toHaveLength(2);
    expect(context.columnRules).toHaveLength(5);
    expect(context.schemaSummaries).toEqual([
      {
        schemaName: 'academic',
        summary: 'Academic publication graph with papers, authors, and citations.',
      },
      {
        schemaName: 'spider_meta',
        summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
      },
      {
        schemaName: 'world',
        summary: 'Schema world contains domain data across 1 tables.',
      },
    ]);
    expect(embeddingCreate).not.toHaveBeenCalled();
  });

  it('returns all schemas when prompt is empty', async () => {
    const { service, postgresQuery, embeddingCreate } = createService();
    const context = await service.getContextForPrompt('');

    expect(context.tables).toHaveLength(4);
    expect(context.primaryKeys).toHaveLength(4);
    expect(context.foreignKeys).toHaveLength(2);
    expect(context.uniqueKeys).toHaveLength(4);
    expect(context.checkConstraints).toHaveLength(4);
    expect(context.exclusionConstraints).toHaveLength(2);
    expect(context.columnRules).toHaveLength(5);
    expect(context.schemaSummaries).toEqual([
      {
        schemaName: 'academic',
        summary: 'Academic publication graph with papers, authors, and citations.',
      },
      {
        schemaName: 'spider_meta',
        summary: 'Spider benchmark metadata and split-specific NL↔SQL examples.',
      },
      {
        schemaName: 'world',
        summary: 'Schema world contains domain data across 1 tables.',
      },
    ]);
    expect(embeddingCreate).not.toHaveBeenCalled();
    expect(postgresQuery).not.toHaveBeenCalled();
  });

  it('includes configured schema summary in descriptor text and metadata hash', () => {
    const { service: serviceWithDefaultSummary } = createService();
    const descriptorsWithDefaultSummary = (serviceWithDefaultSummary as any).buildSchemaDescriptors(
      tables,
    );
    const spiderDefault = descriptorsWithDefaultSummary.find(
      (descriptor: { schemaName: string }) => descriptor.schemaName === 'spider_meta',
    );

    const { service: serviceWithOverrideSummary } = createService({
      schemaSummaryMap: {
        spider_meta: 'OVERRIDE summary for spider metadata.',
      },
    });
    const descriptorsWithOverrideSummary = (serviceWithOverrideSummary as any).buildSchemaDescriptors(
      tables,
    );
    const spiderOverride = descriptorsWithOverrideSummary.find(
      (descriptor: { schemaName: string }) => descriptor.schemaName === 'spider_meta',
    );

    expect(spiderDefault.description).toContain(
      'Summary: Spider benchmark metadata and split-specific NL↔SQL examples.',
    );
    expect(spiderOverride.description).toContain(
      'Summary: OVERRIDE summary for spider metadata.',
    );
    expect(spiderDefault.metadataHash).not.toEqual(spiderOverride.metadataHash);
  });

  it('updates descriptor text and metadata hash when only a column datatype changes', () => {
    const { service: baselineService } = createService();
    const baselineDescriptors = (baselineService as any).buildSchemaDescriptors(tables);
    const baselineSpider = baselineDescriptors.find(
      (descriptor: { schemaName: string }) => descriptor.schemaName === 'spider_meta',
    );

    const tablesWithTypeChange = tables.map((table) =>
      table.tableFqn === 'spider_meta.train_gold_pairs'
        ? {
            ...table,
            columnTypes: {
              ...table.columnTypes,
              sql_query: 'jsonb',
            },
          }
        : table,
    );
    const updatedDescriptors = (baselineService as any).buildSchemaDescriptors(
      tablesWithTypeChange,
    );
    const updatedSpider = updatedDescriptors.find(
      (descriptor: { schemaName: string }) => descriptor.schemaName === 'spider_meta',
    );

    expect(baselineSpider.description).toContain('sql_query:text');
    expect(updatedSpider.description).toContain('sql_query:jsonb');
    expect(baselineSpider.metadataHash).not.toEqual(updatedSpider.metadataHash);
  });

  it('returns tables-only view through getTablesForPrompt wrapper', async () => {
    const { service } = createService();
    const scopedTables = await service.getTablesForPrompt('');

    expect(scopedTables.map((table) => table.tableFqn)).toEqual(
      expect.arrayContaining([
        'spider_meta.train_gold_pairs',
        'spider_meta.dev_gold_pairs',
        'academic.author',
        'world.country',
      ]),
    );
  });

  it('does not start embedding bootstrap on module init when mode is manual', () => {
    const { service } = createService({ bootstrapMode: 'manual' });
    const startSpy = jest.spyOn(service as any, 'startStartupEmbeddingBootstrap');

    service.onModuleInit();

    expect(startSpy).not.toHaveBeenCalled();
  });

  it('starts embedding bootstrap on module init when mode is startup', () => {
    const { service } = createService({ bootstrapMode: 'startup' });
    const startSpy = jest.spyOn(service as any, 'startStartupEmbeddingBootstrap');

    service.onModuleInit();

    expect(startSpy).toHaveBeenCalledTimes(1);
  });

  it('does not auto-start bootstrap while resolving tables for prompt in manual mode', async () => {
    const { service } = createService({ bootstrapMode: 'manual' });
    const startSpy = jest.spyOn(service as any, 'startStartupEmbeddingBootstrap');

    await service.getTablesForPrompt('list spider training tables');

    expect(startSpy).not.toHaveBeenCalled();
  });

  it('refreshSchemaEmbeddings triggers bootstrap flow explicitly', async () => {
    const { service } = createService();
    (service as any).bootstrapPromise = null;
    const bootstrapSpy = jest
      .spyOn(service as any, 'bootstrapSchemaEmbeddings')
      .mockResolvedValue(undefined);

    await service.refreshSchemaEmbeddings();

    expect(bootstrapSpy).toHaveBeenCalledTimes(1);
  });

  it('splits oversized embedding batches into smaller calls', async () => {
    const contextLimitError = {
      status: 400,
      message:
        "This model's maximum context length is 8192 tokens, however you requested 15547 tokens.",
    };
    const embeddingCreate = jest
      .fn()
      .mockImplementation(({ input }: { input: string | string[] }) => {
        if (Array.isArray(input) && input.length > 1) {
          return Promise.reject(contextLimitError);
        }

        const resultCount = Array.isArray(input) ? input.length : 1;
        return Promise.resolve({
          data: Array.from({ length: resultCount }, () => ({
            embedding: [0.1, 0.2, 0.3],
          })),
        });
      });
    const { service, postgresQuery } = createService({
      embeddingCreate: embeddingCreate as never,
    });
    (service as any).bootstrapPromise = null;

    await service.refreshSchemaEmbeddings();

    const inputSizes = embeddingCreate.mock.calls.map((call) => {
      const request = call[0] as { input: string | string[] };
      return Array.isArray(request.input) ? request.input.length : 1;
    });
    const insertCount = postgresQuery.mock.calls.filter(([sql]) =>
      (sql as string).includes('INSERT INTO public.report_schema_embeddings'),
    ).length;

    expect(inputSizes[0]).toBe(3);
    expect(inputSizes).toEqual([3, 2, 1, 1, 1]);
    expect(insertCount).toBe(3);
  });

  it('truncates an oversized single schema descriptor to fit embedding context limits', async () => {
    const contextLimitError = {
      status: 400,
      message:
        "This model's maximum context length is 8192 tokens, however you requested 15547 tokens.",
    };
    const embeddingCreate = jest
      .fn()
      .mockImplementation(({ input }: { input: string | string[] }) => {
        const texts = Array.isArray(input) ? input : [input];
        const longestTextLength = texts.reduce((maxLength, text) => {
          if (typeof text !== 'string') {
            return maxLength;
          }

          return Math.max(maxLength, text.length);
        }, 0);

        if (longestTextLength > 1_500) {
          return Promise.reject(contextLimitError);
        }

        return Promise.resolve({
          data: [{ embedding: [0.1, 0.2, 0.3] }],
        });
      });
    const { service } = createService({
      embeddingCreate: embeddingCreate as never,
    });

    const [embeddingResult] = await (service as any).embedSchemaDescriptorBatch([
      {
        schemaName: 'oversized_schema',
        description: 'a'.repeat(8_000),
        metadataHash: 'hash',
      },
    ]);

    const attemptedLengths = embeddingCreate.mock.calls.map((call) => {
      const request = call[0] as { input: string | string[] };
      const texts = Array.isArray(request.input) ? request.input : [request.input];
      return texts.reduce((maxLength, text) => {
        if (typeof text !== 'string') {
          return maxLength;
        }

        return Math.max(maxLength, text.length);
      }, 0);
    });

    expect(embeddingResult.vector).toEqual([0.1, 0.2, 0.3]);
    expect(embeddingResult.description.length).toBeLessThanOrEqual(1_500);
    expect(attemptedLengths[0]).toBe(8_000);
    expect(attemptedLengths.some((length) => length <= 1_500)).toBe(true);
    expect(embeddingCreate.mock.calls.length).toBeGreaterThan(2);
  });
});
