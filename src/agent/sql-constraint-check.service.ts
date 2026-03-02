import { Injectable, Logger } from '@nestjs/common';
import { Parser } from 'node-sql-parser';

import { SchemaForeignKey } from '@common/types';
import { getErrorMessage } from '@common/utils';

export type SqlConstraintViolationCode =
  | 'FK_COMPOSITE_PARTIAL_JOIN'
  | 'FK_COLUMN_MISMATCH'
  | 'INVALID_NULL_COMPARISON';

export interface SqlConstraintViolation {
  code: SqlConstraintViolationCode;
  message: string;
}

interface SqlColumnReference {
  tableAlias: string | null;
  columnName: string;
}

interface SqlColumnEquality {
  left: SqlColumnReference;
  right: SqlColumnReference;
}

@Injectable()
export class SqlConstraintCheckService {
  private readonly logger = new Logger(SqlConstraintCheckService.name);
  private readonly parser = new Parser();

  checkSql(sql: string, foreignKeys: SchemaForeignKey[]): SqlConstraintViolation[] {
    let statement: any;

    try {
      const ast = this.parser.astify(sql, { database: 'postgresql' });
      statement = Array.isArray(ast) ? ast[0] : ast;
    } catch (error) {
      this.logger.warn(
        `Constraint checks skipped because SQL parsing failed: ${getErrorMessage(error)}`,
      );
      return [];
    }

    if (!statement || typeof statement !== 'object') {
      return [];
    }

    const aliases = this.buildAliasToTableMap(statement);
    const columnEqualities = this.collectColumnEqualities(statement);
    const violations: SqlConstraintViolation[] = [];

    this.collectInvalidNullComparisonViolations(statement, violations);
    this.collectForeignKeyViolations(columnEqualities, aliases, foreignKeys, violations);

    return this.deduplicateViolations(violations);
  }

  private collectForeignKeyViolations(
    columnEqualities: SqlColumnEquality[],
    aliases: Map<string, string>,
    foreignKeys: SchemaForeignKey[],
    violations: SqlConstraintViolation[],
  ): void {
    for (const foreignKey of foreignKeys) {
      const joinsByAliasPair = new Map<string, Array<{ fromColumn: string; toColumn: string }>>();

      for (const equality of columnEqualities) {
        const leftAlias = equality.left.tableAlias;
        const rightAlias = equality.right.tableAlias;
        if (!leftAlias || !rightAlias) {
          continue;
        }

        const leftTableFqn = aliases.get(leftAlias);
        const rightTableFqn = aliases.get(rightAlias);
        if (!leftTableFqn || !rightTableFqn) {
          continue;
        }

        if (
          leftTableFqn === foreignKey.fromTableFqn &&
          rightTableFqn === foreignKey.toTableFqn
        ) {
          const joinKey = `${leftAlias}|${rightAlias}`;
          const existing = joinsByAliasPair.get(joinKey) ?? [];
          existing.push({
            fromColumn: equality.left.columnName,
            toColumn: equality.right.columnName,
          });
          joinsByAliasPair.set(joinKey, existing);
          continue;
        }

        if (
          leftTableFqn === foreignKey.toTableFqn &&
          rightTableFqn === foreignKey.fromTableFqn
        ) {
          const joinKey = `${rightAlias}|${leftAlias}`;
          const existing = joinsByAliasPair.get(joinKey) ?? [];
          existing.push({
            fromColumn: equality.right.columnName,
            toColumn: equality.left.columnName,
          });
          joinsByAliasPair.set(joinKey, existing);
        }
      }

      for (const [aliasPair, joinPairs] of joinsByAliasPair.entries()) {
        const [fromAlias, toAlias] = aliasPair.split('|');
        this.addForeignKeyViolationsForAliasPair(
          foreignKey,
          fromAlias,
          toAlias,
          joinPairs,
          violations,
        );
      }
    }
  }

  private addForeignKeyViolationsForAliasPair(
    foreignKey: SchemaForeignKey,
    fromAlias: string,
    toAlias: string,
    joinPairs: Array<{ fromColumn: string; toColumn: string }>,
    violations: SqlConstraintViolation[],
  ): void {
    const expectedPairs = foreignKey.fromColumns.map((fromColumn, index) => ({
      fromColumn: fromColumn.toLowerCase(),
      toColumn: foreignKey.toColumns[index]?.toLowerCase() ?? '',
    }));
    const expectedPairKeys = new Set(
      expectedPairs.map((pair) => this.pairToKey(pair.fromColumn, pair.toColumn)),
    );
    const fromColumnSet = new Set(
      foreignKey.fromColumns.map((column) => column.toLowerCase()),
    );
    const toColumnSet = new Set(
      foreignKey.toColumns.map((column) => column.toLowerCase()),
    );

    const matchedPairs = new Set<string>();
    const mismatchedPairs = new Set<string>();

    for (const pair of joinPairs) {
      const fromColumn = pair.fromColumn.toLowerCase();
      const toColumn = pair.toColumn.toLowerCase();
      const pairKey = this.pairToKey(fromColumn, toColumn);

      if (expectedPairKeys.has(pairKey)) {
        matchedPairs.add(pairKey);
        continue;
      }

      if (fromColumnSet.has(fromColumn) || toColumnSet.has(toColumn)) {
        mismatchedPairs.add(`${fromColumn}=${toColumn}`);
      }
    }

    if (
      foreignKey.fromColumns.length > 1 &&
      matchedPairs.size > 0 &&
      matchedPairs.size < expectedPairKeys.size
    ) {
      violations.push({
        code: 'FK_COMPOSITE_PARTIAL_JOIN',
        message: `Constraint ${foreignKey.constraintName} between ${foreignKey.fromTableFqn}(${fromAlias}) and ${foreignKey.toTableFqn}(${toAlias}) is partially joined (${matchedPairs.size}/${expectedPairKeys.size} key pairs).`,
      });
    }

    if (mismatchedPairs.size > 0) {
      violations.push({
        code: 'FK_COLUMN_MISMATCH',
        message: `Constraint ${foreignKey.constraintName} between ${foreignKey.fromTableFqn}(${fromAlias}) and ${foreignKey.toTableFqn}(${toAlias}) has mismatched join pair(s): ${Array.from(mismatchedPairs).join(', ')}.`,
      });
    }
  }

