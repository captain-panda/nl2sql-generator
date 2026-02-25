import { SchemaContextService } from './schema-context.service';

describe('SchemaContextService', () => {
  const tables = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'train_gold_pairs',
      description: 'Train SQL gold pairs.',
      columns: ['id', 'db_id', 'sql_query'],
    },
    {
      tableFqn: 'spider_meta.dev_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'dev_gold_pairs',
      description: 'Dev SQL gold pairs.',
      columns: ['id', 'db_id', 'sql_query'],
    },
    {
      tableFqn: 'academic.author',
      schemaName: 'academic',
      tableName: 'author',
      description: 'Author details.',
      columns: ['aid', 'name'],
    },
    {
      tableFqn: 'world.country',
      schemaName: 'world',
      tableName: 'country',
      description: 'Country details.',
      columns: ['code', 'name'],
    },
  ];

  function createService(overrides?: {
    postgresQuery?: jest.Mock;
    embeddingCreate?: jest.Mock;
    bootstrapMode?: 'manual' | 'startup';
  }) {
    const envService = {
      config: {
        OPENAI_API_KEY: 'test-key',
        OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
        PGVECTOR_TOP_K: 8,
      },
      schemaEmbeddingBootstrapMode: overrides?.bootstrapMode ?? 'manual',
    };

    const postgresQuery =
      overrides?.postgresQuery ??
      jest.fn().mockResolvedValue({
        rows: [],
      });
    const postgresService = {
      query: postgresQuery,
    };

    const tableCatalogService = {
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

  it('returns all tables from top-2 selected schemas when schema embeddings are available', async () => {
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
    const scopedTables = await service.getTablesForPrompt('top train gold queries');

    expect(embeddingCreate).toHaveBeenCalledTimes(1);
    expect(postgresQuery).toHaveBeenCalledWith(
      expect.stringContaining('SELECT 1 AS available FROM public.report_schema_embeddings'),
    );
    expect(postgresQuery).toHaveBeenCalledWith(
      expect.stringContaining('FROM public.report_schema_embeddings'),
      [expect.arrayContaining(['academic', 'spider_meta', 'world']), expect.any(String), 8, expect.any(String)],
    );
    expect(scopedTables.map((table) => table.tableFqn)).toEqual([
      'spider_meta.train_gold_pairs',
      'spider_meta.dev_gold_pairs',
      'academic.author',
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

    const scopedTables = await service.getTablesForPrompt(
      'show train gold sql query by db',
    );

    expect(scopedTables).toHaveLength(4);
    expect(scopedTables.map((table) => table.tableFqn)).toEqual(
      expect.arrayContaining([
        'spider_meta.train_gold_pairs',
        'spider_meta.dev_gold_pairs',
        'academic.author',
        'world.country',
      ]),
    );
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

    const scopedTables = await service.getTablesForPrompt('show author records');

    expect(scopedTables).toHaveLength(4);
    expect(embeddingCreate).not.toHaveBeenCalled();
  });

  it('returns all schemas when prompt is empty', async () => {
    const { service, postgresQuery, embeddingCreate } = createService();
    const scopedTables = await service.getTablesForPrompt('');

    expect(scopedTables).toHaveLength(4);
    expect(embeddingCreate).not.toHaveBeenCalled();
    expect(postgresQuery).not.toHaveBeenCalled();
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
});
