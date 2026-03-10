import {
  PHOENIX_EVAL_ATTRIBUTE_KEYS,
  PHOENIX_EVAL_SPAN_TYPE,
  buildPhoenixEvalSchemaContextText,
  buildPhoenixEvalSpanAttributes,
  createBasePhoenixEvalRecord,
} from './phoenix-eval';

describe('phoenix eval helpers', () => {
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
          columns: ['partnerId', 'id'],
          columnTypes: {},
        },
        {
          tableFqn: 'spider_meta.child',
          schemaName: 'spider_meta',
          tableName: 'child',
          description: 'Child rows.',
          columns: ['parent_seq', 'parent_id'],
          columnTypes: {},
        },
      ],
    });

    expect(contextText).toBe([
      'Selected schema summaries:',
      '- academic: Academic publication graph.',
      '- spider_meta: Spider benchmark metadata.',
      'Selected tables:',
      '- public.customer: Customer rows. Columns: id, "partnerId"',
      '- spider_meta.child: Child rows. Columns: parent_id, parent_seq',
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
      'Report title: Join report\nUser question: Show joined rows',
      'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.\nSelected tables:\n- spider_meta.child: Child rows. Columns: parent_id',
    );

    expect(
      buildPhoenixEvalSpanAttributes({
        ...record,
        rawSql: 'SELECT 1',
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
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.requestText]:
        'Report title: Join report\nUser question: Show joined rows',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.schemaContextText]:
        'Selected schema summaries:\n- spider_meta: Spider benchmark metadata.\nSelected tables:\n- spider_meta.child: Child rows. Columns: parent_id',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.rawSql]: 'SELECT 1',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.summary]: 'Health check query.',
      [PHOENIX_EVAL_ATTRIBUTE_KEYS.success]: true,
    });
  });
});
