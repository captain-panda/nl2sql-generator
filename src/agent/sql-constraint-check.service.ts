import { Injectable, Logger } from '@nestjs/common';
import { Parser } from 'node-sql-parser';

import { SchemaContextTable, SchemaForeignKey } from '@common/types';
import { getErrorMessage } from '@common/utils';

export type SqlConstraintViolationCode =
  | 'FK_COMPOSITE_PARTIAL_JOIN'
  | 'FK_COLUMN_MISMATCH'
  | 'INVALID_NULL_COMPARISON'
  | 'JOIN_TYPE_MISMATCH';

export interface SqlConstraintViolation {
  code: SqlConstraintViolationCode;
  message: string;
}

interface SqlColumnReference {
  tableAlias: string | null;
  columnName: string;
  castType: string | null;
}

interface SqlColumnEquality {
  left: SqlColumnReference;
  right: SqlColumnReference;
}

type TypeFamily =
  | 'numeric'
  | 'string'
  | 'uuid'
  | 'boolean'
  | 'temporal'
  | 'json'
  | 'other'
  | 'unknown';

@Injectable()
export class SqlConstraintCheckService {
  private readonly logger = new Logger(SqlConstraintCheckService.name);
  private readonly parser = new Parser();

  checkSql(
    sql: string,
    foreignKeys: SchemaForeignKey[],
    availableTables: SchemaContextTable[],
  ): SqlConstraintViolation[] {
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
    this.collectJoinTypeMismatchViolations(
      columnEqualities,
      aliases,
      availableTables,
      violations,
    );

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

  private collectJoinTypeMismatchViolations(
    columnEqualities: SqlColumnEquality[],
    aliases: Map<string, string>,
    availableTables: SchemaContextTable[],
    violations: SqlConstraintViolation[],
  ): void {
    const availableTableMap = new Map(
      availableTables.map((table) => [table.tableFqn.toLowerCase(), table]),
    );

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

      const leftTable = availableTableMap.get(leftTableFqn);
      const rightTable = availableTableMap.get(rightTableFqn);
      if (!leftTable || !rightTable) {
        continue;
      }

      const leftBaseType = this.resolveColumnType(leftTable, equality.left.columnName);
      const rightBaseType = this.resolveColumnType(rightTable, equality.right.columnName);
      if (!leftBaseType || !rightBaseType) {
        continue;
      }

      const leftEffectiveType = this.normalizeTypeName(equality.left.castType ?? leftBaseType);
      const rightEffectiveType = this.normalizeTypeName(
        equality.right.castType ?? rightBaseType,
      );

      if (this.areTypesComparable(leftEffectiveType, rightEffectiveType)) {
        continue;
      }

      const leftExpression = this.renderColumnReference(
        equality.left.tableAlias,
        this.resolveColumnName(leftTable, equality.left.columnName) ?? equality.left.columnName,
      );
      const rightExpression = this.renderColumnReference(
        equality.right.tableAlias,
        this.resolveColumnName(rightTable, equality.right.columnName) ?? equality.right.columnName,
      );
      const suggestion = this.buildTypeMismatchSuggestion(
        equality,
        leftTable,
        rightTable,
        leftEffectiveType,
        rightEffectiveType,
      );
      const suggestionSuffix = suggestion ? ` ${suggestion}` : '';

      violations.push({
        code: 'JOIN_TYPE_MISMATCH',
        message: `Column comparison ${leftExpression} = ${rightExpression} is incompatible (${leftEffectiveType} vs ${rightEffectiveType}).${suggestionSuffix}`,
      });
    }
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

  private extractColumnReference(
    node: any,
    inheritedCastType: string | null = null,
  ): SqlColumnReference | null {
    if (!node || typeof node !== 'object') {
      return null;
    }

    if (node.type === 'cast') {
      const castType = this.extractCastType(node);
      return this.extractColumnReference(node.expr, castType ?? inheritedCastType);
    }

    if (node.type !== 'column_ref') {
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
      castType: inheritedCastType,
    };
  }

  private extractCastType(node: any): string | null {
    const target = node?.target;
    if (Array.isArray(target) && target.length > 0) {
      const maybeType = target[0]?.dataType;
      if (typeof maybeType === 'string' && maybeType.trim()) {
        return this.normalizeTypeName(maybeType);
      }
    }

    if (target && typeof target === 'object') {
      const maybeType = (target as { dataType?: unknown }).dataType;
      if (typeof maybeType === 'string' && maybeType.trim()) {
        return this.normalizeTypeName(maybeType);
      }
    }

    return null;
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

  private resolveColumnType(table: SchemaContextTable, rawColumnName: string): string | null {
    for (const [columnName, columnType] of Object.entries(table.columnTypes ?? {})) {
      if (columnName.toLowerCase() === rawColumnName.toLowerCase()) {
        return this.normalizeTypeName(columnType);
      }
    }

    return null;
  }

  private resolveColumnName(table: SchemaContextTable, rawColumnName: string): string | null {
    return (
      table.columns.find(
        (columnName) => columnName.toLowerCase() === rawColumnName.toLowerCase(),
      ) ?? null
    );
  }

  private normalizeTypeName(typeName: string): string {
    const normalized = typeName.toLowerCase().replace(/\s+/g, ' ').trim();
    const withoutArray = normalized.endsWith('[]')
      ? normalized.slice(0, -2)
      : normalized;

    if (
      withoutArray === 'character varying' ||
      withoutArray === 'varchar' ||
      withoutArray === 'character' ||
      withoutArray === 'char' ||
      withoutArray === 'bpchar' ||
      withoutArray === 'citext'
    ) {
      return 'text';
    }

    if (withoutArray === 'int2') {
      return 'smallint';
    }

    if (withoutArray === 'int4') {
      return 'integer';
    }

    if (withoutArray === 'int8') {
      return 'bigint';
    }

    if (withoutArray === 'float4') {
      return 'real';
    }

    if (withoutArray === 'float8') {
      return 'double precision';
    }

    if (withoutArray === 'bool') {
      return 'boolean';
    }

    if (withoutArray === 'timestamptz') {
      return 'timestamp with time zone';
    }

    if (withoutArray === 'timestamp') {
      return 'timestamp without time zone';
    }

    return withoutArray;
  }

  private areTypesComparable(leftType: string, rightType: string): boolean {
    if (!leftType || !rightType) {
      return true;
    }

    if (leftType === rightType) {
      return true;
    }

    const leftFamily = this.getTypeFamily(leftType);
    const rightFamily = this.getTypeFamily(rightType);
    if (leftFamily === 'unknown' || rightFamily === 'unknown') {
      return true;
    }

    return leftFamily === rightFamily && leftFamily !== 'other';
  }

  private getTypeFamily(typeName: string): TypeFamily {
    switch (typeName) {
      case 'smallint':
      case 'integer':
      case 'bigint':
      case 'numeric':
      case 'decimal':
      case 'real':
      case 'double precision':
      case 'money':
      case 'smallserial':
      case 'serial':
      case 'bigserial':
        return 'numeric';
      case 'text':
      case 'name':
        return 'string';
      case 'uuid':
        return 'uuid';
      case 'boolean':
        return 'boolean';
      case 'date':
      case 'time':
      case 'time without time zone':
      case 'time with time zone':
      case 'timestamp without time zone':
      case 'timestamp with time zone':
        return 'temporal';
      case 'json':
      case 'jsonb':
        return 'json';
      default:
        return typeName ? 'other' : 'unknown';
    }
  }

  private buildTypeMismatchSuggestion(
    equality: SqlColumnEquality,
    leftTable: SchemaContextTable,
    rightTable: SchemaContextTable,
    leftType: string,
    rightType: string,
  ): string {
    const rightSameNameColumn = this.resolveColumnName(
      rightTable,
      equality.left.columnName,
    );
    if (
      rightSameNameColumn &&
      rightSameNameColumn.toLowerCase() !== equality.right.columnName.toLowerCase()
    ) {
      const rightSameNameType =
        this.resolveColumnType(rightTable, rightSameNameColumn) ?? rightType;
      const leftExpression = this.renderColumnReferenceWithCast(
        equality.left.tableAlias,
        this.resolveColumnName(leftTable, equality.left.columnName) ??
          equality.left.columnName,
        leftType,
        rightSameNameType,
      );
      const rightExpression = this.renderColumnReference(
        equality.right.tableAlias,
        rightSameNameColumn,
      );

      return `Try ${leftExpression} = ${rightExpression} instead of generic id joins.`;
    }

    const leftSameNameColumn = this.resolveColumnName(
      leftTable,
      equality.right.columnName,
    );
    if (
      leftSameNameColumn &&
      leftSameNameColumn.toLowerCase() !== equality.left.columnName.toLowerCase()
    ) {
      const leftSameNameType =
        this.resolveColumnType(leftTable, leftSameNameColumn) ?? leftType;
      const leftExpression = this.renderColumnReference(
        equality.left.tableAlias,
        leftSameNameColumn,
      );
      const rightExpression = this.renderColumnReferenceWithCast(
        equality.right.tableAlias,
        this.resolveColumnName(rightTable, equality.right.columnName) ??
          equality.right.columnName,
        rightType,
        leftSameNameType,
      );

      return `Try ${leftExpression} = ${rightExpression} instead of generic id joins.`;
    }

    return '';
  }

  private renderColumnReference(tableAlias: string | null, columnName: string): string {
    if (!tableAlias) {
      return this.formatSqlIdentifier(columnName);
    }

    return `${tableAlias}.${this.formatSqlIdentifier(columnName)}`;
  }

  private renderColumnReferenceWithCast(
    tableAlias: string | null,
    columnName: string,
    sourceType: string,
    targetType: string,
  ): string {
    const baseExpression = this.renderColumnReference(tableAlias, columnName);
    if (this.areTypesComparable(sourceType, targetType)) {
      return baseExpression;
    }

    const castType = this.castTargetForType(targetType);
    return castType ? `${baseExpression}::${castType}` : baseExpression;
  }

  private castTargetForType(targetType: string): string | null {
    switch (this.getTypeFamily(targetType)) {
      case 'string':
        return 'text';
      case 'numeric':
        return 'numeric';
      case 'uuid':
        return 'uuid';
      case 'boolean':
        return 'boolean';
      case 'temporal':
        return targetType === 'date' ? 'date' : 'timestamp';
      default:
        return null;
    }
  }

  private formatSqlIdentifier(identifier: string): string {
    return /^[a-z_][a-z0-9_]*$/.test(identifier)
      ? identifier
      : `"${identifier.replace(/"/g, '""')}"`;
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
