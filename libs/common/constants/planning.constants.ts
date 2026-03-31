import { QueryComplexityLevel } from '@common/types';

export const QUERY_COMPLEXITY_LEVELS = {
  SIMPLE: 'simple',
  COMPLEX: 'complex',
} as const satisfies Record<string, QueryComplexityLevel>;

export const QUERY_COMPLEXITY_RETRIEVAL_PROFILES = {
  [QUERY_COMPLEXITY_LEVELS.SIMPLE]: {
    schemaSelectionTopK: 1,
    tableSelectionTopK: 4,
  },
  [QUERY_COMPLEXITY_LEVELS.COMPLEX]: {
    schemaSelectionTopK: 2,
  },
} as const;

export const QUERY_COMPLEXITY_CUE_DEFINITIONS = [
  {
    cueId: 'join_relation',
    level: QUERY_COMPLEXITY_LEVELS.COMPLEX,
    patterns: [
      /\bjoin(?:ed|ing)?\b/i,
      /\balong with\b/i,
      /\btogether with\b/i,
      /\brelationship between\b/i,
    ],
  },
  {
    cueId: 'grouping',
    level: QUERY_COMPLEXITY_LEVELS.COMPLEX,
    patterns: [/\bgroup(?:ed|ing)?(?:\s+by)?\b/i, /\bbreak\s*down\b/i, /\bsplit\s+by\b/i],
  },
  {
    cueId: 'ranking',
    level: QUERY_COMPLEXITY_LEVELS.COMPLEX,
    patterns: [/\btop(?:\s+\d+)?\b/i, /\bbottom(?:\s+\d+)?\b/i, /\brank(?:ed|ing)?\b/i],
  },
  {
    cueId: 'comparison',
    level: QUERY_COMPLEXITY_LEVELS.COMPLEX,
    patterns: [/\bcompare\b/i, /\bcomparison\b/i, /\bversus\b/i, /\bvs\.?\b/i],
  },
] as const;

export const PLANNING_PROMPT_SECTION_LABELS = {
  exactColumnMap: 'Exact column map (copy identifiers verbatim from here):',
  dateOnlyFields: 'Date-only fields:',
  dateAndTimeFields: 'Date-and-time fields:',
  candidateJoinOptions: 'Candidate join options:',
  constraintContext: 'Constraint context (machine-readable, scoped to selected tables):',
} as const;

export const INTENT_PLANNER_COMPLEXITY_RULES = {
  [QUERY_COMPLEXITY_LEVELS.SIMPLE]: [
    '18) For simple requests, prefer a single-table plan unless the request explicitly requires a relationship across tables.',
    '19) Do not add joins when the requested dimensions, metrics, and filters can be satisfied from one table.',
  ],
  [QUERY_COMPLEXITY_LEVELS.COMPLEX]: [
    '18) For complex requests, select joins only from the Candidate join options section below.',
    '19) Do not infer join paths from prose descriptions, identifier similarity, or generic table.id conventions.',
    '20) If multiple candidate join paths exist, choose only the minimum connected path required by the request.',
  ],
} as const;

export const INTENT_PLAN_VALIDATION_RULE_CODES = {
  DUPLICATE_SELECTED_TABLE: 'DUPLICATE_SELECTED_TABLE',
  UNKNOWN_SELECTED_TABLE: 'UNKNOWN_SELECTED_TABLE',
  UNKNOWN_SELECTED_TABLE_REFERENCE: 'UNKNOWN_SELECTED_TABLE_REFERENCE',
  UNKNOWN_SELECTED_COLUMN_REFERENCE: 'UNKNOWN_SELECTED_COLUMN_REFERENCE',
  DUPLICATE_OUTPUT_ALIAS: 'DUPLICATE_OUTPUT_ALIAS',
  UNPAIRED_METRIC_REFERENCE: 'UNPAIRED_METRIC_REFERENCE',
  EMPTY_OUTPUTS: 'EMPTY_OUTPUTS',
  EMPTY_JOIN_COLUMNS: 'EMPTY_JOIN_COLUMNS',
  MISMATCHED_JOIN_COLUMN_COUNT: 'MISMATCHED_JOIN_COLUMN_COUNT',
  UNKNOWN_ORDER_BY_ALIAS: 'UNKNOWN_ORDER_BY_ALIAS',
  GROUP_BY_NOT_DIMENSION: 'GROUP_BY_NOT_DIMENSION',
  INVALID_LIMIT: 'INVALID_LIMIT',
  SINGLE_TABLE_PLAN_WITH_JOINS: 'SINGLE_TABLE_PLAN_WITH_JOINS',
  JOIN_NOT_ALLOWED: 'JOIN_NOT_ALLOWED',
  DISCONNECTED_SELECTED_TABLES: 'DISCONNECTED_SELECTED_TABLES',
} as const;

