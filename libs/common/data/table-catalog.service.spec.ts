import { TableCatalogService } from './table-catalog.service';

describe('TableCatalogService', () => {
  it('loads tables from all schemas when wildcard is configured and caches results', async () => {
    const envService = {
      allowedReportTableSchemas: ['*'],
    };

    const query = jest.fn().mockResolvedValue({
      rows: [
        {
          table_schema: 'spider_meta',
          table_name: 'train_gold_pairs',
          column_name: 'id',
          data_type: 'integer',
          udt_name: 'int4',
        },
        {
          table_schema: 'spider_meta',
          table_name: 'train_gold_pairs',
          column_name: 'sql_query',
          data_type: 'text',
          udt_name: 'text',
        },
        {
          table_schema: 'academic',
          table_name: 'author',
          column_name: 'aid',
          data_type: 'integer',
          udt_name: 'int4',
        },
      ],
    });

    const service = new TableCatalogService(
      envService as never,
      { query } as never,
    );

    const first = await service.getAllowedTables();
    const second = await service.getAllowedTables();

    expect(query).toHaveBeenCalledTimes(1);
    expect(first).toHaveLength(2);
    expect(second).toEqual(first);
    expect(first[0]).toMatchObject({
      tableFqn: 'academic.author',
      schemaName: 'academic',
      tableName: 'author',
      columns: ['aid'],
    });
    expect(first[1]).toMatchObject({
      tableFqn: 'spider_meta.train_gold_pairs',
      schemaName: 'spider_meta',
      tableName: 'train_gold_pairs',
      columns: ['id', 'sql_query'],
    });
  });

  it('applies configured schema filter when wildcard is not used', async () => {
    const envService = {
      allowedReportTableSchemas: ['spider_meta'],
    };

    const query = jest.fn().mockResolvedValue({
      rows: [
        {
          table_schema: 'spider_meta',
          table_name: 'dev_gold_pairs',
          column_name: 'id',
          data_type: 'integer',
          udt_name: 'int4',
        },
      ],
    });

    const service = new TableCatalogService(
      envService as never,
      { query } as never,
    );

    const tables = await service.getAllowedTables({ forceRefresh: true });

    expect(query).toHaveBeenCalledWith(expect.stringContaining('t.table_schema = ANY'), [
      ['spider_meta'],
    ]);
    expect(tables).toEqual([
      {
        tableFqn: 'spider_meta.dev_gold_pairs',
        schemaName: 'spider_meta',
        tableName: 'dev_gold_pairs',
        description:
          'Table spider_meta.dev_gold_pairs with columns: id:integer.',
        columns: ['id'],
      },
    ]);
  });
});
