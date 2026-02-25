import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Job } from 'bullmq';

import { REPORT_GENERATE_JOB, REPORT_QUEUE_NAME } from '@common/constants';
import { PostgresService, SchemaContextService } from '@common/data';
import { ReportJobPayload, ReportJobResult } from '@common/types';

import { AgentService } from '../agent/agent.service';
import { SqlGuardService } from '../sql-guard/sql-guard.service';

@Injectable()
@Processor(REPORT_QUEUE_NAME)
export class ReportingProcessor extends WorkerHost {
  constructor(
    private readonly schemaContextService: SchemaContextService,
    private readonly agentService: AgentService,
    private readonly sqlGuardService: SqlGuardService,
    private readonly postgresService: PostgresService,
  ) {
    super();
  }

  async process(
    job: Job<ReportJobPayload, ReportJobResult, string>,
  ): Promise<ReportJobResult> {
    if (job.name !== REPORT_GENERATE_JOB) {
      throw new Error(`Unsupported job name: ${job.name}`);
    }

    const relevantViews = await this.schemaContextService.getRelevantViews(
      job.data.prompt,
    );

    const agentOutput = await this.agentService.generateSql({
      prompt: job.data.prompt,
      title: job.data.title,
      relevantViews,
    });

    const allowlistedViews = this.schemaContextService.getAllowlistedViews();
    const sql = this.sqlGuardService.validateAndNormalize(
      agentOutput.sql,
      allowlistedViews,
    );

    const queryResult = await this.postgresService.executeReportQuery(sql);

    return {
      summary:
        agentOutput.summary ??
        `Report generated successfully with ${queryResult.rowCount} rows.`,
      sql,
      rowCount: queryResult.rowCount,
      rows: queryResult.rows,
    };
  }
}
