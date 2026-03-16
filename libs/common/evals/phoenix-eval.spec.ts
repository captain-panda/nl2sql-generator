import {
  PHOENIX_EVAL_ATTRIBUTE_KEYS,
  PHOENIX_EVAL_SPAN_TYPE,
  buildPhoenixEvalRequestText,
  buildPhoenixEvalSchemaContextText,
  buildPhoenixEvalSpanAttributes,
  createBasePhoenixEvalRecord,
} from './phoenix-eval';

describe('phoenix eval helpers', () => {
  it('builds request text from only the user question', () => {
    expect(buildPhoenixEvalRequestText('Show joined rows')).toBe('Show joined rows');
  });

  it('builds stable schema context text without machine-readable constraint json', () => {
    const contextText = buildPhoenixEvalSchemaContextText({
      schemaSummaries: [
        {
          schemaName: 'spider_meta',
          summary: 'Spider benchmark metadata.',
        },
        {
          schemaName: 'academic',
          summary: 'Academic publication graph.',
        },
      ],
      availableTables: [
        {
          tableFqn: 'public.customer',
          schemaName: 'public',
          tableName: 'customer',
          description: 'Customer rows.',
          columns: ['partnerId', 'id', 'status'],
          columnTypes: {
            partnerId: 'uuid',
            id: 'integer',
            status: 'text',
          },
          categoricalValueHints: {
            status: ['INACTIVE', 'ACTIVE'],
          },
        },
        {
          tableFqn: 'spider_meta.child',
          schemaName: 'spider_meta',
          tableName: 'child',
          description: 'Child rows.',
          columns: ['parent_seq', 'parent_id'],
          columnTypes: {
            parent_seq: 'integer',
            parent_id: 'integer',
          },
        },
      ],
    });

    expect(contextText).toBe([
      'Selected schema summaries:',
      '- academic: Academic publication graph.',
      '- spider_meta: Spider benchmark metadata.',
      'Selected tables:',
      '- public.customer',
      '  Description: Customer rows.',
      '  Columns: id: integer, "partnerId": uuid, status: text',
      '  Categorical value hints: status=[ACTIVE | INACTIVE]',
      '- spider_meta.child',
      '  Description: Child rows.',
      '  Columns: parent_id: integer, parent_seq: integer',
    ].join('\n'));
    expect(contextText).not.toContain('primaryKeys');
    expect(contextText).not.toContain('constraintName');
  });

  it('builds span attributes for Phoenix evaluation payloads', () => {
    const record = createBasePhoenixEvalRecord(
      {
        promptVersion: 'agent_sql_v1',
        model: 'gpt-4.1-mini',
        gitSha: 'abc123',
      },
      'Show joined rows',
      'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.\nSelected tables:\n- spider_meta.child\n  Description: Child rows.\n  Columns: parent_id: integer',
      {
        reportTitle: 'Join report',
        selectedSchemas: ['spider_meta'],
        selectedTableCount: 1,
      },
    );

    expect(
      buildPhoenixEvalSpanAttributes({
        ...record,
        rawSql: 'SELECT 1',
        normalizedSql: 'SELECT 1;',
        summary: 'Health check query.',
        success: true,
      }),
    ).toEqual({
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.spanType]: PHOENIX_EVAL_SPAN_TYPE,
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.app]: 'nl2sql-report-generator',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.route]: 'v1_reports',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.promptVersion]: 'agent_sql_v1',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.gitSha]: 'abc123',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.model]: 'gpt-4.1-mini',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.reportTitle]: 'Join report',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.selectedSchemas]: 'spider_meta',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.selectedTableCount]: 1,
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.requestText]: 'Show joined rows',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.schemaContextText]:
        'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.\nSelected tables:\n- spider_meta.child\n  Description: Child rows.\n  Columns: parent_id: integer',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]: 'SELECT 1',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.normalizedSql]: 'SELECT 1;',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.summary]: 'Health check query.',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.success]: true,
    });
  });
});
