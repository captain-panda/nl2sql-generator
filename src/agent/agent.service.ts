import { Injectable, Logger } from '@nestjs/common';
import { SpanStatusCode, trace } from '@arizeai/phoenix-otel';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { z } from 'zod';

import { EnvService } from '@common/config/env';
import { ERROR_CODES } from '@common/constants';
import {
  PHOENIX_EVAL_SPAN_NAME,
  buildPhoenixEvalRequestText,
  buildPhoenixEvalSchemaContextText,
  buildPhoenixEvalSpanAttributes,
  createBasePhoenixEvalRecord,
} from '@common/evals/phoenix-eval';
import {
  AgentSqlOutput,
  SchemaCheckConstraint,
  SchemaColumnRule,
  SchemaContextTable,
  SchemaExclusionConstraint,
  SchemaForeignKey,
  SchemaPrimaryKey,
  SchemaSummary,
  SchemaUniqueKey,
} from '@common/types';
import { getErrorMessage } from '@common/utils';

import { SqlConstraintCheckService, SqlConstraintViolation } from './sql-constraint-check.service';
import { buildResponseStorageMetadata } from '../../scripts/monitoring-eval.util';

const agentSqlSchema = z.object({
  sql: z.string().min(1),
  summary: z.string().optional(),
});

const agentStructuredOutputSchema = z.object({
  sql: z.string().min(1),
  summary: z.string().nullable(),
});

const MAX_CONSTRAINT_RETRY_ATTEMPTS = 1;
const DATE_ONLY_COLUMN_TYPES = new Set(['date']);
const DATE_AND_TIME_COLUMN_TYPES = new Set([
  'timestamp',
  'timestamp without time zone',
  'timestamp with time zone',
  'timestamptz',
]);
const phoenixTracer = trace.getTracer('nl2sql-report-generator');

interface GenerateSqlInput {
  prompt: string;
  title?: string;
  availableTables: SchemaContextTable[];
  primaryKeys: SchemaPrimaryKey[];
  foreignKeys: SchemaForeignKey[];
  uniqueKeys: SchemaUniqueKey[];
  checkConstraints: SchemaCheckConstraint[];
  exclusionConstraints: SchemaExclusionConstraint[];
  columnRules: SchemaColumnRule[];
  schemaSummaries: SchemaSummary[];
}

