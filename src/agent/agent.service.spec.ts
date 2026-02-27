import { AgentService } from './agent.service';

describe('AgentService', () => {
  it('includes structured relationships and join guidance in the system prompt', async () => {
    const envService = {
      config: {
        OPENAI_API_KEY: 'test-key',
        OPENAI_MODEL: 'gpt-4.1-mini',
      },
    };

    const service = new AgentService(envService as never);
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              sql: 'SELECT 1',
              summary: 'Health check query.',
            }),
          },
        },
      ],
    });

    (service as any).openai = {
      chat: {
        completions: {
          create,
        },
      },
    };

    const result = await service.generateSql({
      prompt: 'Show child rows joined with parent rows',
      title: 'Join report',
      availableTables: [
        {
          tableFqn: 'spider_meta.child',
          schemaName: 'spider_meta',
          tableName: 'child',
          description: 'Child table.',
          columns: ['parent_id', 'parent_seq'],
        },
        {
          tableFqn: 'spider_meta.parent',
          schemaName: 'spider_meta',
          tableName: 'parent',
          description: 'Parent table.',
          columns: ['id', 'seq'],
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
    });

    expect(result).toEqual({
      sql: 'SELECT 1',
      summary: 'Health check query.',
    });

    const payload = create.mock.calls[0][0];
    const systemPrompt = payload.messages[0].content as string;
    expect(systemPrompt).toContain(
      'When joins are required, prefer joins that follow the provided foreign-key to primary-key mappings.',
    );
    expect(systemPrompt).toContain('Structured relationships (machine-readable):');
    expect(systemPrompt).toContain('"primaryKeys"');
    expect(systemPrompt).toContain('"foreignKeys"');
    expect(systemPrompt).toContain('"constraintName": "child_parent_fk"');
  });
});
