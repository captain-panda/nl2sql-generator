import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { z } from 'zod';

import { EnvService } from '@common/config/env';
import {
  ERROR_CODES,
  INTENT_PLAN_VALIDATION_VIOLATIONS,
  INTENT_PLANNER_COMPLEXITY_RULES,
  IntentPlanValidationViolation,
  PLANNING_PROMPT_SECTION_LABELS,
} from '@common/constants';
import {
  buildExactColumnMapText,
  buildJoinOptionsText,
  buildRichSchemaContextText,
} from '@common/data/schema-context-render.util';
import {
  AgentSqlOutput,
  QueryComplexityProfile,
  SchemaCheckConstraint,
  SchemaColumnRule,
  SchemaContextTable,
  SchemaExclusionConstraint,
  SchemaForeignKey,
  SchemaJoinOption,
  SchemaPrimaryKey,
  SchemaSummary,
  SchemaUniqueKey,
} from '@common/types';
import {
  doesJoinMatchJoinOption,
  getErrorMessage,
} from '@common/utils';

import { SqlConstraintCheckService, SqlConstraintViolation } from './sql-constraint-check.service';
import { buildResponseStorageMetadata } from '../../scripts/monitoring-eval.util';

const agentIntentPlanJoinTypeSchema = z.enum(['inner', 'left', 'right', 'full']);
const agentIntentPlanOrderDirectionSchema = z.enum(['asc', 'desc']);
const agentIntentPlanScalarSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

const agentIntentPlanSchema = z
  .object({
    intentSummary: z.string().trim().min(1),
    selectedTables: z.array(z.string().trim().min(1)).min(1),
    joins: z.array(
      z
        .object({
          fromTableFqn: z.string().trim().min(1),
          toTableFqn: z.string().trim().min(1),
          fromColumns: z.array(z.string().trim().min(1)),
          toColumns: z.array(z.string().trim().min(1)),
          joinType: z
            .string()
            .trim()
            .transform((value) => value.toLowerCase())
            .pipe(agentIntentPlanJoinTypeSchema),
        })
        .strict(),
    ),
    dimensions: z.array(
      z
        .object({
          tableFqn: z.string().trim().min(1),
          columnName: z.string().trim().min(1),
          alias: z.string().trim().min(1),
        })
        .strict(),
    ),
    metrics: z.array(
      z
        .object({
          aggregate: z.string().trim().min(1),
          tableFqn: z.string().trim().min(1).nullable(),
          columnName: z.string().trim().min(1).nullable(),
          alias: z.string().trim().min(1),
        })
        .strict(),
    ),
    filters: z.array(
      z
        .object({
          tableFqn: z.string().trim().min(1),
          columnName: z.string().trim().min(1),
          operator: z.string().trim().min(1),
          value: agentIntentPlanScalarSchema.nullable(),
          values: z.array(agentIntentPlanScalarSchema).nullable(),
          start: agentIntentPlanScalarSchema.nullable(),
          end: agentIntentPlanScalarSchema.nullable(),
        })
        .strict(),
    ),
    groupBy: z.array(
      z
        .object({
          tableFqn: z.string().trim().min(1),
          columnName: z.string().trim().min(1),
        })
        .strict(),
    ),
    orderBy: z.array(
      z
        .object({
          alias: z.string().trim().min(1),
          direction: z
            .string()
            .trim()
            .transform((value) => value.toLowerCase())
            .pipe(agentIntentPlanOrderDirectionSchema),
        })
        .strict(),
    ),
    limit: z.number().int().positive().nullable(),
    ambiguities: z.array(z.string().trim().min(1)),
  })
  .strict();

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

interface GenerateSqlInput {
  prompt: string;
  title?: string;
  queryComplexityProfile: QueryComplexityProfile;
  availableTables: SchemaContextTable[];
  primaryKeys: SchemaPrimaryKey[];
  foreignKeys: SchemaForeignKey[];
  joinOptions: SchemaJoinOption[];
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

type AgentIntentPlan = z.infer<typeof agentIntentPlanSchema>;

interface SharedPromptContext {
  agentRequestText: string;
  queryComplexityProfile: QueryComplexityProfile;
  schemaContextText: string;
  exactColumnMapText: string;
  dateOnlyFieldContext: string;
  dateAndTimeFieldContext: string;
  joinOptionsText: string;
  compactConstraintContext: string;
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

    const promptContext = this.buildSharedPromptContext(input);

