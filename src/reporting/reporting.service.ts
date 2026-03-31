import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { SpanStatusCode, trace } from '@arizeai/phoenix-otel';

import { EnvService } from '@common/config/env';
import { ERROR_CODES } from '@common/constants';
import { PostgresService, SchemaContextService } from '@common/data';
import {
  PHOENIX_EVAL_SPAN_NAME,
  buildPhoenixEvalRequestText,
  buildPhoenixEvalSchemaContextText,
  buildPhoenixEvalSpanAttributes,
  createBasePhoenixEvalRecord,
} from '@common/evals/phoenix-eval';
import { ReportExecuteResponse } from '@common/types';
import { classifyPromptComplexity, getErrorMessage } from '@common/utils';

import { AgentService } from '../agent/agent.service';
import { SqlGuardService } from '../sql-guard/sql-guard.service';

const phoenixTracer = trace.getTracer('nl2sql-report-generator');

@Injectable()
export class ReportingService {
  private readonly logger = new Logger(ReportingService.name);
  private readonly sqlGuardErrorCodes = [
    ERROR_CODES.SQL_NOT_SELECT,
    ERROR_CODES.SQL_MULTI_STATEMENT,
    ERROR_CODES.SQL_DISALLOWED_KEYWORDS,
    ERROR_CODES.SQL_DISALLOWED_TABLE,
    ERROR_CODES.SQL_UNKNOWN_COLUMN,
    ERROR_CODES.SQL_TABLE_SCHEMA_REQUIRED,
    ERROR_CODES.SQL_EMPTY,
    ERROR_CODES.SQL_CONSTRAINT_VIOLATION,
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
      const queryComplexityProfile = classifyPromptComplexity(prompt);
      const schemaContextStartMs = Date.now();
      const schemaContext = await this.schemaContextService.getContextForPrompt(
        prompt,
        queryComplexityProfile,
      );
      const availableTables = schemaContext.tables;
      const selectedSchemas =
        this.schemaContextService.getSchemaNamesFromTables(availableTables);
      this.logger.debug(
        `Schema context resolved. durationMs=${Date.now() - schemaContextStartMs} selectedSchemas=${selectedSchemas.join(',') || 'none'} tableCount=${availableTables.length} primaryKeyCount=${schemaContext.primaryKeys.length} foreignKeyCount=${schemaContext.foreignKeys.length} uniqueKeyCount=${schemaContext.uniqueKeys.length} checkConstraintCount=${schemaContext.checkConstraints.length} exclusionConstraintCount=${schemaContext.exclusionConstraints.length} columnRuleCount=${schemaContext.columnRules.length} schemaSummaryCount=${schemaContext.schemaSummaries.length}`,
      );

      const requestText = buildPhoenixEvalRequestText(prompt);
      const schemaContextText = buildPhoenixEvalSchemaContextText({
        availableTables,
        schemaSummaries: schemaContext.schemaSummaries,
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
          reportTitle: title,
          selectedSchemas,
          selectedTableCount: availableTables.length,
        },
      );

      return await phoenixTracer.startActiveSpan(PHOENIX_EVAL_SPAN_NAME, async (span) => {
        let latestRawSql: string | undefined;
        let latestNormalizedSql: string | undefined;
        let latestSummary: string | undefined;

        const updatePhoenixSpan = (attributes?: {
          rawSql?: string;
          normalizedSql?: string;
          summary?: string;
          success?: boolean;
          errorMessage?: string;
        }) => {
          if (attributes?.rawSql !== undefined) {
            latestRawSql = attributes.rawSql;
          }

          if (attributes?.normalizedSql !== undefined) {
            latestNormalizedSql = attributes.normalizedSql;
          }

          if (attributes?.summary !== undefined) {
            latestSummary = attributes.summary;
          }

          span.setAttributes(
            buildPhoenixEvalSpanAttributes({
              ...phoenixEvalRecord,
              rawSql: latestRawSql,
              normalizedSql: latestNormalizedSql,
              summary: latestSummary,
              success: attributes?.success,
              errorMessage: attributes?.errorMessage,
            }),
          );
        };

        updatePhoenixSpan();

        try {
          const sqlGenerationStartMs = Date.now();
          const agentOutput = await this.agentService.generateSql({
            prompt,
            title,
            queryComplexityProfile,
            availableTables,
            primaryKeys: schemaContext.primaryKeys,
            foreignKeys: schemaContext.foreignKeys,
            joinOptions: schemaContext.joinOptions,
            uniqueKeys: schemaContext.uniqueKeys,
            checkConstraints: schemaContext.checkConstraints,
            exclusionConstraints: schemaContext.exclusionConstraints,
            columnRules: schemaContext.columnRules,
            schemaSummaries: schemaContext.schemaSummaries,
          });
          this.logger.debug(
            `SQL generated. durationMs=${Date.now() - sqlGenerationStartMs} sql=${agentOutput.sql}`,
          );
          updatePhoenixSpan({
            rawSql: agentOutput.sql,
            summary: agentOutput.summary,
          });

          const sqlValidationStartMs = Date.now();
          const sql = this.sqlGuardService.validateAndNormalize(
            agentOutput.sql,
            availableTables,
          );
          this.logger.debug(
            `SQL validated. durationMs=${Date.now() - sqlValidationStartMs} allowlistedTableCount=${availableTables.length} normalizedSql=${sql}`,
          );
          updatePhoenixSpan({
            normalizedSql: sql,
            success: true,
          });

          const queryExecutionStartMs = Date.now();
          const queryResult = await this.postgresService.executeReportQuery(sql);
          this.logger.log(
            `Report query executed. durationMs=${Date.now() - queryExecutionStartMs} rowCount=${queryResult.rowCount}`,
          );
          if (this.envService.shouldLogResultRows) {
            this.logger.debug(`Result rows: ${JSON.stringify(queryResult.rows)}`);
          }

          span.setStatus({ code: SpanStatusCode.OK });
          this.logger.log(`Report execution completed.`);
          return {
            status: 'COMPLETED' as const,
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
          updatePhoenixSpan({
            success: false,
            errorMessage: message,
          });
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message,
          });
          throw error;
        } finally {
          span.end();
        }
      });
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
