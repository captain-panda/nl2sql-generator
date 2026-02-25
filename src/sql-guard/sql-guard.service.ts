import { Injectable } from '@nestjs/common';
import { Parser } from 'node-sql-parser';

import { EnvService } from '@common/config/env';
import { ERROR_CODES } from '@common/constants';
import { normalizeWhitespace } from '@common/utils';

@Injectable()
export class SqlGuardService {
  private readonly parser = new Parser();
  private readonly disallowedKeywordRegex =
    /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke)\b/i;

  constructor(private readonly envService: EnvService) {}

  validateAndNormalize(sql: string, allowlistedTableFqns: string[]): string {
    const trimmed = sql.trim().replace(/;+\s*$/, '');

    if (!trimmed) {
      throw new Error(ERROR_CODES.SQL_EMPTY);
    }

    if (this.disallowedKeywordRegex.test(trimmed)) {
      throw new Error(ERROR_CODES.SQL_DISALLOWED_KEYWORDS);
    }

    const ast = this.parser.astify(trimmed, { database: 'postgresql' });
    if (Array.isArray(ast) && ast.length !== 1) {
      throw new Error(ERROR_CODES.SQL_MULTI_STATEMENT);
    }

    const statement = Array.isArray(ast) ? ast[0] : ast;
    if (!statement || (statement as { type?: string }).type !== 'select') {
      throw new Error(ERROR_CODES.SQL_NOT_SELECT);
    }

    const cteNames = this.getCteNames(statement);
    const allowed = new Set(allowlistedTableFqns.map((table) => table.toLowerCase()));

    const tableList = this.parser.tableList(trimmed, { database: 'postgresql' });
    for (const tableRef of tableList) {
      const parts = tableRef
        .split('::')
        .map((part) => part.replace(/"/g, '').toLowerCase());
      const schemaName = parts.at(-2);
      const tableName = parts.at(-1);

      if (!tableName) {
        continue;
      }

      if (cteNames.has(tableName)) {
        continue;
      }

      if (!schemaName || schemaName === 'null') {
        throw new Error(`${ERROR_CODES.SQL_TABLE_SCHEMA_REQUIRED}:${tableName}`);
      }

      const tableFqn = `${schemaName}.${tableName}`;
      if (!allowed.has(tableFqn)) {
        throw new Error(`${ERROR_CODES.SQL_DISALLOWED_TABLE}:${tableFqn}`);
      }
    }

    return this.enforceLimit(trimmed, this.envService.config.MAX_SQL_LIMIT);
  }

  private getCteNames(statement: any): Set<string> {
    const result = new Set<string>();
    const withClause = statement.with;

    if (!withClause || !Array.isArray(withClause)) {
      return result;
    }

    for (const item of withClause) {
      if (typeof item !== 'object' || item === null) {
        continue;
      }

      const name = (item as { name?: { value?: string } | string }).name;
      if (typeof name === 'string') {
        result.add(name.toLowerCase());
        continue;
      }

      if (name && typeof name === 'object' && 'value' in name) {
        const value = (name as { value?: string }).value;
        if (value) {
          result.add(value.toLowerCase());
        }
      }
    }

    return result;
  }

  private enforceLimit(sql: string, maxLimit: number): string {
    const limitNumberRegex = /\blimit\s+(\d+)\b/i;

    if (limitNumberRegex.test(sql)) {
      return normalizeWhitespace(
        sql.replace(limitNumberRegex, (_match, limitValue: string) => {
          const boundedLimit = Math.min(Number(limitValue), maxLimit);
          return `LIMIT ${boundedLimit}`;
        }),
      );
    }

    if (/\blimit\s+all\b/i.test(sql)) {
      return normalizeWhitespace(sql.replace(/\blimit\s+all\b/i, `LIMIT ${maxLimit}`));
    }

    return normalizeWhitespace(`${sql} LIMIT ${maxLimit}`);
  }
}