  private pairToKey(fromColumn: string, toColumn: string): string {
    return `${fromColumn}->${toColumn}`;
  }

  private collectInvalidNullComparisonViolations(
    statement: any,
    violations: SqlConstraintViolation[],
  ): void {
    this.walkAst(statement, (node) => {
      if (!this.isBinaryExpression(node)) {
        return;
      }

      const operator = (node.operator ?? '').toString().toUpperCase();
      if (operator !== '=' && operator !== '!=' && operator !== '<>') {
        return;
      }

      const leftIsNull = this.isNullLiteral(node.left);
      const rightIsNull = this.isNullLiteral(node.right);
      if (!leftIsNull && !rightIsNull) {
        return;
      }

      violations.push({
        code: 'INVALID_NULL_COMPARISON',
        message: `Invalid NULL comparison detected with operator ${operator}. Use IS NULL or IS NOT NULL instead.`,
      });
    });
  }

  private collectColumnEqualities(statement: any): SqlColumnEquality[] {
    const equalities: SqlColumnEquality[] = [];

    this.walkAst(statement, (node) => {
      if (!this.isBinaryExpression(node) || (node.operator ?? '').toString() !== '=') {
        return;
      }

      const leftRef = this.extractColumnReference(node.left);
      const rightRef = this.extractColumnReference(node.right);
      if (!leftRef || !rightRef) {
        return;
      }

      equalities.push({
        left: leftRef,
        right: rightRef,
      });
    });

    return equalities;
  }

  private buildAliasToTableMap(statement: any): Map<string, string> {
    const aliases = new Map<string, string>();

    this.walkAst(statement?.from, (node) => {
      if (!node || typeof node !== 'object' || !('table' in node)) {
        return;
      }

      const maybeTable = (node as { table?: unknown }).table;
      const maybeSchema = (node as { db?: unknown }).db;
      if (typeof maybeTable !== 'string' || typeof maybeSchema !== 'string') {
        return;
      }

      const tableFqn = `${maybeSchema}.${maybeTable}`.replace(/"/g, '').toLowerCase();
      const tableAliasValue = (node as { as?: unknown }).as;
      const tableAlias =
        typeof tableAliasValue === 'string' && tableAliasValue
          ? tableAliasValue.toLowerCase()
          : maybeTable.toLowerCase();

      aliases.set(tableAlias, tableFqn);
      aliases.set(maybeTable.toLowerCase(), tableFqn);
    });

    return aliases;
  }

  private extractColumnReference(node: any): SqlColumnReference | null {
    if (!node || typeof node !== 'object' || node.type !== 'column_ref') {
      return null;
    }

    const columnName = this.extractColumnName(node.column);
    if (!columnName) {
      return null;
    }

    const rawAlias =
      typeof node.table === 'string' && node.table ? node.table.toLowerCase() : null;

    return {
      tableAlias: rawAlias,
      columnName,
    };
  }

  private extractColumnName(column: unknown): string | null {
    if (typeof column === 'string' && column) {
      return column.toLowerCase();
    }

    if (!column || typeof column !== 'object') {
      return null;
    }

    const value = (column as { value?: unknown }).value;
    if (typeof value === 'string' && value) {
      return value.toLowerCase();
    }

    const exprValue = (column as { expr?: { value?: unknown } }).expr?.value;
    if (typeof exprValue === 'string' && exprValue) {
      return exprValue.toLowerCase();
    }

    return null;
  }

  private isNullLiteral(node: any): boolean {
    return node && typeof node === 'object' && node.type === 'null';
  }

  private isBinaryExpression(node: any): node is {
    type: string;
    operator: string;
    left: any;
    right: any;
  } {
    return (
      Boolean(node) &&
      typeof node === 'object' &&
      node.type === 'binary_expr' &&
      typeof node.operator === 'string'
    );
  }

  private walkAst(node: any, visit: (node: any) => void): void {
    if (node === null || node === undefined) {
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) {
        this.walkAst(item, visit);
      }
      return;
    }

    if (typeof node !== 'object') {
      return;
    }

    visit(node);

    for (const value of Object.values(node)) {
      this.walkAst(value, visit);
    }
  }

  private deduplicateViolations(
    violations: SqlConstraintViolation[],
  ): SqlConstraintViolation[] {
    const seen = new Set<string>();
    const deduped: SqlConstraintViolation[] = [];

    for (const violation of violations) {
      const key = `${violation.code}|${violation.message}`;
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      deduped.push(violation);
    }

    return deduped;
  }
}
