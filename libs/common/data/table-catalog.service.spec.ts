import { TableCatalogService } from './table-catalog.service';

describe('TableCatalogService', () => {
  it('loads schema graph from metadata and caches results', async () => {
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
            },
            {
              table_schema: 'academic',
              table_name: 'author',
              column_name: 'name',
              data_type: 'text',
              udt_name: 'text',
            },
            {
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'book_id',
              data_type: 'integer',
              udt_name: 'int4',
            },
            {
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'author_id',
              data_type: 'integer',
              udt_name: 'int4',
            },
          ],
        });
      }

      if (sql.includes("con.contype = 'p'")) {
        return Promise.resolve({
          rows: [
            {
              constraint_name: 'author_pkey',
              table_schema: 'academic',
              table_name: 'author',
              column_name: 'aid',
              column_position: 1,
            },
            {
              constraint_name: 'book_pkey',
              table_schema: 'academic',
              table_name: 'book',
              column_name: 'book_id',
              column_position: 1,
            },
          ],
        });
      }

      if (sql.includes("con.contype = 'f'")) {
        return Promise.resolve({
          rows: [
            {
              constraint_name: 'book_author_fk',
              from_table_schema: 'academic',
              from_table_name: 'book',
              from_column_name: 'author_id',
              to_table_schema: 'academic',
              to_table_name: 'author',
              to_column_name: 'aid',
              column_position: 1,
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

    expect(query).toHaveBeenCalledTimes(3);
    expect(second).toEqual(first);
    expect(tables).toEqual(first.tables);
    expect(first.tables).toHaveLength(2);
    expect(first.tables[0]).toMatchObject({
      tableFqn: 'academic.author',
      schemaName: 'academic',
      tableName: 'author',
      columns: ['aid', 'name'],
    });
    expect(first.tables[1]).toMatchObject({
      tableFqn: 'academic.book',
      schemaName: 'academic',
      tableName: 'book',
      columns: ['book_id', 'author_id'],
    });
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
            },
            {
              table_schema: 'spider_meta',
              table_name: 'parent',
              column_name: 'seq',
              data_type: 'integer',
              udt_name: 'int4',
            },
            {
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_id',
              data_type: 'integer',
              udt_name: 'int4',
            },
            {
              table_schema: 'spider_meta',
              table_name: 'child',
              column_name: 'parent_seq',
              data_type: 'integer',
              udt_name: 'int4',
            },
          ],
        });
      }

      if (sql.includes("con.contype = 'p'")) {
        return Promise.resolve({
          rows: [
            {
              constraint_name: 'parent_pkey',
              table_schema: 'spider_meta',
              table_name: 'parent',
              column_name: 'id',
              column_position: 1,
            },
            {
              constraint_name: 'parent_pkey',
              table_schema: 'spider_meta',
              table_name: 'parent',
              column_name: 'seq',
              column_position: 2,
            },
          ],
        });
      }

      if (sql.includes("con.contype = 'f'")) {
        return Promise.resolve({
          rows: [
            {
              constraint_name: 'child_parent_fk',
              from_table_schema: 'spider_meta',
              from_table_name: 'child',
              from_column_name: 'parent_id',
              to_table_schema: 'spider_meta',
              to_table_name: 'parent',
              to_column_name: 'id',
              column_position: 1,
            },
            {
              constraint_name: 'child_parent_fk',
              from_table_schema: 'spider_meta',
              from_table_name: 'child',
              from_column_name: 'parent_seq',
              to_table_schema: 'spider_meta',
              to_table_name: 'parent',
              to_column_name: 'seq',
              column_position: 2,
            },
            {
              constraint_name: 'child_external_fk',
              from_table_schema: 'spider_meta',
              from_table_name: 'child',
              from_column_name: 'parent_id',
              to_table_schema: 'world',
              to_table_name: 'country',
              to_column_name: 'code',
              column_position: 1,
            },
            {
              constraint_name: 'child_external_fk',
              from_table_schema: 'spider_meta',
              from_table_name: 'child',
              from_column_name: 'parent_seq',
              to_table_schema: 'world',
              to_table_name: 'country',
              to_column_name: 'region',
              column_position: 2,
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
    expect(query).toHaveBeenCalledWith(expect.stringContaining("con.contype = 'p'"), [
      false,
      ['spider_meta'],
    ]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("con.contype = 'f'"), [
      false,
      ['spider_meta'],
    ]);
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
  });
});
