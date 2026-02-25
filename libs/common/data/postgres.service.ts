import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, QueryResult, QueryResultRow } from 'pg';

import { EnvService } from '@common/config/env';

@Injectable()
export class PostgresService implements OnModuleDestroy {
  private readonly logger = new Logger(PostgresService.name);
  private readonly pool: Pool;

  constructor(private readonly envService: EnvService) {
    const env = this.envService.config;
    this.pool = new Pool({
      host: env.PG_HOST,
      port: env.PG_PORT,
      database: env.PG_DATABASE,
      user: env.PG_USER,
      password: env.PG_PASSWORD,
      ssl: env.PG_SSL ? { rejectUnauthorized: false } : undefined,
      max: 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  async query<T extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, params);
  }

  async healthCheck(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async executeReportQuery(
    sql: string,
  ): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }> {
    const timeoutMs = this.envService.config.PG_QUERY_TIMEOUT_MS;
    const client = await this.pool.connect();
    const startMs = Date.now();
    this.logger.debug(
      `Executing report query. sqlLength=${sql.length} timeoutMs=${timeoutMs}`,
    );

    try {
      await client.query('BEGIN');
      await client.query('SET TRANSACTION READ ONLY');
      await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);

      const result = await client.query<Record<string, unknown>>(sql);

      await client.query('COMMIT');
      const durationMs = Date.now() - startMs;
      this.logger.debug(
        `Report query completed. durationMs=${durationMs} rowCount=${result.rowCount ?? result.rows.length}`,
      );
      return {
        rows: result.rows,
        rowCount: result.rowCount ?? result.rows.length,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      this.logger.error(
        `Report query failed after ${Date.now() - startMs}ms`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    } finally {
      client.release();
    }
  }
}
