export type ReportJobStatus =
  | 'QUEUED'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'FAILED'
  | 'NOT_FOUND';

export interface ReportCreateResponse {
  jobId: string;
  status: 'QUEUED';
}

export interface ReportStatusResponse {
  jobId: string;
  status: ReportJobStatus;
  errorMessage: string | null;
  result: ReportResult | null;
}

export interface ReportJobPayload {
  jobId: string;
  prompt: string;
  title?: string;
}

export interface ReportResult {
  summary: string;
  sql: string;
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}

export type ReportJobResult = ReportResult;

export interface SchemaContextView {
  viewName: string;
  description: string;
}

export interface AgentSqlOutput {
  sql: string;
  summary?: string;
}
