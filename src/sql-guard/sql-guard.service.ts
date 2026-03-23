import { Injectable } from '@nestjs/common';
import { Parser } from 'node-sql-parser';

import { EnvService } from '@common/config/env';
import { ERROR_CODES } from '@common/constants';
import { SchemaContextTable } from '@common/types';
import { normalizeWhitespace } from '@common/utils';

interface TableReference {
  alias: string;
  table: SchemaContextTable;
}

interface TableScope {
  tableReferences: TableReference[];
  scopeAliases: Set<string>;
}

@Injectable()
export class SqlGuardService {
  private readonly parser = new Parser();
  private readonly disallowedKeywordRegex =
    /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke)\b/i;

  constructor(private readonly envService: EnvService) {}

  validateAndNormalize(sql: string, availableTables: SchemaContextTable[]): string {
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
    const allowlistedTableFqns = availableTables.map((table) => table.tableFqn);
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

    const availableTableMap = new Map(
      availableTables.map((table) => [table.tableFqn.toLowerCase(), table]),
    );
    this.validateAndNormalizeColumnRefs(statement, availableTableMap, cteNames);

    const normalizedSql = this.parser.sqlify(statement, { database: 'postgresql' });
    return this.enforceLimit(normalizedSql, this.envService.config.MAX_SQL_LIMIT);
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

  private validateAndNormalizeColumnRefs(
    statement: any,
    availableTableMap: Map<string, SchemaContextTable>,
    parentCteNames: Set<string>,
  ): void {
    const cteNames = new Set(parentCteNames);
    const withClause = statement.with;
    if (withClause && Array.isArray(withClause)) {
      for (const item of withClause) {
        const name = this.getCteName(item);
        if (name) {
          cteNames.add(name);
        }
      }
    }

    const { tableReferences, scopeAliases } = this.getTableScope(
      statement,
      availableTableMap,
      cteNames,
    );
    const selectAliases = this.getSelectAliases(statement);

    this.walkAst(statement, (node) => {
      if (node?.type === 'select' && node !== statement) {
        this.validateAndNormalizeColumnRefs(node, availableTableMap, cteNames);
        return false;
      }

      if (node?.type !== 'column_ref') {
        return true;
      }

      const rawColumnName = this.getColumnName(node);
      if (!rawColumnName || rawColumnName === '*') {
        return true;
      }

      const rawTableName = typeof node.table === 'string' && node.table ? node.table : null;
      const resolvedColumn = this.resolveColumnReference(
        rawColumnName,
        rawTableName,
        tableReferences,
        scopeAliases,
        selectAliases,
      );

      if (!resolvedColumn) {
        return true;
      }

      if (!this.isQuotedIdentifier(node.column?.expr)) {
        node.column.expr = {
          type: 'double_quote_string',
          value: resolvedColumn,
        };
      } else {
        node.column.expr.value = resolvedColumn;
      }

      return true;
    });
  }

  private resolveColumnReference(
    rawColumnName: string,
    rawTableName: string | null,
    tableReferences: TableReference[],
    scopeAliases: Set<string>,
    selectAliases: Set<string>,
  ): string | null {
    if (!rawTableName && selectAliases.has(rawColumnName.toLowerCase())) {
      return null;
    }

    if (rawTableName) {
      const normalizedTableName = rawTableName.toLowerCase();
      const tableReference = tableReferences.find(
        (reference) => reference.alias === normalizedTableName,
      );

      if (tableReference) {
        return this.findMatchingColumnName(
          tableReference.table,
          rawColumnName,
          `${ERROR_CODES.SQL_UNKNOWN_COLUMN}:${tableReference.table.tableFqn}.${rawColumnName}`,
        );
      }

      if (scopeAliases.has(normalizedTableName)) {
        return null;
      }

      throw new Error(`${ERROR_CODES.SQL_UNKNOWN_COLUMN}:${rawTableName}.${rawColumnName}`);
    }

    const matchingColumnsByTable = new Map<
      string,
      { table: SchemaContextTable; columnName: string }
    >();
    for (const reference of tableReferences) {
      if (matchingColumnsByTable.has(reference.table.tableFqn)) {
        continue;
      }

      const columnName = reference.table.columns.find(
        (candidate) => candidate.toLowerCase() === rawColumnName.toLowerCase(),
      );
      if (!columnName) {
        continue;
      }

      matchingColumnsByTable.set(reference.table.tableFqn, {
        table: reference.table,
        columnName,
      });
    }
    const matchingColumns = Array.from(matchingColumnsByTable.values());

    if (!matchingColumns.length) {
      throw new Error(`${ERROR_CODES.SQL_UNKNOWN_COLUMN}:${rawColumnName}`);
    }

    if (matchingColumns.length > 1) {
      const matchingTableList = matchingColumns
        .map((match) => match.table.tableFqn)
        .sort((left, right) => left.localeCompare(right))
        .join(', ');
      throw new Error(
        `${ERROR_CODES.SQL_UNKNOWN_COLUMN}:ambiguous unqualified column reference "${rawColumnName}" across ${matchingTableList}`,
      );
    }

    return matchingColumns[0].columnName;
  }

  private findMatchingColumnName(
    table: SchemaContextTable,
    rawColumnName: string,
    errorMessage: string,
  ): string {
    const matchedColumn = table.columns.find(
      (columnName) => columnName.toLowerCase() === rawColumnName.toLowerCase(),
    );

    if (!matchedColumn) {
      throw new Error(errorMessage);
    }

    return matchedColumn;
  }

  private getTableScope(
    statement: any,
    availableTableMap: Map<string, SchemaContextTable>,
    cteNames: Set<string>,
  ): TableScope {
    const references: TableReference[] = [];
    const scopeAliases = new Set<string>();
    const fromClause = Array.isArray(statement.from) ? statement.from : [];

    for (const entry of fromClause) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const tableName =
        typeof entry.table === 'string' && entry.table ? entry.table.toLowerCase() : null;
      const schemaName =
        typeof entry.db === 'string' && entry.db ? entry.db.toLowerCase() : null;
      const aliasName =
        typeof entry.as === 'string' && entry.as
          ? entry.as.toLowerCase()
          : null;

      if (tableName) {
        scopeAliases.add(tableName);
      }
      if (aliasName) {
        scopeAliases.add(aliasName);
      }

      if (!tableName) {
        continue;
      }

      if (cteNames.has(tableName)) {
        continue;
      }

      if (!schemaName) {
        continue;
      }

      const table = availableTableMap.get(`${schemaName}.${tableName}`);
      if (!table) {
        continue;
      }

      references.push({ alias: tableName, table });
      if (aliasName && aliasName !== tableName) {
        references.push({ alias: aliasName, table });
      }
    }

    return {
      tableReferences: references,
      scopeAliases,
    };
  }

  private getSelectAliases(statement: any): Set<string> {
    const aliases = new Set<string>();
    const columns = Array.isArray(statement.columns) ? statement.columns : [];

    for (const column of columns) {
      if (typeof column?.as === 'string' && column.as) {
        aliases.add(column.as.toLowerCase());
      }
    }

    return aliases;
  }

  private getColumnName(node: any): string | null {
    const expr = node?.column?.expr;
    if (!expr || typeof expr !== 'object') {
      return null;
    }

    const value = typeof expr.value === 'string' ? expr.value : null;
    if (value) {
      return value;
    }

    return null;
  }

  private isQuotedIdentifier(expr: any): boolean {
    return expr?.type === 'double_quote_string';
  }

  private getCteName(item: any): string | null {
    const name = item?.name;
    if (typeof name === 'string') {
      return name.toLowerCase();
    }

    if (name && typeof name === 'object' && typeof name.value === 'string') {
      return name.value.toLowerCase();
    }

    return null;
  }

  private walkAst(node: unknown, visitor: (node: any) => boolean): void {
    if (!node || typeof node !== 'object') {
      return;
    }

    const shouldDescend = visitor(node);
    if (!shouldDescend) {
      return;
    }

    for (const value of Object.values(node as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          this.walkAst(item, visitor);
        }
        continue;
      }

      this.walkAst(value, visitor);
    }
  }
}
