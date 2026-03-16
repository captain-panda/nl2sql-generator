import { TableCatalogService } from './table-catalog.service';

describe('TableCatalogService', () => {
  it('excludes internal embedding tables from the allowed graph used by setup and refresh flows', async () => {
    const envService = {
      allowedReportTableSchemas: ['public'],
    };

    const query = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('FROM information_schema.tables AS t')) {
        return Promise.resolve({
          rows: [
            {
              table_schema: 'public',
              table_name: 'report_context_embeddings',
              column_name: 'item_key',
              data_type: 'text',
              udt_name: 'text',
              is_nullable: 'NO',
              column_default: null,
            },
            {
              table_schema: 'public',
              table_name: 'report_schema_embeddings',
              column_name: 'schema_name',
              data_type: 'text',
              udt_name: 'text',
              is_nullable: 'NO',
              column_default: null,
            },
            {
              table_schema: 'public',
              table_name: 'customer',
              column_name: 'id',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: null,
            },
          ],
        });
      }

      if (sql.includes("con.contype IN ('p', 'f', 'u', 'c', 'x')")) {
        return Promise.resolve({ rows: [] });
      }

      return Promise.resolve({ rows: [] });
    });

    const service = new TableCatalogService(envService as never, { query } as never);
    const graph = await service.getAllowedSchemaGraph({ forceRefresh: true });

    expect(graph.tables).toEqual([
      {
        tableFqn: 'public.customer',
        schemaName: 'public',
        tableName: 'customer',
        description: '',
        columns: ['id'],
        columnTypes: { id: 'integer' },
      },
    ]);
  });

  it('loads full schema graph from metadata and caches results', async () => {
    const envService = {
      allowedReportTableSchemas: ['*'],
    };

    const query = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('FROM information_schema.tables AS t')) {
        return Promise.resolve({
          rows: [
            {
              table_schema: 'academic',
              table_name: 'author',
              column_name: 'aid',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: "nextval('academic.author_aid_seq'::regclass)",
            },
            {
              table_schema: 'academic',
              table_name: 'author',
              column_name: 'name',
              data_type: 'text',
              udt_name: 'text',
              is_nullable: 'YES',
              column_default: null,
            },
            {
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'book_id',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: "nextval('academic.book_book_id_seq'::regclass)",
            },
            {
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'author_id',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: null,
            },
            {
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'price',
              data_type: 'numeric',
              udt_name: 'numeric',
              is_nullable: 'YES',
              column_default: '0',
            },
          ],
        });
      }

      if (sql.includes("con.contype IN ('p', 'f', 'u', 'c', 'x')")) {
        return Promise.resolve({
          rows: [
            {
              constraint_type: 'p',
              constraint_name: 'author_pkey',
              table_schema: 'academic',
              table_name: 'author',
              column_name: 'aid',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'PRIMARY KEY (aid)',
            },
            {
              constraint_type: 'p',
              constraint_name: 'book_pkey',
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'book_id',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'PRIMARY KEY (book_id)',
            },
            {
              constraint_type: 'f',
              constraint_name: 'book_author_fk',
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'author_id',
              column_position: 1,
              ref_table_schema: 'academic',
              ref_table_name: 'author',
              ref_column_name: 'aid',
              constraint_definition: 'FOREIGN KEY (author_id) REFERENCES academic.author(aid)',
            },
            {
              constraint_type: 'u',
              constraint_name: 'author_name_key',
              table_schema: 'academic',
              table_name: 'author',
              column_name: 'name',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'UNIQUE (name)',
            },
            {
              constraint_type: 'u',
              constraint_name: 'book_author_price_key',
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'author_id',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'UNIQUE (author_id, price)',
            },
            {
              constraint_type: 'u',
              constraint_name: 'book_author_price_key',
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'price',
              column_position: 2,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'UNIQUE (author_id, price)',
            },
            {
              constraint_type: 'c',
              constraint_name: 'author_name_check',
              table_schema: 'academic',
              table_name: 'author',
              column_name: 'name',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: `CHECK (name <> ''::text)`,
            },
            {
              constraint_type: 'c',
              constraint_name: 'book_price_check',
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'price',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'CHECK (price >= 0::numeric)',
            },
            {
              constraint_type: 'x',
              constraint_name: 'book_excl',
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'author_id',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'EXCLUDE USING gist (author_id WITH =)',
            },
          ],
        });
      }

      return Promise.resolve({ rows: [] });
    });

    const service = new TableCatalogService(envService as never, { query } as never);

    const first = await service.getAllowedSchemaGraph();
    const second = await service.getAllowedSchemaGraph();
    const tables = await service.getAllowedTables();

    expect(query).toHaveBeenCalledTimes(2);
    expect(second).toEqual(first);
    expect(tables).toEqual(first.tables);

    expect(first.tables).toEqual([
      {
        tableFqn: 'academic.author',
        schemaName: 'academic',
        tableName: 'author',
        description: '',
        columns: ['aid', 'name'],
        columnTypes: { aid: 'integer', name: 'text' },
      },
      {
        tableFqn: 'academic.book',
        schemaName: 'academic',
        tableName: 'book',
        description: '',
        columns: ['book_id', 'author_id', 'price'],
        columnTypes: { book_id: 'integer', author_id: 'integer', price: 'numeric' },
      },
    ]);

    expect(first.primaryKeys).toEqual([
      {
        tableFqn: 'academic.author',
        constraintName: 'author_pkey',
        columns: ['aid'],
      },
      {
        tableFqn: 'academic.book',
        constraintName: 'book_pkey',
        columns: ['book_id'],
      },
    ]);
    expect(first.foreignKeys).toEqual([
      {
        constraintName: 'book_author_fk',
        fromTableFqn: 'academic.book',
        fromColumns: ['author_id'],
        toTableFqn: 'academic.author',
        toColumns: ['aid'],
      },
    ]);
    expect(first.uniqueKeys).toEqual([
      {
        tableFqn: 'academic.author',
        constraintName: 'author_name_key',
        columns: ['name'],
      },
      {
        tableFqn: 'academic.book',
        constraintName: 'book_author_price_key',
        columns: ['author_id', 'price'],
      },
    ]);
    expect(first.checkConstraints).toEqual([
      {
        tableFqn: 'academic.author',
        constraintName: 'author_name_check',
        columns: ['name'],
        expression: `CHECK (name <> ''::text)`,
      },
      {
        tableFqn: 'academic.book',
        constraintName: 'book_price_check',
        columns: ['price'],
        expression: 'CHECK (price >= 0::numeric)',
      },
    ]);
    expect(first.exclusionConstraints).toEqual([
      {
        tableFqn: 'academic.book',
        constraintName: 'book_excl',
        columns: ['author_id'],
        definition: 'EXCLUDE USING gist (author_id WITH =)',
      },
    ]);
    expect(first.columnRules).toEqual([
      {
        tableFqn: 'academic.author',
        columnName: 'aid',
        ruleType: 'DEFAULT',
        expression: "nextval('academic.author_aid_seq'::regclass)",
      },
      {
        tableFqn: 'academic.author',
        columnName: 'aid',
        ruleType: 'NOT_NULL',
      },
      {
        tableFqn: 'academic.book',
        columnName: 'author_id',
        ruleType: 'NOT_NULL',
      },
      {
        tableFqn: 'academic.book',
        columnName: 'book_id',
        ruleType: 'DEFAULT',
        expression: "nextval('academic.book_book_id_seq'::regclass)",
      },
      {
        tableFqn: 'academic.book',
        columnName: 'book_id',
        ruleType: 'NOT_NULL',
      },
      {
        tableFqn: 'academic.book',
        columnName: 'price',
        ruleType: 'DEFAULT',
        expression: '0',
      },
    ]);
  });

  it('preserves mixed-case column names from metadata for prompt and SQL generation context', async () => {
    const envService = {
      allowedReportTableSchemas: ['*'],
    };

    const query = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('FROM information_schema.tables AS t')) {
        return Promise.resolve({
          rows: [
            {
              table_schema: 'public',
              table_name: 'customer',
              column_name: 'id',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: null,
            },
            {
              table_schema: 'public',
              table_name: 'customer',
              column_name: 'partnerId',
              data_type: 'uuid',
              udt_name: 'uuid',
              is_nullable: 'YES',
              column_default: null,
            },
          ],
        });
      }

      if (sql.includes("con.contype IN ('p', 'f', 'u', 'c', 'x')")) {
        return Promise.resolve({ rows: [] });
      }

      return Promise.resolve({ rows: [] });
    });

    const service = new TableCatalogService(envService as never, { query } as never);
    const graph = await service.getAllowedSchemaGraph();

    expect(graph.tables).toEqual([
      {
        tableFqn: 'public.customer',
        schemaName: 'public',
        tableName: 'customer',
        description: '',
        columns: ['id', 'partnerId'],
        columnTypes: { id: 'integer', partnerId: 'uuid' },
      },
    ]);
  });

  it('applies schema filter, preserves composite key order, and filters out foreign keys outside discovered tables', async () => {
    const envService = {
      allowedReportTableSchemas: ['spider_meta'],
    };

    const query = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('FROM information_schema.tables AS t')) {
        return Promise.resolve({
          rows: [
            {
              table_schema: 'spider_meta',
              table_name: 'parent',
              column_name: 'id',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: null,
            },
            {
              table_schema: 'spider_meta',
              table_name: 'parent',
              column_name: 'seq',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: null,
            },
            {
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_id',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: null,
            },
            {
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_seq',
              data_type: 'integer',
              udt_name: 'int4',
              is_nullable: 'NO',
              column_default: null,
            },
          ],
        });
      }

      if (sql.includes("con.contype IN ('p', 'f', 'u', 'c', 'x')")) {
        return Promise.resolve({
          rows: [
            {
              constraint_type: 'p',
              constraint_name: 'parent_pkey',
              table_schema: 'spider_meta',
              table_name: 'parent',
              column_name: 'id',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'PRIMARY KEY (id, seq)',
            },
            {
              constraint_type: 'p',
              constraint_name: 'parent_pkey',
              table_schema: 'spider_meta',
              table_name: 'parent',
              column_name: 'seq',
              column_position: 2,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'PRIMARY KEY (id, seq)',
            },
            {
              constraint_type: 'f',
              constraint_name: 'child_parent_fk',
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_id',
              column_position: 1,
              ref_table_schema: 'spider_meta',
              ref_table_name: 'parent',
              ref_column_name: 'id',
              constraint_definition:
                'FOREIGN KEY (parent_id, parent_seq) REFERENCES spider_meta.parent(id, seq)',
            },
            {
              constraint_type: 'f',
              constraint_name: 'child_parent_fk',
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_seq',
              column_position: 2,
              ref_table_schema: 'spider_meta',
              ref_table_name: 'parent',
              ref_column_name: 'seq',
              constraint_definition:
                'FOREIGN KEY (parent_id, parent_seq) REFERENCES spider_meta.parent(id, seq)',
            },
            {
              constraint_type: 'f',
              constraint_name: 'child_external_fk',
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_id',
              column_position: 1,
              ref_table_schema: 'world',
              ref_table_name: 'country',
              ref_column_name: 'code',
              constraint_definition:
                'FOREIGN KEY (parent_id, parent_seq) REFERENCES world.country(code, region)',
            },
            {
              constraint_type: 'f',
              constraint_name: 'child_external_fk',
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_seq',
              column_position: 2,
              ref_table_schema: 'world',
              ref_table_name: 'country',
              ref_column_name: 'region',
              constraint_definition:
                'FOREIGN KEY (parent_id, parent_seq) REFERENCES world.country(code, region)',
            },
            {
              constraint_type: 'u',
              constraint_name: 'child_parent_unique',
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_id',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'UNIQUE (parent_id, parent_seq)',
            },
            {
              constraint_type: 'u',
              constraint_name: 'child_parent_unique',
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_seq',
              column_position: 2,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'UNIQUE (parent_id, parent_seq)',
            },
            {
              constraint_type: 'c',
              constraint_name: 'child_parent_check',
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_id',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'CHECK (parent_id > 0)',
            },
            {
              constraint_type: 'x',
              constraint_name: 'child_parent_excl',
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_id',
              column_position: 1,
              ref_table_schema: null,
              ref_table_name: null,
              ref_column_name: null,
              constraint_definition: 'EXCLUDE USING gist (parent_id WITH =)',
            },
          ],
        });
      }

      return Promise.resolve({ rows: [] });
    });

    const service = new TableCatalogService(envService as never, { query } as never);
    const schemaGraph = await service.getAllowedSchemaGraph({ forceRefresh: true });

    expect(query).toHaveBeenCalledWith(expect.stringContaining('t.table_schema = ANY'), [
      ['spider_meta'],
    ]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("con.contype IN ('p', 'f', 'u', 'c', 'x')"),
      [false, ['spider_meta']],
    );

    expect(schemaGraph.primaryKeys).toEqual([
      {
        tableFqn: 'spider_meta.parent',
        constraintName: 'parent_pkey',
        columns: ['id', 'seq'],
      },
    ]);
    expect(schemaGraph.foreignKeys).toEqual([
      {
        constraintName: 'child_parent_fk',
        fromTableFqn: 'spider_meta.child',
        fromColumns: ['parent_id', 'parent_seq'],
        toTableFqn: 'spider_meta.parent',
        toColumns: ['id', 'seq'],
      },
    ]);
    expect(schemaGraph.uniqueKeys).toEqual([
      {
        tableFqn: 'spider_meta.child',
        constraintName: 'child_parent_unique',
        columns: ['parent_id', 'parent_seq'],
      },
    ]);
    expect(schemaGraph.checkConstraints).toEqual([
      {
        tableFqn: 'spider_meta.child',
        constraintName: 'child_parent_check',
        columns: ['parent_id'],
        expression: 'CHECK (parent_id > 0)',
      },
    ]);
    expect(schemaGraph.exclusionConstraints).toEqual([
      {
        tableFqn: 'spider_meta.child',
        constraintName: 'child_parent_excl',
        columns: ['parent_id'],
        definition: 'EXCLUDE USING gist (parent_id WITH =)',
      },
    ]);
    expect(schemaGraph.columnRules).toEqual([
      {
        tableFqn: 'spider_meta.child',
        columnName: 'parent_id',
        ruleType: 'NOT_NULL',
      },
      {
        tableFqn: 'spider_meta.child',
        columnName: 'parent_seq',
        ruleType: 'NOT_NULL',
      },
      {
        tableFqn: 'spider_meta.parent',
        columnName: 'id',
        ruleType: 'NOT_NULL',
      },
      {
        tableFqn: 'spider_meta.parent',
        columnName: 'seq',
        ruleType: 'NOT_NULL',
      },
    ]);
  });

  it('captures categorical value hints from enum metadata and low-cardinality text columns', async () => {
    const envService = {
      allowedReportTableSchemas: ['public'],
    };

    const query = jest.fn().mockImplementation((sql: string) => {
      if (sql.includes('FROM information_schema.tables AS t')) {
        return Promise.resolve({
          rows: [
            {
              table_schema: 'public',
              table_name: 'repayment',
              column_name: 'id',
              data_type: 'uuid',
              udt_name: 'uuid',
              is_nullable: 'NO',
              column_default: null,
            },
            {
              table_schema: 'public',
              table_name: 'repayment',
              column_name: 'status',
              data_type: 'text',
              udt_name: 'text',
              is_nullable: 'YES',
              column_default: null,
            },
            {
              table_schema: 'public',
              table_name: 'repayment',
              column_name: 'collectionType',
              data_type: 'user-defined',
              udt_name: 'repayment_collection_type',
              is_nullable: 'YES',
              column_default: null,
            },
          ],
        });
      }

      if (sql.includes('JOIN pg_enum AS enum')) {
        return Promise.resolve({
          rows: [
            {
              table_schema: 'public',
              table_name: 'repayment',
              column_name: 'collectionType',
              enum_label: 'AUTO_DEBIT',
            },
            {
              table_schema: 'public',
              table_name: 'repayment',
              column_name: 'collectionType',
              enum_label: 'NACH',
            },
          ],
        });
      }

      if (sql.includes('SELECT DISTINCT CAST(status AS text) AS value')) {
        return Promise.resolve({
          rows: [{ value: 'COLLECTION_FAILED' }, { value: 'PRESENTATION_PENDING' }],
        });
      }

      if (sql.includes("con.contype IN ('p', 'f', 'u', 'c', 'x')")) {
        return Promise.resolve({ rows: [] });
      }

      return Promise.resolve({ rows: [] });
    });

    const service = new TableCatalogService(envService as never, { query } as never);
    const schemaGraph = await service.getAllowedSchemaGraph({ forceRefresh: true });

    expect(schemaGraph.tables).toEqual([
      {
        tableFqn: 'public.repayment',
        schemaName: 'public',
        tableName: 'repayment',
        description: '',
        columns: ['id', 'status', 'collectionType'],
        columnTypes: {
          id: 'uuid',
          status: 'text',
          collectionType: 'repayment_collection_type',
        },
        categoricalValueHints: {
          collectionType: ['AUTO_DEBIT', 'NACH'],
          status: ['COLLECTION_FAILED', 'PRESENTATION_PENDING'],
        },
      },
    ]);
  });
});