    try {
      const intentPlan = this.validateIntentPlan(
        await this.requestIntentPlan(
          this.buildIntentPlannerSystemPrompt(promptContext),
          this.buildIntentPlannerUserPrompt(promptContext),
        ),
        input.availableTables,
        input.joinOptions,
      );
      this.logger.debug(
        `Intent plan generated. selectedTableCount=${intentPlan.selectedTables.length} joinCount=${intentPlan.joins.length} dimensionCount=${intentPlan.dimensions.length} metricCount=${intentPlan.metrics.length} filterCount=${intentPlan.filters.length} groupByCount=${intentPlan.groupBy.length} orderByCount=${intentPlan.orderBy.length} ambiguityCount=${intentPlan.ambiguities.length}`,
      );

      const sqlSystemPrompt = this.buildSqlGenerationSystemPrompt(promptContext);
      const initialOutput = await this.requestSqlFromPlan(
        sqlSystemPrompt,
        this.buildSqlUserPrompt(promptContext, intentPlan),
      );

      const initialViolations = this.sqlConstraintCheckService.checkSql(
        initialOutput.sql,
        input.foreignKeys,
        input.availableTables,
      );

      if (!initialViolations.length) {
        this.logger.debug(
          `SQL generation completed. durationMs=${Date.now() - startMs} retryTriggered=false retryResolved=true sqlLength=${initialOutput.sql.length}`,
        );
        return initialOutput;
      }

      const initialViolationCodes = this.getViolationCodes(initialViolations);
      this.logger.warn(
        `Deterministic constraint checks failed on initial SQL. retryTriggered=true constraintViolationCodes=${initialViolationCodes.join(',')} violations=${this.renderViolationMessages(initialViolations)}`,
      );

      let retryOutput = initialOutput;
      let retryViolations = initialViolations;

      for (let attempt = 1; attempt <= MAX_CONSTRAINT_RETRY_ATTEMPTS; attempt += 1) {
        retryOutput = await this.requestSqlFromPlan(
          sqlSystemPrompt,
          this.buildSqlUserPrompt(promptContext, intentPlan, retryViolations),
        );

        retryViolations = this.sqlConstraintCheckService.checkSql(
          retryOutput.sql,
          input.foreignKeys,
          input.availableTables,
        );

        if (!retryViolations.length) {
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
      if (message.startsWith(`${ERROR_CODES.SQL_CONSTRAINT_VIOLATION}:`)) {
        throw error;
      }

      this.logger.error(
        `SQL generation failed. durationMs=${Date.now() - startMs} reason=${message}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new Error(`Failed to generate SQL: ${message}`);
    }
  }

  private buildSharedPromptContext(input: GenerateSqlInput): SharedPromptContext {
    const schemaContextText = buildRichSchemaContextText({
      availableTables: input.availableTables,
      schemaSummaries: input.schemaSummaries,
    });
    const exactColumnMapText = buildExactColumnMapText(input.availableTables);
    const temporalFieldContext = this.getTemporalFieldContext(input.availableTables);
    const dateOnlyFieldContext = Array.from(temporalFieldContext.dateOnlyFields)
      .sort((left, right) => left.localeCompare(right))
      .map((column) => `- ${column}`)
      .join('\n');
    const dateAndTimeFieldContext = Array.from(temporalFieldContext.dateAndTimeFields)
      .sort((left, right) => left.localeCompare(right))
      .map((column) => `- ${column}`)
      .join('\n');

    return {
      agentRequestText: [
        `Report title: ${input.title ?? 'Untitled report'}`,
        `User question: ${input.prompt}`,
      ].join('\n'),
      queryComplexityProfile: input.queryComplexityProfile,
      schemaContextText,
      exactColumnMapText,
      dateOnlyFieldContext,
      dateAndTimeFieldContext,
      joinOptionsText: buildJoinOptionsText(input.joinOptions),
      compactConstraintContext: JSON.stringify(this.buildCompactConstraintContext(input)),
    };
  }

  private buildIntentPlannerSystemPrompt(promptContext: SharedPromptContext): string {
    return [
      'You are an intent planner for PostgreSQL SQL generation.',
      'Return only valid JSON matching the required schema for an intent plan.',
      'Do not generate SQL.',
      'The user is a non-technical business user and may describe dates, times, periods, quarters, and reporting cutoffs in plain language.',
      'Do not expect the user to mention SQL syntax or database type names in the request.',
      'Rules:',
      '1) Capture the full report intent from the user request, including explicit filters, time range, grouping, sorting, and limits.',
      '2) Use only the provided tables and exact column names from the schema context.',
      '3) selectedTables must include every required table and no unrelated tables.',
      '4) joins must describe the exact join path needed by the request.',
      '   - Use the provided foreign-key mappings when joins are required.',
      '   - joinType must be one of: inner, left, right, full.',
      '   - For each join, fromColumns and toColumns must list every join key pair in order.',
      '5) dimensions should list non-aggregated output columns with stable aliases.',
      '6) metrics should list aggregated outputs with stable aliases. Omit both tableFqn and columnName only when the metric is a COUNT(*) style total.',
      '7) filters must capture every explicit predicate from the request.',
      '   - Never add date, time, or period filters unless the user explicitly requests them.',
      '   - Use contains semantics for "contains / search / name includes ..." filters.',
      '   - Users may ask temporal questions using business phrases like "as of", "on", "between", "during", "before", "after", month names, quarters, or explicit dates/times. Interpret those requests without requiring technical wording.',
      '   - When the user specifies a calendar date without a time and the chosen field stores both date and time, treat that request as covering the full business day.',
      '   - When the schema has both date-only fields and date-and-time fields, prefer the field that best matches the business phrasing.',
      "   - For full-day filtering on date-and-time fields, prefer half-open boundaries such as ts_col < ('2017-07-09'::date + INTERVAL '1 day') instead of same-day midnight comparisons like ts_col <= '2017-07-09'::timestamp.",
      '   - When the user specifies an explicit time, preserve that exact time in the planned predicate.',
      '8) groupBy must reflect the requested result grain and should reference planned dimensions.',
      '9) orderBy must reference aliases from dimensions or metrics.',
      '10) limit must be null unless the user explicitly asks for a bounded result such as "top 10", "first 5", or similar.',
      '11) ambiguities should list any material business uncertainty that remains after choosing the safest interpretation.',
      '12) Respect column types, UNIQUE/PRIMARY KEY constraints, CHECK/EXCLUSION constraints, NOT NULL rules, and DEFAULT rules when planning joins and filters.',
      "13) For natural-language categorical terms (such as status/state/type), use categorical value hints from table context. If exact match is unavailable, prefer contains matching semantics. For requests mentioning 'pending', default to statuses containing 'PENDING' when available.",
      '14) Copy table and column names verbatim from the provided schema context.',
      '15) Never invent lowercase, snake_case, de-camelCased, or paraphrased identifier variants.',
      '16) Prefer the Exact column map below over prose when selecting identifiers.',
      '17) If a column name contains uppercase letters or other special characters, preserve it exactly as shown.',
      ...INTENT_PLANNER_COMPLEXITY_RULES[promptContext.queryComplexityProfile.level],
      ...this.buildSchemaContextSections(promptContext),
    ].join('\n');
  }

  private buildIntentPlannerUserPrompt(promptContext: SharedPromptContext): string {
    return [
      promptContext.agentRequestText,
      'Create a complete intent plan JSON for the report.',
      'Do not write SQL.',
    ].join('\n');
  }

  private buildSqlGenerationSystemPrompt(promptContext: SharedPromptContext): string {
    return [
      'You are a PostgreSQL SQL generator.',
      'Return only valid JSON with this shape: {"sql": "...", "summary": "..."}.',
      'The user is a non-technical business user and may describe dates, times, periods, quarters, and reporting cutoffs in plain language.',
      'Do not expect the user to mention SQL syntax or database type names in the request.',
      'Rules:',
      '1) Output exactly one SQL statement.',
      '2) SQL must be SELECT-only.',
      '3) SQL must be syntactically valid PostgreSQL and executable.',
      '4) Always use schema-qualified table names (schema.table).',
      '5) Do not include comments or markdown formatting.',
      '6) The validated intent plan is binding.',
      '7) Do not deviate from selectedTables, joins, filters, groupBy, orderBy, limit, or output grain.',
      '8) Use only tables listed in the validated intent plan, even if additional tables appear in the schema context.',
      '9) When joins are required, use the provided foreign-key mappings and include all key pairs for composite relationships.',
      '10) Honor UNIQUE/PRIMARY KEY constraints when selecting join keys and deduplication strategy.',
      '11) Avoid predicates that contradict CHECK or EXCLUSION constraints.',
      '12) Respect NOT NULL and DEFAULT column rules when choosing filters and null handling.',
      '13) Never compare values to NULL using =, !=, or <>. Use IS NULL / IS NOT NULL.',
      '14) Never join mismatched ID types. When both tables contain the same business-key column name, prefer that business key (using explicit casts when needed) instead of generic table.id joins.',
      '15) Use column types from the table context.',
      '16) If numeric comparison/sort/aggregation is needed on text/varchar columns, cast safely.',
      "   - Prefer NULLIF(regexp_replace(column, '[^0-9.-]', '', 'g'), '')::numeric for dirty numeric text values.",
      "17) For full-day filtering on date-and-time fields, prefer half-open boundaries such as ts_col < ('2017-07-09'::date + INTERVAL '1 day') instead of same-day midnight comparisons like ts_col <= '2017-07-09'::timestamp.",
      "18) For natural-language categorical terms (such as status/state/type), use categorical value hints from table context. If exact match is unavailable, use contains matching with ILIKE. For requests mentioning 'pending', default to statuses containing 'PENDING' when available.",
      '19) Copy table and column names verbatim from the provided schema context.',
      '20) Never invent lowercase, snake_case, de-camelCased, or paraphrased identifier variants.',
      '21) Prefer the Exact column map below over prose when selecting identifiers.',
      '22) If a column name contains uppercase letters or other special characters, always emit it double-quoted exactly as shown.',
      ...this.buildSchemaContextSections(promptContext),
    ].join('\n');
  }

  private buildSchemaContextSections(promptContext: SharedPromptContext): string[] {
    return [
      promptContext.schemaContextText,
      PLANNING_PROMPT_SECTION_LABELS.exactColumnMap,
      promptContext.exactColumnMapText,
      PLANNING_PROMPT_SECTION_LABELS.dateOnlyFields,
      promptContext.dateOnlyFieldContext || '- none',
      PLANNING_PROMPT_SECTION_LABELS.dateAndTimeFields,
      promptContext.dateAndTimeFieldContext || '- none',
      PLANNING_PROMPT_SECTION_LABELS.candidateJoinOptions,
      promptContext.joinOptionsText || '- none',
      PLANNING_PROMPT_SECTION_LABELS.constraintContext,
      promptContext.compactConstraintContext,
    ];
  }

  private buildSqlUserPrompt(
    promptContext: SharedPromptContext,
    intentPlan: AgentIntentPlan,
    violations: SqlConstraintViolation[] = [],
  ): string {
    const lines = [
      promptContext.agentRequestText,
      'Validated intent plan (JSON):',
      JSON.stringify(intentPlan, null, 2),
      'Generate SQL and a short summary sentence for the report.',
      'Do not deviate from the validated intent plan.',
    ];

    if (violations.length > 0) {
      lines.push(
        'The previous SQL failed deterministic constraint checks.',
        'Violations:',
        ...violations.map(
          (violation, index) => `${index + 1}. [${violation.code}] ${violation.message}`,
        ),
        'Regenerate SQL that fixes every violation without changing the validated intent plan.',
      );
    }

    return lines.join('\n');
  }

  private validateIntentPlan(
    plan: AgentIntentPlan,
    availableTables: SchemaContextTable[],
    joinOptions: SchemaJoinOption[],
  ): AgentIntentPlan {
    const availableTableMap = new Map(
      availableTables.map((table) => [table.tableFqn, table]),
    );
    const selectedTableSet = new Set<string>();

    for (const tableFqn of plan.selectedTables) {
      if (selectedTableSet.has(tableFqn)) {
        this.throwIntentPlanConstraintViolation([
          INTENT_PLAN_VALIDATION_VIOLATIONS.duplicateSelectedTable(tableFqn),
        ]);
      }

      if (!availableTableMap.has(tableFqn)) {
        this.throwIntentPlanConstraintViolation([
          INTENT_PLAN_VALIDATION_VIOLATIONS.unknownSelectedTable(tableFqn),
        ]);
      }

      selectedTableSet.add(tableFqn);
    }

    const outputAliasSet = new Set<string>();
    const dimensionReferenceSet = new Set<string>();

    for (const dimension of plan.dimensions) {
      this.assertValidSelectedColumnReference(
        dimension.tableFqn,
        dimension.columnName,
        'dimension',
        selectedTableSet,
        availableTableMap,
      );
      this.assertUniqueOutputAlias(dimension.alias, outputAliasSet);
      dimensionReferenceSet.add(this.toColumnReferenceKey(dimension.tableFqn, dimension.columnName));
    }

    for (const metric of plan.metrics) {
      const hasTableFqn = metric.tableFqn !== null;
      const hasColumnName = metric.columnName !== null;
      if (hasTableFqn !== hasColumnName) {
        this.throwIntentPlanConstraintViolation([
          INTENT_PLAN_VALIDATION_VIOLATIONS.unpairedMetricReference(metric.alias),
        ]);
      }

      if (metric.tableFqn && metric.columnName) {
        this.assertValidSelectedColumnReference(
          metric.tableFqn,
          metric.columnName,
          `metric alias "${metric.alias}"`,
          selectedTableSet,
          availableTableMap,
        );
      }

      this.assertUniqueOutputAlias(metric.alias, outputAliasSet);
    }

    if (plan.dimensions.length === 0 && plan.metrics.length === 0) {
      this.throwIntentPlanConstraintViolation([
        INTENT_PLAN_VALIDATION_VIOLATIONS.emptyOutputs(),
      ]);
    }

    if (plan.selectedTables.length === 1 && plan.joins.length > 0) {
      this.throwIntentPlanConstraintViolation([
        INTENT_PLAN_VALIDATION_VIOLATIONS.singleTablePlanWithJoins(plan.selectedTables[0]),
      ]);
    }

    for (const join of plan.joins) {
      if (join.fromColumns.length === 0 || join.toColumns.length === 0) {
        this.throwIntentPlanConstraintViolation([
          INTENT_PLAN_VALIDATION_VIOLATIONS.emptyJoinColumns(
            join.fromTableFqn,
            join.toTableFqn,
          ),
        ]);
      }

      if (join.fromColumns.length !== join.toColumns.length) {
        this.throwIntentPlanConstraintViolation([
          INTENT_PLAN_VALIDATION_VIOLATIONS.mismatchedJoinColumnCount(
            join.fromTableFqn,
            join.toTableFqn,
          ),
        ]);
      }

      for (const columnName of join.fromColumns) {
        this.assertValidSelectedColumnReference(
          join.fromTableFqn,
          columnName,
          `join from-table "${join.fromTableFqn}"`,
          selectedTableSet,
          availableTableMap,
        );
      }

      for (const columnName of join.toColumns) {
        this.assertValidSelectedColumnReference(
          join.toTableFqn,
          columnName,
          `join to-table "${join.toTableFqn}"`,
          selectedTableSet,
          availableTableMap,
        );
      }

      if (!doesJoinMatchJoinOption(join, joinOptions)) {
        this.throwIntentPlanConstraintViolation([
          INTENT_PLAN_VALIDATION_VIOLATIONS.joinNotAllowed(
            join.fromTableFqn,
            join.toTableFqn,
          ),
        ]);
      }
    }

    for (const filter of plan.filters) {
      this.assertValidSelectedColumnReference(
        filter.tableFqn,
        filter.columnName,
        'filter',
        selectedTableSet,
        availableTableMap,
      );
    }

    for (const groupBy of plan.groupBy) {
      this.assertValidSelectedColumnReference(
        groupBy.tableFqn,
        groupBy.columnName,
        'groupBy',
        selectedTableSet,
        availableTableMap,
      );

      if (!dimensionReferenceSet.has(this.toColumnReferenceKey(groupBy.tableFqn, groupBy.columnName))) {
        this.throwIntentPlanConstraintViolation([
          INTENT_PLAN_VALIDATION_VIOLATIONS.groupByNotDimension(
            groupBy.tableFqn,
            groupBy.columnName,
          ),
        ]);
      }
    }

    for (const orderBy of plan.orderBy) {
      if (!outputAliasSet.has(orderBy.alias)) {
        this.throwIntentPlanConstraintViolation([
          INTENT_PLAN_VALIDATION_VIOLATIONS.unknownOrderByAlias(orderBy.alias),
        ]);
      }
    }

    if (plan.limit !== null && plan.limit <= 0) {
      this.throwIntentPlanConstraintViolation([
        INTENT_PLAN_VALIDATION_VIOLATIONS.invalidLimit(),
      ]);
    }

    const disconnectedTables = this.getDisconnectedSelectedTables(plan);
    if (disconnectedTables.length > 0) {
      this.throwIntentPlanConstraintViolation([
        INTENT_PLAN_VALIDATION_VIOLATIONS.disconnectedSelectedTables(disconnectedTables),
      ]);
    }

    return plan;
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

  private async requestIntentPlan(
    systemPrompt: string,
    userPrompt: string,
  ): Promise<AgentIntentPlan> {
    return this.requestParsedOutput({
      schema: agentIntentPlanSchema,
      formatName: 'agent_intent_plan',
      systemPrompt,
      userPrompt,
      store: false,
    });
  }

  private async requestSqlFromPlan(
    systemPrompt: string,
    userPrompt: string,
  ): Promise<AgentSqlOutput> {
    const parsedOutput = await this.requestParsedOutput({
      schema: agentStructuredOutputSchema,
      formatName: 'agent_sql_output',
      systemPrompt,
      userPrompt,
      store: this.envService.config.OPENAI_RESPONSES_STORE,
      metadata: buildResponseStorageMetadata(
        this.envService.config.OPENAI_PROMPT_VERSION,
        process.env.GIT_SHA,
      ),
    });

    return agentSqlSchema.parse({
      ...parsedOutput,
      summary: parsedOutput.summary ?? undefined,
    });
  }

  private async requestParsedOutput<T extends z.ZodTypeAny>(args: {
    schema: T;
    formatName: string;
    systemPrompt: string;
    userPrompt: string;
    store: boolean;
    metadata?: Record<string, string>;
  }): Promise<z.infer<T>> {
    const response = await this.openai.responses.parse({
      model: this.envService.config.OPENAI_MODEL,
      temperature: 0,
      store: args.store,
      ...(args.metadata ? { metadata: args.metadata } : {}),
      instructions: args.systemPrompt,
      input: args.userPrompt,
      text: {
        format: zodTextFormat(args.schema, args.formatName),
      },
    });

    if (!response.output_parsed) {
      throw new Error('OpenAI response did not contain parsed output.');
    }

    return args.schema.parse(response.output_parsed);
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

  private assertValidSelectedColumnReference(
    tableFqn: string,
    columnName: string,
    referenceLabel: string,
    selectedTableSet: Set<string>,
    availableTableMap: Map<string, SchemaContextTable>,
  ): void {
    if (!selectedTableSet.has(tableFqn)) {
      this.throwIntentPlanConstraintViolation([
        INTENT_PLAN_VALIDATION_VIOLATIONS.unknownSelectedTableReference(
          referenceLabel,
          tableFqn,
        ),
      ]);
    }

    const table = availableTableMap.get(tableFqn);
    if (!table) {
      this.throwIntentPlanConstraintViolation([
        INTENT_PLAN_VALIDATION_VIOLATIONS.unknownSelectedTable(tableFqn),
      ]);
    }

    if (!table.columns.includes(columnName)) {
      this.throwIntentPlanConstraintViolation([
        INTENT_PLAN_VALIDATION_VIOLATIONS.unknownSelectedColumnReference(
          referenceLabel,
          tableFqn,
          columnName,
        ),
      ]);
    }
  }

  private assertUniqueOutputAlias(alias: string, outputAliasSet: Set<string>): void {
    if (outputAliasSet.has(alias)) {
      this.throwIntentPlanConstraintViolation([
        INTENT_PLAN_VALIDATION_VIOLATIONS.duplicateOutputAlias(alias),
      ]);
    }

    outputAliasSet.add(alias);
  }

  private toColumnReferenceKey(tableFqn: string, columnName: string): string {
    return `${tableFqn}.${columnName}`;
  }

  private getDisconnectedSelectedTables(plan: AgentIntentPlan): string[] {
    if (plan.selectedTables.length <= 1) {
      return [];
    }

    const adjacency = new Map<string, Set<string>>();
    for (const tableFqn of plan.selectedTables) {
      adjacency.set(tableFqn, new Set<string>());
    }

    for (const join of plan.joins) {
      adjacency.get(join.fromTableFqn)?.add(join.toTableFqn);
      adjacency.get(join.toTableFqn)?.add(join.fromTableFqn);
    }

    const [startTable] = plan.selectedTables;
    const visited = new Set<string>();
    const queue = startTable ? [startTable] : [];

    while (queue.length > 0) {
      const tableFqn = queue.shift();
      if (!tableFqn || visited.has(tableFqn)) {
        continue;
      }

      visited.add(tableFqn);
      for (const neighbour of adjacency.get(tableFqn) ?? []) {
        if (!visited.has(neighbour)) {
          queue.push(neighbour);
        }
      }
    }

    return plan.selectedTables.filter((tableFqn) => !visited.has(tableFqn));
  }

  private throwIntentPlanConstraintViolation(
    violations: IntentPlanValidationViolation[],
  ): never {
    throw new Error(
      `${ERROR_CODES.SQL_CONSTRAINT_VIOLATION}:${JSON.stringify(violations)}`,
    );
  }
}
