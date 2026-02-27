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

export interface SchemaContextGraph {
  tables: SchemaContextTable[];
  primaryKeys: SchemaPrimaryKey[];
  foreignKeys: SchemaForeignKey[];
}

export interface AgentSqlOutput {
  sql: string;
  summary?: string;
}