export type IntentPlanValidationRuleCode =
  (typeof INTENT_PLAN_VALIDATION_RULE_CODES)[keyof typeof INTENT_PLAN_VALIDATION_RULE_CODES];

export interface IntentPlanValidationViolation {
  code: IntentPlanValidationRuleCode;
  message: string;
}

export const INTENT_PLAN_VALIDATION_VIOLATIONS = {
  duplicateSelectedTable: (tableFqn: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.DUPLICATE_SELECTED_TABLE,
    message: `Invalid intent plan: selectedTables contains duplicate table "${tableFqn}".`,
  }),
  unknownSelectedTable: (tableFqn: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.UNKNOWN_SELECTED_TABLE,
    message: `Invalid intent plan: selectedTables contains unknown table "${tableFqn}".`,
  }),
  unknownSelectedTableReference: (
    referenceLabel: string,
    tableFqn: string,
  ): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.UNKNOWN_SELECTED_TABLE_REFERENCE,
    message: `Invalid intent plan: ${referenceLabel} references unselected table "${tableFqn}".`,
  }),
  unknownSelectedColumnReference: (
    referenceLabel: string,
    tableFqn: string,
    columnName: string,
  ): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.UNKNOWN_SELECTED_COLUMN_REFERENCE,
    message: `Invalid intent plan: ${referenceLabel} references unknown column "${tableFqn}.${columnName}".`,
  }),
  duplicateOutputAlias: (alias: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.DUPLICATE_OUTPUT_ALIAS,
    message: `Invalid intent plan: duplicate output alias "${alias}".`,
  }),
  unpairedMetricReference: (alias: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.UNPAIRED_METRIC_REFERENCE,
    message: `Invalid intent plan: metric alias "${alias}" must provide both tableFqn and columnName or neither.`,
  }),
  emptyOutputs: (): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.EMPTY_OUTPUTS,
    message: 'Invalid intent plan: at least one dimension or metric is required.',
  }),
  emptyJoinColumns: (fromTableFqn: string, toTableFqn: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.EMPTY_JOIN_COLUMNS,
    message: `Invalid intent plan: join ${fromTableFqn} -> ${toTableFqn} must include at least one column pair.`,
  }),
  mismatchedJoinColumnCount: (
    fromTableFqn: string,
    toTableFqn: string,
  ): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.MISMATCHED_JOIN_COLUMN_COUNT,
    message: `Invalid intent plan: join ${fromTableFqn} -> ${toTableFqn} must have the same number of fromColumns and toColumns.`,
  }),
  groupByNotDimension: (tableFqn: string, columnName: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.GROUP_BY_NOT_DIMENSION,
    message: `Invalid intent plan: groupBy references ${tableFqn}.${columnName} which is not a planned dimension.`,
  }),
  unknownOrderByAlias: (alias: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.UNKNOWN_ORDER_BY_ALIAS,
    message: `Invalid intent plan: orderBy.alias references unknown output alias "${alias}".`,
  }),
  invalidLimit: (): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.INVALID_LIMIT,
    message: 'Invalid intent plan: limit must be positive when provided.',
  }),
  singleTablePlanWithJoins: (tableFqn: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.SINGLE_TABLE_PLAN_WITH_JOINS,
    message: `Invalid intent plan: single-table plan for "${tableFqn}" must not include joins.`,
  }),
  joinNotAllowed: (fromTableFqn: string, toTableFqn: string): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.JOIN_NOT_ALLOWED,
    message: `Invalid intent plan: join ${fromTableFqn} -> ${toTableFqn} does not match an allowed candidate join option.`,
  }),
  disconnectedSelectedTables: (tableFqns: string[]): IntentPlanValidationViolation => ({
    code: INTENT_PLAN_VALIDATION_RULE_CODES.DISCONNECTED_SELECTED_TABLES,
    message: `Invalid intent plan: selectedTables must form one connected join graph. Disconnected tables: ${tableFqns.join(', ')}.`,
  }),
} as const;
