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
import { getErrorMessage } from '@common/utils';

import { AgentService } from '../agent/agent.service';
import { SqlGuardService } from '../sql-guard/sql-guard.service';

const phoenixTracer = trace.getTracer('nl2sql-report-generator');
const RETRYABLE_QUERY_EXECUTION_ERROR_CODES = new Set([
  '42601',
  '42702',
  '42703',
  '42803',
  '42804',
  '42846',
  '42883',
  '42P01',
  '42P10',
  '22P02',
  '22007',
  '22008',
]);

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
      const schemaContextStartMs = Date.now();
      const schemaContext = await this.schemaContextService.getContextForPrompt(prompt);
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
        const agentInput = {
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
        };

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
          let agentOutput = await this.agentService.generateSql(agentInput);
          this.logger.debug(
            `SQL generated. durationMs=${Date.now() - sqlGenerationStartMs} sql=${agentOutput.sql}`,
          );
          updatePhoenixSpan({
            rawSql: agentOutput.sql,
            summary: agentOutput.summary,
          });

          let executionAwareRetryConsumed = false;

          while (true) {
            let sql: string;

            try {
              const sqlValidationStartMs = Date.now();
              sql = this.sqlGuardService.validateAndNormalize(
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
            } catch (error) {
              const message = getErrorMessage(error);
              if (
                !executionAwareRetryConsumed &&
                !this.isConstraintViolationError(message)
              ) {
                executionAwareRetryConsumed = true;
                agentOutput = await this.repairAgentOutput({
                  agentInput,
                  agentOutput,
                  failureStage: 'sql_validation',
                  failureMessage: message,
                });
                updatePhoenixSpan({
                  rawSql: agentOutput.sql,
                  summary: agentOutput.summary,
                });
                continue;
              }

              throw error;
            }

            try {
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
              if (
                !executionAwareRetryConsumed &&
                this.isRetryableQueryExecutionError(error)
              ) {
                executionAwareRetryConsumed = true;
                agentOutput = await this.repairAgentOutput({
                  agentInput,
                  agentOutput,
                  failureStage: 'query_execution',
                  failureMessage: message,
                  normalizedSql: sql,
                });
                updatePhoenixSpan({
                  rawSql: agentOutput.sql,
                  summary: agentOutput.summary,
                });
                continue;
              }

              throw error;
            }
          }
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

  private isConstraintViolationError(message: string): boolean {
    return (
      message === ERROR_CODES.SQL_CONSTRAINT_VIOLATION ||
      message.startsWith(`${ERROR_CODES.SQL_CONSTRAINT_VIOLATION}:`)
    );
  }

  private isRetryableQueryExecutionError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }

    const maybePgError = error as { code?: unknown };
    return (
      typeof maybePgError.code === 'string' &&
      RETRYABLE_QUERY_EXECUTION_ERROR_CODES.has(maybePgError.code)
    );
  }

  private async repairAgentOutput(args: {
    agentInput: Parameters<AgentService['generateSql']>[0];
    agentOutput: Awaited<ReturnType<AgentService['generateSql']>>;
    failureStage: 'sql_validation' | 'query_execution';
    failureMessage: string;
    normalizedSql?: string;
  }): Promise<Awaited<ReturnType<AgentService['generateSql']>>> {
    this.logger.warn(
      `Execution-aware SQL repair triggered. failureStage=${args.failureStage} failureMessage=${args.failureMessage} normalizedSqlProvided=${Boolean(args.normalizedSql)}`,
    );

    const repairedOutput = await this.agentService.repairSql({
      ...args.agentInput,
      failedSql: args.agentOutput.sql,
      failureStage: args.failureStage,
      failureMessage: args.failureMessage,
      ...(args.normalizedSql ? { normalizedSql: args.normalizedSql } : {}),
    });

    this.logger.debug(
      `Execution-aware SQL repair completed. failureStage=${args.failureStage} repairedSql=${repairedOutput.sql}`,
    );

    return repairedOutput;
  }
}