interface CompactTableConstraintContext {
  primaryKeys: Array<{ constraintName: string; columns: string[] }>;
  uniqueKeys: Array<{ constraintName: string; columns: string[] }>;
  foreignKeysOutgoing: Array<{
    constraintName: string;
    toTableFqn: string;
    fromColumns: string[];
    toColumns: string[];
  }>;
  foreignKeysIncoming: Array<{
    constraintName: string;
    fromTableFqn: string;
    fromColumns: string[];
    toColumns: string[];
  }>;
  checkConstraints: Array<{ constraintName: string; columns: string[]; expression: string }>;
  exclusionConstraints: Array<{ constraintName: string; columns: string[]; definition: string }>;
  notNullColumns: string[];
  defaultExpressions: Array<{ columnName: string; expression: string }>;
}

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);
  private readonly openai: OpenAI;

  constructor(
    private readonly envService: EnvService,
    private readonly sqlConstraintCheckService: SqlConstraintCheckService,
  ) {
    this.openai = new OpenAI({ apiKey: this.envService.config.OPENAI_API_KEY });
  }

  async generateSql(input: GenerateSqlInput): Promise<AgentSqlOutput> {
    const startMs = Date.now();
    const constraintScopeCounts = {
      primaryKeys: input.primaryKeys.length,
      foreignKeys: input.foreignKeys.length,
      uniqueKeys: input.uniqueKeys.length,
      checkConstraints: input.checkConstraints.length,
      exclusionConstraints: input.exclusionConstraints.length,
      columnRules: input.columnRules.length,
    };

    this.logger.debug(
      `SQL generation started. titleProvided=${Boolean(input.title)} promptLength=${input.prompt.length} availableTableCount=${input.availableTables.length} constraintScopeCounts=${JSON.stringify(constraintScopeCounts)}`,
    );

    const tableContext = input.availableTables
      .map(
        (table) =>
          `- ${table.tableFqn} (${table.columns
            .map((columnName) => this.formatSqlIdentifier(columnName))
            .join(', ')}): ${
            table.description || 'No description provided.'
          }`,
      )
      .join('\n');
    const schemaSummaryContext = input.schemaSummaries
      .slice()
      .sort((a, b) => a.schemaName.localeCompare(b.schemaName))
      .map((schemaSummary) => `- ${schemaSummary.schemaName}: ${schemaSummary.summary}`)
      .join('\n');
    const temporalFieldContext = this.getTemporalFieldContext(input.availableTables);
    const dateOnlyFieldContext = Array.from(temporalFieldContext.dateOnlyFields)
      .sort((left, right) => left.localeCompare(right))
      .map((column) => `- ${column}`)
      .join('\n');
    const dateAndTimeFieldContext = Array.from(temporalFieldContext.dateAndTimeFields)
      .sort((left, right) => left.localeCompare(right))
      .map((column) => `- ${column}`)
      .join('\n');

    const compactConstraintContext = JSON.stringify(this.buildCompactConstraintContext(input));
    const agentRequestText = [
      `Report title: ${input.title ?? 'Untitled report'}`,
      `User question: ${input.prompt}`,
    ].join('\n');
    const requestText = buildPhoenixEvalRequestText(input.prompt);
    const schemaContextText = buildPhoenixEvalSchemaContextText({
      availableTables: input.availableTables,
      schemaSummaries: input.schemaSummaries,
    });
    const phoenixEvalRecord = createBasePhoenixEvalRecord(
      {
        promptVersion: this.envService.config.OPENAI_PROMPT_VERSION,
        model: this.envService.config.OPENAI_MODEL,
        gitSha: process.env.GIT_SHA,
      },
      requestText,
      schemaContextText,
      {
        reportTitle: input.title,
        selectedSchemas: Array.from(
          new Set(input.availableTables.map((table) => table.schemaName)),
        ).sort((left, right) => left.localeCompare(right)),
        selectedTableCount: input.availableTables.length,
      },
    );

    const systemPrompt = [
      'You are a PostgreSQL SQL generator.',
      'Return only valid JSON with this shape: {"sql": "...", "summary": "..."}.',
      'Rules:',
      '1) Output exactly one SQL statement.',
      '2) SQL must be SELECT-only.',
      '3) Use only the provided tables.',
      '4) Always use schema-qualified table names (schema.table).',
      '5) Do not include comments or markdown formatting.',
      '6) SQL must be syntactically valid PostgreSQL and executable.',
      'The user is a non-technical business user and may describe dates, times, periods, quarters, and reporting cutoffs in plain language.',
      'Do not expect the user to mention SQL syntax or database type names in the request.',
      'Intent & correctness rules:',
      '7) Fully satisfy the user\'s intent: include ALL stated conditions (filters, time range, grouping, sorting, limits).',
      '8) Infer from user prompt; if grouping is required, use GROUP BY clause.',
      '9) Use safe filtering:',
      '   - Never add date, time, or period filters unless the user explicitly requests them.',
      '   - Use ILIKE for "contains / search / name includes ..."',
      '   - Use = for exact matches',
      '   - Use BETWEEN for inclusive ranges when appropriate',
      '   - Users may ask temporal questions using business phrases like "as of", "on", "between", "during", "before", "after", month names, quarters, or explicit dates/times. Interpret those requests without requiring technical wording.',
      '   - When the user specifies a calendar date without a time and the chosen field stores both date and time, treat that request as covering the full business day.',
      '   - When the schema has both date-only fields and date-and-time fields, prefer the field that best matches the business phrasing.',
      "   - For full-day filtering on date-and-time fields, prefer half-open boundaries such as ts_col < ('2017-07-09'::date + INTERVAL '1 day') instead of same-day midnight comparisons like ts_col <= '2017-07-09'::timestamp.",
      '   - When the user specifies an explicit time, preserve that exact time in the predicate.',
      '10) Use column types from the table context.',
      '11) If numeric comparison/sort/aggregation is needed on text/varchar columns, cast safely.',
      "   - Prefer NULLIF(regexp_replace(column, '[^0-9.-]', '', 'g'), '')::numeric for dirty numeric text values.",
      '12) When joins are required, use the provided foreign-key mappings and include all key pairs for composite relationships.',
      '13) Honor UNIQUE/PRIMARY KEY constraints when selecting join keys and deduplication strategy.',
      '14) Avoid predicates that contradict CHECK or EXCLUSION constraints.',
      '15) Respect NOT NULL and DEFAULT column rules when choosing filters and null handling.',
      '16) Never compare values to NULL using =, !=, or <>. Use IS NULL / IS NOT NULL.',
      '17) Never join mismatched ID types. When both tables contain the same business-key column name, prefer that business key (using explicit casts when needed) instead of generic table.id joins.',
      "18) For natural-language categorical terms (such as status/state/type), use categorical value hints from table context. If exact match is unavailable, use contains matching with ILIKE. For requests mentioning 'pending', default to statuses containing 'PENDING' when available.",
      'If a column name contains uppercase letters or other special characters, preserve it exactly and wrap it in double quotes.',
      'Selected schema summaries:',
      schemaSummaryContext || '- none',
      'Retrieved reporting tables:',
      tableContext || '- none',
      'Date-only fields:',
      dateOnlyFieldContext || '- none',
      'Date-and-time fields:',
      dateAndTimeFieldContext || '- none',
      'Constraint context (machine-readable, scoped to selected tables):',
      compactConstraintContext,
    ].join('\n');

    const userPrompt = [
      agentRequestText,
      'Generate SQL and a short summary sentence for the report.',
    ].join('\n');

    return phoenixTracer.startActiveSpan(PHOENIX_EVAL_SPAN_NAME, async (span) => {
      span.setAttributes(buildPhoenixEvalSpanAttributes(phoenixEvalRecord));

      let latestRawSql: string | undefined;
      let latestSummary: string | undefined;

      const updatePhoenixSpan = (attributes?: {
        rawSql?: string;
        summary?: string;
        success?: boolean;
        errorMessage?: string;
      }) => {
        span.setAttributes(
          buildPhoenixEvalSpanAttributes({
            ...phoenixEvalRecord,
            rawSql: attributes?.rawSql ?? latestRawSql,
            summary: attributes?.summary ?? latestSummary,
            success: attributes?.success,
            errorMessage: attributes?.errorMessage,
          }),
        );
      };

      const captureOutput = (output: AgentSqlOutput) => {
        latestRawSql = output.sql;
        latestSummary = output.summary;
        updatePhoenixSpan();
      };

      try {
        const initialOutput = await this.requestAgentOutput(systemPrompt, userPrompt);
        captureOutput(initialOutput);

        const initialViolations = this.sqlConstraintCheckService.checkSql(
          initialOutput.sql,
          input.foreignKeys,
          input.availableTables,
        );

        if (!initialViolations.length) {
          updatePhoenixSpan({ success: true });
          span.setStatus({ code: SpanStatusCode.OK });
          this.logger.debug(
            `SQL generation completed. durationMs=${Date.now() - startMs} retryTriggered=false retryResolved=true sqlLength=${initialOutput.sql.length}`,
          );
          return initialOutput;
        }

        const initialViolationCodes = this.getViolationCodes(initialViolations);
        this.logger.warn(
          `Deterministic constraint checks failed on initial SQL. retryTriggered=true constraintViolationCodes=${initialViolationCodes.join(',')} violations=${this.renderViolationMessages(initialViolations)}`,
        );

        const retryPrompt = [
          userPrompt,
          'The previous SQL failed deterministic constraint checks.',
          'Violations:',
          ...initialViolations.map(
            (violation, index) => `${index + 1}. [${violation.code}] ${violation.message}`,
          ),
          'Regenerate SQL that fixes every violation while preserving the report intent.',
        ].join('\n');

        let retryOutput = initialOutput;
        let retryViolations = initialViolations;

        for (let attempt = 1; attempt <= MAX_CONSTRAINT_RETRY_ATTEMPTS; attempt += 1) {
          retryOutput = await this.requestAgentOutput(systemPrompt, retryPrompt);
          captureOutput(retryOutput);

          retryViolations = this.sqlConstraintCheckService.checkSql(
            retryOutput.sql,
            input.foreignKeys,
            input.availableTables,
          );

          if (!retryViolations.length) {
            updatePhoenixSpan({ success: true });
            span.setStatus({ code: SpanStatusCode.OK });
            this.logger.debug(
              `SQL generation completed. durationMs=${Date.now() - startMs} retryTriggered=true retryResolved=true retryAttempt=${attempt} sqlLength=${retryOutput.sql.length}`,
            );
            return retryOutput;
          }
        }

        const retryViolationCodes = this.getViolationCodes(retryViolations);
        this.logger.warn(
          `Deterministic constraint checks still failing after retry. retryTriggered=true retryResolved=false constraintViolationCodes=${retryViolationCodes.join(',')} violations=${this.renderViolationMessages(retryViolations)}`,
        );
        throw new Error(
          `${ERROR_CODES.SQL_CONSTRAINT_VIOLATION}:${JSON.stringify(retryViolations)}`,
        );
      } catch (error) {
        const message = getErrorMessage(error);
        updatePhoenixSpan({
          success: false,
          errorMessage: message,
        });
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message,
        });

        if (message.startsWith(`${ERROR_CODES.SQL_CONSTRAINT_VIOLATION}:`)) {
          throw error;
        }

        this.logger.error(
          `SQL generation failed. durationMs=${Date.now() - startMs} reason=${message}`,
          error instanceof Error ? error.stack : undefined,
        );
        throw new Error(`Failed to generate SQL: ${message}`);
      } finally {
        span.end();
      }
    });
  }

  private buildCompactConstraintContext(
    input: GenerateSqlInput,
  ): Record<string, CompactTableConstraintContext> {
    const sortedTables = [...input.availableTables].sort((a, b) =>
      a.tableFqn.localeCompare(b.tableFqn),
    );

    const contextByTable = new Map<string, CompactTableConstraintContext>();
    for (const table of sortedTables) {
      contextByTable.set(table.tableFqn, {
        primaryKeys: [],
        uniqueKeys: [],
        foreignKeysOutgoing: [],
        foreignKeysIncoming: [],
        checkConstraints: [],
        exclusionConstraints: [],
        notNullColumns: [],
        defaultExpressions: [],
      });
    }

    const sortedPrimaryKeys = [...input.primaryKeys].sort((a, b) => {
      const tableDiff = a.tableFqn.localeCompare(b.tableFqn);
      if (tableDiff !== 0) {
        return tableDiff;
      }

      return a.constraintName.localeCompare(b.constraintName);
    });

    for (const primaryKey of sortedPrimaryKeys) {
      const tableContext = contextByTable.get(primaryKey.tableFqn);
      if (!tableContext) {
        continue;
      }

      tableContext.primaryKeys.push({
        constraintName: primaryKey.constraintName,
        columns: [...primaryKey.columns],
      });
    }

    const sortedUniqueKeys = [...input.uniqueKeys].sort((a, b) => {
      const tableDiff = a.tableFqn.localeCompare(b.tableFqn);
      if (tableDiff !== 0) {
        return tableDiff;
      }

      return a.constraintName.localeCompare(b.constraintName);
    });

    for (const uniqueKey of sortedUniqueKeys) {
      const tableContext = contextByTable.get(uniqueKey.tableFqn);
      if (!tableContext) {
        continue;
      }

      tableContext.uniqueKeys.push({
        constraintName: uniqueKey.constraintName,
        columns: [...uniqueKey.columns],
      });
    }

    const sortedForeignKeys = [...input.foreignKeys].sort((a, b) => {
      const fromDiff = a.fromTableFqn.localeCompare(b.fromTableFqn);
      if (fromDiff !== 0) {
        return fromDiff;
      }

      const toDiff = a.toTableFqn.localeCompare(b.toTableFqn);
      if (toDiff !== 0) {
        return toDiff;
      }

      return a.constraintName.localeCompare(b.constraintName);
    });

    for (const foreignKey of sortedForeignKeys) {
      const fromTableContext = contextByTable.get(foreignKey.fromTableFqn);
      if (fromTableContext) {
        fromTableContext.foreignKeysOutgoing.push({
          constraintName: foreignKey.constraintName,
          toTableFqn: foreignKey.toTableFqn,
          fromColumns: [...foreignKey.fromColumns],
          toColumns: [...foreignKey.toColumns],
        });
      }

      const toTableContext = contextByTable.get(foreignKey.toTableFqn);
      if (toTableContext) {
        toTableContext.foreignKeysIncoming.push({
          constraintName: foreignKey.constraintName,
          fromTableFqn: foreignKey.fromTableFqn,
          fromColumns: [...foreignKey.fromColumns],
          toColumns: [...foreignKey.toColumns],
        });
      }
    }

    const sortedCheckConstraints = [...input.checkConstraints].sort((a, b) => {
      const tableDiff = a.tableFqn.localeCompare(b.tableFqn);
      if (tableDiff !== 0) {
        return tableDiff;
      }

      return a.constraintName.localeCompare(b.constraintName);
    });

    for (const checkConstraint of sortedCheckConstraints) {
      const tableContext = contextByTable.get(checkConstraint.tableFqn);
      if (!tableContext) {
        continue;
      }

      tableContext.checkConstraints.push({
        constraintName: checkConstraint.constraintName,
        columns: [...checkConstraint.columns],
        expression: checkConstraint.expression,
      });
    }

    const sortedExclusionConstraints = [...input.exclusionConstraints].sort((a, b) => {
      const tableDiff = a.tableFqn.localeCompare(b.tableFqn);
      if (tableDiff !== 0) {
        return tableDiff;
      }

      return a.constraintName.localeCompare(b.constraintName);
    });

    for (const exclusionConstraint of sortedExclusionConstraints) {
      const tableContext = contextByTable.get(exclusionConstraint.tableFqn);
      if (!tableContext) {
        continue;
      }

      tableContext.exclusionConstraints.push({
        constraintName: exclusionConstraint.constraintName,
        columns: [...exclusionConstraint.columns],
        definition: exclusionConstraint.definition,
      });
    }

    const sortedColumnRules = [...input.columnRules].sort((a, b) => {
      const tableDiff = a.tableFqn.localeCompare(b.tableFqn);
      if (tableDiff !== 0) {
        return tableDiff;
      }

      const columnDiff = a.columnName.localeCompare(b.columnName);
      if (columnDiff !== 0) {
        return columnDiff;
      }

      return a.ruleType.localeCompare(b.ruleType);
    });

    for (const columnRule of sortedColumnRules) {
      const tableContext = contextByTable.get(columnRule.tableFqn);
      if (!tableContext) {
        continue;
      }

      if (columnRule.ruleType === 'NOT_NULL') {
        tableContext.notNullColumns.push(columnRule.columnName);
        continue;
      }

      tableContext.defaultExpressions.push({
        columnName: columnRule.columnName,
        expression: columnRule.expression ?? '',
      });
    }

    for (const tableContext of contextByTable.values()) {
      tableContext.notNullColumns = Array.from(new Set(tableContext.notNullColumns)).sort((a, b) =>
        a.localeCompare(b),
      );

      const uniqueDefaults = new Map<string, { columnName: string; expression: string }>();
      for (const defaultRule of tableContext.defaultExpressions) {
        uniqueDefaults.set(`${defaultRule.columnName}|${defaultRule.expression}`, defaultRule);
      }

      tableContext.defaultExpressions = Array.from(uniqueDefaults.values()).sort((a, b) => {
        const columnDiff = a.columnName.localeCompare(b.columnName);
        if (columnDiff !== 0) {
          return columnDiff;
        }

        return a.expression.localeCompare(b.expression);
      });
    }

    return Object.fromEntries(contextByTable.entries());
  }

  private getTemporalFieldContext(
    tables: SchemaContextTable[],
  ): { dateOnlyFields: Set<string>; dateAndTimeFields: Set<string> } {
    const dateOnlyFields = new Set<string>();
    const dateAndTimeFields = new Set<string>();

    for (const table of tables) {
      for (const [columnName, columnType] of Object.entries(table.columnTypes ?? {})) {
        const normalizedColumnType = columnType.toLowerCase();
        const columnFqn = `${table.tableFqn}.${this.formatSqlIdentifier(columnName)}`;

        if (DATE_ONLY_COLUMN_TYPES.has(normalizedColumnType)) {
          dateOnlyFields.add(columnFqn);
          continue;
        }

        if (DATE_AND_TIME_COLUMN_TYPES.has(normalizedColumnType)) {
          dateAndTimeFields.add(columnFqn);
        }
      }
    }

    return {
      dateOnlyFields,
      dateAndTimeFields,
    };
  }

  private async requestAgentOutput(
    systemPrompt: string,
    userPrompt: string,
  ): Promise<AgentSqlOutput> {
    const response = await this.openai.responses.parse({
      model: this.envService.config.OPENAI_MODEL,
      temperature: 0,
      store: this.envService.config.OPENAI_RESPONSES_STORE,
      metadata: buildResponseStorageMetadata(
        this.envService.config.OPENAI_PROMPT_VERSION,
        process.env.GIT_SHA,
      ),
      instructions: systemPrompt,
      input: userPrompt,
      text: {
        format: zodTextFormat(agentStructuredOutputSchema, 'agent_sql_output'),
      },
    });

    if (!response.output_parsed) {
      throw new Error('OpenAI response did not contain parsed output.');
    }

    return agentSqlSchema.parse({
      ...response.output_parsed,
      summary: response.output_parsed.summary ?? undefined,
    });
  }

  private getViolationCodes(violations: SqlConstraintViolation[]): string[] {
    return Array.from(new Set(violations.map((violation) => violation.code)));
  }

  private renderViolationMessages(violations: SqlConstraintViolation[]): string {
    return violations
      .map((violation) => `[${violation.code}] ${violation.message}`)
      .join(' | ');
  }

  private formatSqlIdentifier(identifier: string): string {
    return /^[a-z_][a-z0-9_]*$/.test(identifier)
      ? identifier
      : `"${identifier.replace(/"/g, '""')}"`;
  }
}
