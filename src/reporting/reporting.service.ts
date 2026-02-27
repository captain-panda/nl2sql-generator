import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';

import { EnvService } from '@common/config/env';
import { ERROR_CODES } from '@common/constants';
import { PostgresService, SchemaContextService } from '@common/data';
import { ReportExecuteResponse } from '@common/types';
import { getErrorMessage } from '@common/utils';

import { AgentService } from '../agent/agent.service';
import { SqlGuardService } from '../sql-guard/sql-guard.service';

@Injectable()
export class ReportingService {
  private readonly logger = new Logger(ReportingService.name);
  private readonly sqlGuardErrorCodes = [
    ERROR_CODES.SQL_NOT_SELECT,
    ERROR_CODES.SQL_MULTI_STATEMENT,
    ERROR_CODES.SQL_DISALLOWED_KEYWORDS,
    ERROR_CODES.SQL_DISALLOWED_TABLE,
    ERROR_CODES.SQL_TABLE_SCHEMA_REQUIRED,
    ERROR_CODES.SQL_EMPTY,
  ];

  constructor(
    private readonly envService: EnvService,
    private readonly schemaContextService: SchemaContextService,
    private readonly agentService: AgentService,
    private readonly sqlGuardService: SqlGuardService,
    private readonly postgresService: PostgresService,
  ) {}

  async execute(
    prompt: string,
    title?: string,
  ): Promise<ReportExecuteResponse> {
    if (this.envService.shouldLogPromptText) {
      this.logger.debug(`Prompt text: ${prompt}`);
    }

    try {
      const schemaContextStartMs = Date.now();
      const schemaContext = await this.schemaContextService.getContextForPrompt(prompt);
      const availableTables = schemaContext.tables;
      const selectedSchemas =
        this.schemaContextService.getSchemaNamesFromTables(availableTables);
      this.logger.debug(
        `Schema context resolved. durationMs=${Date.now() - schemaContextStartMs} selectedSchemas=${selectedSchemas.join(',') || 'none'} tableCount=${availableTables.length} primaryKeyCount=${schemaContext.primaryKeys.length} foreignKeyCount=${schemaContext.foreignKeys.length} uniqueKeyCount=${schemaContext.uniqueKeys.length} checkConstraintCount=${schemaContext.checkConstraints.length} exclusionConstraintCount=${schemaContext.exclusionConstraints.length} columnRuleCount=${schemaContext.columnRules.length} schemaSummaryCount=${schemaContext.schemaSummaries.length}`,
      );

      const sqlGenerationStartMs = Date.now();
      const agentOutput = await this.agentService.generateSql({
        prompt,
        title,
        availableTables,
        primaryKeys: schemaContext.primaryKeys,
        foreignKeys: schemaContext.foreignKeys,
        uniqueKeys: schemaContext.uniqueKeys,
        checkConstraints: schemaContext.checkConstraints,
        exclusionConstraints: schemaContext.exclusionConstraints,
        columnRules: schemaContext.columnRules,
        schemaSummaries: schemaContext.schemaSummaries,
      });
      this.logger.debug(
        `SQL generated. durationMs=${Date.now() - sqlGenerationStartMs} sql=${agentOutput.sql}`,
      );

      const sqlValidationStartMs = Date.now();
      const allowlistedTableFqns = availableTables.map(
        (table) => table.tableFqn,
      );
      const sql = this.sqlGuardService.validateAndNormalize(
        agentOutput.sql,
        allowlistedTableFqns,
      );
      this.logger.debug(
        `SQL validated. durationMs=${Date.now() - sqlValidationStartMs} allowlistedTableCount=${allowlistedTableFqns.length} normalizedSql=${sql}`,
      );

      const queryExecutionStartMs = Date.now();
      const queryResult = await this.postgresService.executeReportQuery(sql);
      this.logger.log(
        `Report query executed. durationMs=${Date.now() - queryExecutionStartMs} rowCount=${queryResult.rowCount}`,
      );
      if (this.envService.shouldLogResultRows) {
        this.logger.debug(`Result rows: ${JSON.stringify(queryResult.rows)}`);
      }

      this.logger.log(`Report execution completed.`);
      return {
        status: "COMPLETED",
        result: {
          summary:
            agentOutput.summary ??
            `Report generated successfully with ${queryResult.rowCount} rows.`,
          sql,
          rowCount: queryResult.rowCount,
          rows: queryResult.rows,
        },
      };
    } catch (error) {
      const message = getErrorMessage(error);
      if (this.isSqlGuardError(message)) {
        const errorCode = message.split(":")[0];
        throw new BadRequestException({
          errorCode,
          message,
        });
      }

      this.logger.error(
        `Report execution failed. message=${message}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new InternalServerErrorException({
        errorCode: ERROR_CODES.REPORT_EXECUTION_FAILED,
        message,
      });
    }
  }

  private isSqlGuardError(message: string): boolean {
    return this.sqlGuardErrorCodes.some(
      (errorCode) =>
        message === errorCode || message.startsWith(`${errorCode}:`),
    );
  }
}
