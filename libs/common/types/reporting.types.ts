export interface ReportResult {
  summary: string;
  sql: string;
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}

export interface ReportExecuteResponse {
  status: 'COMPLETED';
  result: ReportResult;
}

export interface SchemaContextTable {
  tableFqn: string;
  schemaName: string;
  tableName: string;
  description: string;
  columns: string[];
  columnTypes: Record<string, string>;
  categoricalValueHints?: Record<string, string[]>;
}

export interface SchemaPrimaryKey {
  tableFqn: string;
  constraintName: string;
  columns: string[];
}

export interface SchemaForeignKey {
  constraintName: string;
  fromTableFqn: string;
  fromColumns: string[];
  toTableFqn: string;
  toColumns: string[];
}

export interface BusinessKeyJoin {
  fromTableFqn: string;
  fromColumns: string[];
  toTableFqn: string;
  toColumns: string[];
  description?: string;
}

export type SchemaJoinOptionSource = 'foreign_key' | 'business_key';

export interface SchemaJoinOption {
  optionKey: string;
  source: SchemaJoinOptionSource;
  fromTableFqn: string;
  fromColumns: string[];
  toTableFqn: string;
  toColumns: string[];
  constraintName?: string;
  description?: string;
}

export interface SchemaUniqueKey {
  tableFqn: string;
  constraintName: string;
  columns: string[];
}

export interface SchemaCheckConstraint {
  tableFqn: string;
  constraintName: string;
  columns: string[];
  expression: string;
}

export interface SchemaExclusionConstraint {
  tableFqn: string;
  constraintName: string;
  columns: string[];
  definition: string;
}

export type SchemaColumnRuleType = 'NOT_NULL' | 'DEFAULT';

export interface SchemaColumnRule {
  tableFqn: string;
  columnName: string;
  ruleType: SchemaColumnRuleType;
  expression?: string;
}

export interface SchemaSummary {
  schemaName: string;
  summary: string;
}

export interface SummaryCatalog {
  schemas: Record<string, string>;
  tables: Record<string, string>;
  businessKeyJoins?: BusinessKeyJoin[];
}

export interface SummaryCatalogSchemaEntry {
  schemaName: string;
  summary: string;
}

export interface SummaryCatalogTableEntry {
  tableFqn: string;
  description: string;
}

export type EmbeddedContextItemType = 'schema' | 'table';

export interface EmbeddedContextItem {
  itemType: EmbeddedContextItemType;
  itemKey: string;
  schemaName: string;
  description: string;
  metadataHash: string;
}

export interface SchemaContextGraph {
  tables: SchemaContextTable[];
  primaryKeys: SchemaPrimaryKey[];
  foreignKeys: SchemaForeignKey[];
  joinOptions: SchemaJoinOption[];
  uniqueKeys: SchemaUniqueKey[];
  checkConstraints: SchemaCheckConstraint[];
  exclusionConstraints: SchemaExclusionConstraint[];
  columnRules: SchemaColumnRule[];
  schemaSummaries: SchemaSummary[];
}

export type QueryComplexityLevel = 'simple' | 'complex';

export interface QueryComplexityProfile {
  level: QueryComplexityLevel;
  matchedCueIds: string[];
}

export interface AgentSqlOutput {
  sql: string;
  summary?: string;
}
