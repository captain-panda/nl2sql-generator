import {
  assertMonitoringEvalRunnable,
  buildMonitoringEvalCreateParams,
  buildMonitoringEvalRunParams,
  buildResponseStorageMetadata,
  createMonitoringEvalWindow,
  DEFAULT_WINDOW_HOURS,
  parseWindowHoursArg,
} from './monitoring-eval.util';

describe('monitoring-eval util', () => {
  it('builds response metadata without git sha by default', () => {
    expect(buildResponseStorageMetadata('agent_sql_v1')).toEqual({
      app: 'nl2sql-report-generator',
      route: 'v1_reports',
      prompt_version: 'agent_sql_v1',
    });
  });

  it('includes git sha when present in response metadata', () => {
    expect(buildResponseStorageMetadata('agent_sql_v1', 'abc123')).toEqual({
      app: 'nl2sql-report-generator',
      route: 'v1_reports',
      prompt_version: 'agent_sql_v1',
      git_sha: 'abc123',
    });
  });

  it('builds the monitoring eval definition with logs data source and label grader', () => {
    const payload = buildMonitoringEvalCreateParams();

    expect(payload.data_source_config).toEqual({
      type: 'logs',
      metadata: {
        app: 'nl2sql-report-generator',
        route: 'v1_reports',
      },
    });
    expect(payload.testing_criteria).toHaveLength(1);
    expect(payload.testing_criteria[0]).toMatchObject({
      type: 'label_model',
      name: 'sql_answers_request',
      model: 'gpt-4.1',
      labels: ['pass', 'fail'],
      passing_labels: ['pass'],
    });

    const criterion = payload.testing_criteria[0];
    expect(criterion.type).toBe('label_model');
    if (criterion.type !== 'label_model') {
      throw new Error('Expected monitoring eval grader to be a label_model.');
    }

    expect(criterion.input).toHaveLength(2);
    expect(criterion.input[0]).toMatchObject({
      role: 'system',
    });
    expect(criterion.input[1]).toEqual({
      role: 'user',
      content: [
        'Stored request input (may include scaffolding):',
        '{{item.input}}',
        '',
        'Stored model output (may be JSON with sql and summary):',
        '{{sample.output_text}}',
      ].join('\n'),
    });

    const systemPrompt = criterion.input[0].content;
    expect(typeof systemPrompt).toBe('string');
    if (typeof systemPrompt !== 'string') {
      throw new Error('Expected monitoring eval system prompt to be a string.');
    }
    expect(systemPrompt).toContain(
      'Extract the real business ask from the line beginning "User question:".',
    );
    expect(systemPrompt).toContain(
      'Use the line beginning "Report title:" only as secondary context.',
    );
    expect(systemPrompt).toContain(
      'Ignore wrapper boilerplate such as "Generate SQL and a short summary sentence for the report."',
    );
    expect(systemPrompt).toContain(
      'The model output may be raw SQL or structured JSON containing fields such as "sql" and "summary". Grade only the SQL.',
    );
    expect(systemPrompt).toContain(
      'Return fail if you cannot identify SQL in the model output.',
    );
    expect(systemPrompt).toContain(
      'including filters, joins, grouping grain, aggregation, sorting, and limits.',
    );
    expect(systemPrompt).toContain(
      'wrong aggregation level, wrong join relationship, or invented constraints that were not requested.',
    );
    expect(systemPrompt).toContain(
      'Do not fail for harmless aliasing, formatting, column order, or other stylistic SQL differences that do not change meaning.',
    );
    expect(systemPrompt).toContain(
      'Do not judge execution outcomes, syntax-checking outcomes, or downstream system behavior.',
    );
  });

  it('builds monitoring run params for stored responses filtered by prompt version', () => {
    const payload = buildMonitoringEvalRunParams(
      {
        createdAfter: 100,
        createdBefore: 200,
        windowHours: 24,
      },
      'agent_sql_v2',
    );

    expect(payload.data_source).toEqual({
      type: 'responses',
      source: {
        type: 'responses',
        created_after: 100,
        created_before: 200,
        metadata: {
          app: 'nl2sql-report-generator',
          route: 'v1_reports',
          prompt_version: 'agent_sql_v2',
        },
      },
    });
    expect(payload.metadata).toEqual({
      app: 'nl2sql-report-generator',
      route: 'v1_reports',
      prompt_version: 'agent_sql_v2',
      window_hours: '24',
    });
  });

  it('creates eval windows using unix timestamps', () => {
    expect(createMonitoringEvalWindow(2, 7_200_000)).toEqual({
      createdAfter: 0,
      createdBefore: 7200,
      windowHours: 2,
    });
  });

  it('defaults the monitoring window to 24 hours', () => {
    expect(parseWindowHoursArg([])).toBe(DEFAULT_WINDOW_HOURS);
  });

  it('parses inline and spaced window hour arguments', () => {
    expect(parseWindowHoursArg(['--window-hours=6'])).toBe(6);
    expect(parseWindowHoursArg(['--window-hours', '12'])).toBe(12);
  });

  it('rejects invalid window hour arguments', () => {
    expect(() => parseWindowHoursArg(['--window-hours=0'])).toThrow('--window-hours');
    expect(() => parseWindowHoursArg(['--window-hours', 'abc'])).toThrow(
      '--window-hours',
    );
  });

  it('requires response storage and eval id before running monitoring evals', () => {
    expect(() =>
      assertMonitoringEvalRunnable({
        OPENAI_RESPONSES_STORE: false,
        OPENAI_MONITORING_EVAL_ID: 'eval_123',
      }),
    ).toThrow('OPENAI_RESPONSES_STORE');

    expect(() =>
      assertMonitoringEvalRunnable({
        OPENAI_RESPONSES_STORE: true,
        OPENAI_MONITORING_EVAL_ID: undefined,
      }),
    ).toThrow('OPENAI_MONITORING_EVAL_ID');

    expect(
      assertMonitoringEvalRunnable({
        OPENAI_RESPONSES_STORE: true,
        OPENAI_MONITORING_EVAL_ID: 'eval_123',
      }),
    ).toBe('eval_123');
  });
});
