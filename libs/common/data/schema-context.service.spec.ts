import { SummaryCatalog } from '@common/types';

import { SchemaContextService } from './schema-context.service';

describe('SchemaContextService', () => {
  const rawTables = [
    {
      tableFqn: 'spider_meta.train_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'train_gold_pairs',
      description: '',
      columns: ['id', 'db_id', 'sql_query'],
      columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
    },
    {
      tableFqn: 'spider_meta.dev_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'dev_gold_pairs',
      description: '',
      columns: ['id', 'db_id', 'sql_query'],
      columnTypes: { id: 'integer', db_id: 'text', sql_query: 'text' },
    },
    {
      tableFqn: 'academic.author',
      schemaName: 'academic',
      tableName: 'author',
      description: '',
      columns: ['aid', 'name'],
      columnTypes: { aid: 'integer', name: 'text' },
    },
    {
      tableFqn: 'world.country',
      schemaName: 'world',
      tableName: 'country',
      description: '',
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
      constraintName: 'train_to_country_fk',
      fromTableFqn: 'spider_meta.train_gold_pairs',
      fromColumns: ['db_id'],
      toTableFqn: 'world.country',
      toColumns: ['code'],
    },
  ];

  const baseCatalog: SummaryCatalog = {
    schemas: {
      spider_meta: 'Spider benchmark metadata and split-specific NL to SQL examples.',
      academic: 'Academic publication graph.',
      world: 'Reference countries and geographies.',
    },
    tables: {
      'spider_meta.train_gold_pairs': 'Train SQL gold pairs.',
      'spider_meta.dev_gold_pairs': 'Dev SQL gold pairs.',
      'academic.author': 'Author details.',
      'world.country': 'Country details.',
    },
    businessKeyJoins: [
      {
        fromTableFqn: 'academic.author',
        fromColumns: ['name'],
        toTableFqn: 'world.country',
        toColumns: ['name'],
        description: 'Curated author-to-country business-key join.',
      },
    ],
  };

  function createService(overrides?: {
    postgresQuery?: jest.Mock;
    embeddingCreate?: jest.Mock;
    bootstrapMode?: 'manual' | 'startup';
    catalog?: SummaryCatalog;
    catalogError?: Error;
  }) {
    const envService = {
      config: {
        OPENAI_API_KEY: 'test-key',
        OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
        PGVECTOR_TOP_K: 2,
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

    const schemaGraph = {
      tables: rawTables,
      primaryKeys,
      foreignKeys,
      uniqueKeys: [],
      checkConstraints: [],
      exclusionConstraints: [],
      columnRules: [],
      schemaSummaries: [],
    };
    const tableCatalogService = {
      getAllowedSchemaGraph: jest.fn().mockResolvedValue(schemaGraph),
      getAllowedTables: jest.fn().mockResolvedValue(rawTables),
    };
    const summaryCatalogService = overrides?.catalogError
      ? {
          getValidatedCatalog: jest.fn().mockImplementation(() => {
            throw overrides.catalogError;
          }),
        }
      : {
          getValidatedCatalog: jest
            .fn()
            .mockReturnValue(overrides?.catalog ?? baseCatalog),
        };

    const service = new SchemaContextService(
      envService as never,
      postgresService as never,
      tableCatalogService as never,
      summaryCatalogService as never,
    );

    const embeddingCreate =
      overrides?.embeddingCreate ??
      jest
        .fn()
        .mockResolvedValue({ data: [{ embedding: [0.1, 0.2, 0.3] }] });

    (service as any).openai = {
      embeddings: {
        create: embeddingCreate,
      },
    };

    return {
      service,
      postgresQuery,
      embeddingCreate,
      tableCatalogService,
      summaryCatalogService,
    };
  }

  it('applies curated descriptions and uses hybrid retrieval to select tables', async () => {
    const postgresQuery = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('FROM public.report_context_embeddings') && sql.includes('GROUP BY item_type')) {
        return Promise.resolve({
          rows: [
            { item_type: 'schema', item_count: '3' },
            { item_type: 'table', item_count: '4' },
          ],
        });
      }

      if (sql.includes("WHERE item_type = 'schema'")) {
        return Promise.resolve({
          rows: [
            { item_key: 'spider_meta', schema_name: 'spider_meta' },
            { item_key: 'academic', schema_name: 'academic' },
          ],
        });
      }

      if (sql.includes("WHERE item_type = 'table'")) {
        return Promise.resolve({
          rows: [
            {
              item_key: 'spider_meta.train_gold_pairs',
              schema_name: 'spider_meta',
            },
            { item_key: 'academic.author', schema_name: 'academic' },
          ],
        });
      }

      return Promise.resolve({ rows: [] });
    });

    const { service, embeddingCreate } = createService({ postgresQuery });
    const context = await service.getContextForPrompt('show gold pairs and authors', {
      level: 'complex',
      matchedCueIds: ['join_relation'],
    });

    expect(embeddingCreate).toHaveBeenCalledTimes(1);
    expect(context.tables.map((table) => table.tableFqn)).toEqual([
      'spider_meta.train_gold_pairs',
      'academic.author',
    ]);
    expect(context.tables.map((table) => table.description)).toEqual([
      'Train SQL gold pairs.',
      'Author details.',
    ]);
    expect(context.schemaSummaries).toEqual([
      {
        schemaName: 'academic',
        summary: 'Academic publication graph.',
      },
      {
        schemaName: 'spider_meta',
        summary: 'Spider benchmark metadata and split-specific NL to SQL examples.',
      },
    ]);
    expect(context.joinOptions).toEqual([]);
  });

  it('falls back to the full allowed graph when context embeddings are unavailable', async () => {
    const postgresQuery = jest.fn().mockResolvedValue({
      rows: [{ item_type: 'schema', item_count: '3' }],
    });

    const { service, embeddingCreate } = createService({ postgresQuery });
    const context = await service.getContextForPrompt('show all metadata');

    expect(embeddingCreate).not.toHaveBeenCalled();
    expect(context.tables.map((table) => table.tableFqn)).toEqual(
      rawTables.map((table) => table.tableFqn),
    );
    expect(context.schemaSummaries).toEqual([
      {
        schemaName: 'academic',
        summary: 'Academic publication graph.',
      },
      {
        schemaName: 'spider_meta',
        summary: 'Spider benchmark metadata and split-specific NL to SQL examples.',
      },
      {
        schemaName: 'world',
        summary: 'Reference countries and geographies.',
      },
    ]);
    expect(context.joinOptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'foreign_key',
          fromTableFqn: 'spider_meta.train_gold_pairs',
          toTableFqn: 'world.country',
        }),
        expect.objectContaining({
          source: 'business_key',
          fromTableFqn: 'academic.author',
          toTableFqn: 'world.country',
        }),
      ]),
    );
  });

  it('builds unified join options from foreign-key and curated business-key metadata', async () => {
    const { service } = createService();

    const graph = await service.getAllowedSchemaGraph();

    expect(graph.joinOptions).toEqual([
      expect.objectContaining({
        source: 'business_key',
        fromTableFqn: 'academic.author',
        fromColumns: ['name'],
        toTableFqn: 'world.country',
        toColumns: ['name'],
      }),
      expect.objectContaining({
        source: 'foreign_key',
        fromTableFqn: 'spider_meta.train_gold_pairs',
        fromColumns: ['db_id'],
        toTableFqn: 'world.country',
        toColumns: ['code'],
      }),
    ]);
  });

  it('uses profile-aware retrieval width when selecting schemas and tables', async () => {
    const postgresQuery = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('FROM public.report_context_embeddings') && sql.includes('GROUP BY item_type')) {
        return Promise.resolve({
          rows: [
            { item_type: 'schema', item_count: '3' },
            { item_type: 'table', item_count: '4' },
          ],
        });
      }

      if (sql.includes("WHERE item_type = 'schema'")) {
        return Promise.resolve({
          rows: [
            { item_key: 'spider_meta', schema_name: 'spider_meta' },
            { item_key: 'academic', schema_name: 'academic' },
            { item_key: 'world', schema_name: 'world' },
          ],
        });
      }

      if (sql.includes("WHERE item_type = 'table'")) {
        return Promise.resolve({
          rows: [
            {
              item_key: 'spider_meta.train_gold_pairs',
              schema_name: 'spider_meta',
            },
            { item_key: 'academic.author', schema_name: 'academic' },
            { item_key: 'world.country', schema_name: 'world' },
          ],
        });
      }

      return Promise.resolve({ rows: [] });
    });

    const { service } = createService({ postgresQuery });

    const simpleContext = await service.getContextForPrompt('show gold pairs', {
      level: 'simple',
      matchedCueIds: [],
    });
    const complexContext = await service.getContextForPrompt('show gold pairs and authors', {
      level: 'complex',
      matchedCueIds: ['join_relation'],
    });

    expect(simpleContext.tables.map((table) => table.tableFqn)).toEqual([
      'spider_meta.train_gold_pairs',
    ]);
    expect(complexContext.tables.map((table) => table.tableFqn)).toEqual([
      'spider_meta.train_gold_pairs',
      'academic.author',
    ]);
  });

  it('fails fast when the curated catalog does not validate against the allowed graph', async () => {
    const { service } = createService({
      catalogError: new Error('Summary catalog coverage mismatch: missing table descriptions.'),
    });

    await expect(service.getAllowedSchemaGraph()).rejects.toThrow(
      'Summary catalog coverage mismatch',
    );
  });

  it('rebuilds schema and table embeddings into the combined embedding store', async () => {
    const postgresQuery = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('SELECT item_type, item_key, metadata_hash')) {
        return Promise.resolve({ rows: [] });
      }

      return Promise.resolve({ rows: [] });
    });
    const embeddingCreate = jest.fn().mockResolvedValue({
      data: [
        { embedding: [0.1, 0.2, 0.3] },
        { embedding: [0.4, 0.5, 0.6] },
        { embedding: [0.7, 0.8, 0.9] },
        { embedding: [0.11, 0.12, 0.13] },
        { embedding: [0.14, 0.15, 0.16] },
        { embedding: [0.17, 0.18, 0.19] },
        { embedding: [0.21, 0.22, 0.23] },
      ],
    });

    const { service } = createService({ postgresQuery, embeddingCreate });

    await service.refreshSchemaEmbeddings();

    const insertCalls = postgresQuery.mock.calls.filter(([sql]) =>
      (sql as string).includes('INSERT INTO public.report_context_embeddings'),
    );
    expect(insertCalls).toHaveLength(7);
    expect(
      postgresQuery.mock.calls.some(([sql]) =>
        (sql as string).includes('CREATE TABLE IF NOT EXISTS public.report_context_embeddings'),
      ),
    ).toBe(true);
    expect(
      postgresQuery.mock.calls.some(([sql]) =>
        (sql as string).includes('DELETE FROM public.report_context_embeddings'),
      ),
    ).toBe(true);
    expect(embeddingCreate).toHaveBeenCalledTimes(1);
  });
});
