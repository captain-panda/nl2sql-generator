import dotenv from 'dotenv';
dotenv.config();

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { EnvService } from '@common/config/env';
import { PostgresService } from '@common/data/postgres.service';
import { TableCatalogService } from '@common/data/table-catalog.service';
import {
  SchemaContextTable,
  SchemaForeignKey,
  SchemaPrimaryKey,
  SchemaContextGraph,
} from '@common/types';
import { SqlGuardService } from '../src/sql-guard/sql-guard.service';

const TARGET_SIZE = 600;
const PROFILE_CONCURRENCY = 8;
const VALIDATION_CONCURRENCY = 6;
const SAMPLE_ROW_LIMIT = 5;
const ROW_PREVIEW_LIMIT = 10;
const MAX_SELECTED_PER_TABLE = 3;

type Difficulty = 'easy' | 'medium' | 'hard';
type Pattern =
  | 'count_all'
  | 'simple_select'
  | 'filter_eq'
  | 'comparison_filter'
  | 'order_limit'
  | 'agg_avg'
  | 'agg_sum'
  | 'minmax'
  | 'distinct'
  | 'group_by_count'
  | 'group_by_having'
  | 'null_check'
  | 'string_match'
  | 'subquery_max'
  | 'join_simple'
  | 'join_agg'
  | 'multi_join';

interface DatasetRecord {
  prompt: string;
  sql: string;
}

interface Candidate {
  prompt: string;
  sql: string;
  pattern: Pattern;
  difficulty: Difficulty;
  schemaName: string;
  tablesUsed: string[];
}

interface ValidCandidate extends Candidate {
  normalizedSql: string;
}

interface TableProfile {
  table: SchemaContextTable;
  rowCount: number;
  primaryKeyColumns: string[];
  sampleRows: Array<Record<string, unknown>>;
  sampleValuesByColumn: Record<string, unknown>;
  textColumns: string[];
  numericColumns: string[];
  dateColumns: string[];
  nullableColumns: string[];
  categoricalColumns: string[];
}

interface EntityLabels {
  singular: string;
  plural: string;
}

interface BusinessColumn {
  columnName: string;
  label: string;
}

const ENTITY_LABEL_OVERRIDES = new Map<string, EntityLabels>([
  ['people', { singular: 'person', plural: 'people' }],
  ['staff', { singular: 'staff member', plural: 'staff' }],
  ['faculty', { singular: 'faculty member', plural: 'faculty members' }],
  ['aircraft', { singular: 'aircraft', plural: 'aircraft' }],
]);

const IDENTIFIER_LABEL_OVERRIDES = new Map<string, string>([
  ['fname', 'first name'],
  ['lname', 'last name'],
  ['phone', 'phone number'],
  ['dob', 'date of birth'],
  ['date_from', 'start date'],
  ['date_to', 'end date'],
  ['date_address_from', 'start date'],
  ['date_address_to', 'end date'],
  ['birth_date', 'birth date'],
  ['date_of_birth', 'date of birth'],
  ['indepyear', 'independence year'],
  ['invoiceline', 'invoice line'],
  ['mediatype', 'media type'],
  ['countrylanguage', 'country language'],
  ['state_province_county', 'state or province'],
  ['homegame', 'home game'],
  ['playlisttrack', 'playlist track'],
  ['carmakers', 'car makers'],
  ['carnames', 'car names'],
]);

const IDENTIFIER_SPLIT_OVERRIDES = new Map<string, string[]>([
  ['countrylanguage', ['country', 'language']],
  ['invoiceline', ['invoice', 'line']],
  ['mediatype', ['media', 'type']],
  ['playlisttrack', ['playlist', 'track']],
  ['homegame', ['home', 'game']],
  ['carmakers', ['car', 'makers']],
  ['carnames', ['car', 'names']],
]);

const TOKEN_EXPANSIONS = new Map<string, string[]>([
  ['fname', ['first', 'name']],
  ['lname', ['last', 'name']],
  ['dob', ['date', 'of', 'birth']],
  ['cname', ['name']],
  ['crs', ['course']],
  ['apt', ['apartment']],
  ['qty', ['quantity']],
  ['amt', ['amount']],
  ['desc', ['description']],
  ['dept', ['department']],
  ['org', ['organization']],
  ['addr', ['address']],
  ['tel', ['phone']],
  ['num', ['number']],
  ['yr', ['year']],
  ['yrs', ['years']],
  ['hrs', ['hours']],
  ['mins', ['minutes']],
  ['url', ['website']],
  ['fac', ['faculty']],
]);

const DISALLOWED_IDENTIFIER_TOKENS = new Set([
  'database',
  'schema',
  'table',
  'column',
  'row',
  'rows',
  'record',
  'records',
  'field',
  'fields',
  'id',
  'code',
  'codes',
  'ref',
  'xref',
  'tmp',
  'temp',
  'map',
  'mapping',
  'view',
  'yn',
  'f1',
  'f2',
  'aid',
  'stuid',
  'facid',
  'actid',
]);

const ALLOWED_SHORT_TOKENS = new Set(['tv', 'hr', 'uk', 'us']);

const DISALLOWED_PROMPT_PATTERNS = [
  /\bdatabase\b/i,
  /\bschema\b/i,
  /\btable\b/i,
  /\bcolumn\b/i,
  /\brow\b/i,
  /\brows\b/i,
  /\brecord\b/i,
  /\brecords\b/i,
  /\bfield\b/i,
  /\bfields\b/i,
  /\bid\b/i,
  /\bcode\b/i,
  /\bmatching rows\b/i,
  /\bf1\b/i,
  /\bf2\b/i,
  /\baid\b/i,
  /\bstuid\b/i,
  /\bfacid\b/i,
  /\bactid\b/i,
];

const PATTERN_CYCLE: Pattern[] = [
  'join_simple',
  'filter_eq',
  'group_by_count',
  'agg_avg',
  'subquery_max',
  'simple_select',
  'order_limit',
  'distinct',
  'join_agg',
  'group_by_having',
  'comparison_filter',
  'string_match',
  'null_check',
  'multi_join',
  'count_all',
  'agg_sum',
  'minmax',
];

const PATTERN_MINIMUMS = new Map<Pattern, number>([
  ['count_all', 30],
  ['simple_select', 55],
  ['filter_eq', 55],
  ['comparison_filter', 25],
  ['order_limit', 35],
  ['agg_avg', 30],
  ['agg_sum', 20],
  ['minmax', 20],
  ['distinct', 25],
  ['group_by_count', 45],
  ['group_by_having', 20],
  ['null_check', 20],
  ['string_match', 15],
  ['subquery_max', 20],
  ['join_simple', 75],
  ['join_agg', 35],
  ['multi_join', 25],
]);

async function main(): Promise<void> {
  const envService = new EnvService();
  const postgresService = new PostgresService(envService);
  const tableCatalogService = new TableCatalogService(envService, postgresService);
  const sqlGuardService = new SqlGuardService(envService);

  try {
    await postgresService.healthCheck();

    const fullGraph = await tableCatalogService.getAllowedSchemaGraph({ forceRefresh: true });
    const benchmarkGraph = filterBenchmarkGraph(fullGraph);
    const benchmarkTables = benchmarkGraph.tables;

    console.log(
      `Loaded ${benchmarkTables.length} benchmark tables across ${new Set(benchmarkTables.map((table) => table.schemaName)).size} schemas.`,
    );

    const primaryKeysByTable = new Map(
      benchmarkGraph.primaryKeys.map((primaryKey) => [primaryKey.tableFqn, primaryKey.columns]),
    );
    const notNullColumnsByTable = buildNotNullColumnsByTable(benchmarkGraph);
    const outgoingForeignKeysByTable = buildOutgoingForeignKeysByTable(benchmarkGraph.foreignKeys);
    const foreignKeyColumnsByTable = buildForeignKeyColumnsByTable(benchmarkGraph.foreignKeys);

    const profiles = await mapWithConcurrency(
      benchmarkTables,
      PROFILE_CONCURRENCY,
      async (table) =>
        thisProfile(
          postgresService,
          table,
          primaryKeysByTable.get(table.tableFqn) ?? [],
          notNullColumnsByTable.get(table.tableFqn) ?? new Set<string>(),
        ),
    );

    const profilesByTable = new Map(profiles.map((profile) => [profile.table.tableFqn, profile]));
    console.log(`Profiled ${profiles.length} tables.`);

    const rawCandidates = buildCandidates(
      profiles,
      benchmarkGraph.primaryKeys,
      benchmarkGraph.foreignKeys,
      outgoingForeignKeysByTable,
      foreignKeyColumnsByTable,
      profilesByTable,
    );
    console.log(`Built ${rawCandidates.length} raw candidates.`);

    const validCandidates = (
      await mapWithConcurrency(rawCandidates, VALIDATION_CONCURRENCY, async (candidate) =>
        validateCandidate(candidate, sqlGuardService, postgresService, benchmarkTables),
      )
    ).filter((candidate): candidate is ValidCandidate => candidate !== null);
    console.log(`Validated ${validCandidates.length} candidates successfully.`);

    const schemaNames = Array.from(new Set(benchmarkTables.map((table) => table.schemaName))).sort();
    const selectedCandidates = selectCandidates(validCandidates, schemaNames, TARGET_SIZE);
    console.log(`Selected ${selectedCandidates.length} final records.`);

    const outputPath = path.join(process.cwd(), 'output', 'golden_dataset.json');
    await mkdir(path.dirname(outputPath), { recursive: true });
    const payload: DatasetRecord[] = selectedCandidates
      .sort(compareValidCandidates)
      .map((candidate) => ({
        prompt: candidate.prompt,
        sql: candidate.normalizedSql,
      }));
    await writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

    if (payload.length < TARGET_SIZE) {
      console.warn(
        `Wrote ${payload.length} records to ${outputPath}. Requested ${TARGET_SIZE}, but fewer unique validated examples were available.`,
      );
    } else {
      console.log(`Wrote ${payload.length} records to ${outputPath}.`);
    }
  } finally {
    await postgresService.onModuleDestroy();
  }
}

function filterBenchmarkGraph(graph: SchemaContextGraph): SchemaContextGraph {
  const benchmarkTables = graph.tables.filter((table) => isBenchmarkSchema(table.schemaName));
  const benchmarkTableSet = new Set(benchmarkTables.map((table) => table.tableFqn));

  return {
    ...graph,
    tables: benchmarkTables,
    primaryKeys: graph.primaryKeys.filter((primaryKey) => benchmarkTableSet.has(primaryKey.tableFqn)),
    foreignKeys: graph.foreignKeys.filter(
      (foreignKey) =>
        benchmarkTableSet.has(foreignKey.fromTableFqn) &&
        benchmarkTableSet.has(foreignKey.toTableFqn),
    ),
    uniqueKeys: graph.uniqueKeys.filter((uniqueKey) => benchmarkTableSet.has(uniqueKey.tableFqn)),
    checkConstraints: graph.checkConstraints.filter((constraint) =>
      benchmarkTableSet.has(constraint.tableFqn),
    ),
    exclusionConstraints: graph.exclusionConstraints.filter((constraint) =>
      benchmarkTableSet.has(constraint.tableFqn),
    ),
    columnRules: graph.columnRules.filter((rule) => benchmarkTableSet.has(rule.tableFqn)),
    schemaSummaries: graph.schemaSummaries.filter((summary) => isBenchmarkSchema(summary.schemaName)),
  };
}

function buildNotNullColumnsByTable(graph: SchemaContextGraph): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();

  for (const rule of graph.columnRules) {
    if (rule.ruleType !== 'NOT_NULL') {
      continue;
    }

    const existing = result.get(rule.tableFqn) ?? new Set<string>();
    existing.add(rule.columnName);
    result.set(rule.tableFqn, existing);
  }

  return result;
}

function buildOutgoingForeignKeysByTable(
  foreignKeys: SchemaForeignKey[],
): Map<string, SchemaForeignKey[]> {
  const result = new Map<string, SchemaForeignKey[]>();

  for (const foreignKey of foreignKeys) {
    const existing = result.get(foreignKey.fromTableFqn) ?? [];
    existing.push(foreignKey);
    result.set(foreignKey.fromTableFqn, existing);
  }

  for (const entries of result.values()) {
    entries.sort((left, right) => {
      const toTableDiff = left.toTableFqn.localeCompare(right.toTableFqn);
      if (toTableDiff !== 0) {
        return toTableDiff;
      }
      return left.constraintName.localeCompare(right.constraintName);
    });
  }

  return result;
}

function buildForeignKeyColumnsByTable(
  foreignKeys: SchemaForeignKey[],
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();

  for (const foreignKey of foreignKeys) {
    const existing = result.get(foreignKey.fromTableFqn) ?? new Set<string>();
    for (const columnName of foreignKey.fromColumns) {
      existing.add(columnName);
    }
    result.set(foreignKey.fromTableFqn, existing);
  }

  return result;
}

async function thisProfile(
  postgresService: PostgresService,
  table: SchemaContextTable,
  primaryKeyColumns: string[],
  notNullColumns: Set<string>,
): Promise<TableProfile> {
  const countSql = `SELECT COUNT(*)::bigint AS row_count FROM ${formatQualifiedTable(table)}`;
  const countResult = await postgresService.query<{ row_count: string }>(countSql);
  const rowCount = Number(countResult.rows[0]?.row_count ?? 0);

  let sampleRows: Array<Record<string, unknown>> = [];
  if (rowCount > 0) {
    const orderBy = buildStableOrderBy(table, primaryKeyColumns);
    const sampleSql = `
      SELECT *
      FROM ${formatQualifiedTable(table)}
      ${orderBy ? `ORDER BY ${orderBy}` : ''}
      LIMIT ${SAMPLE_ROW_LIMIT}
    `;
    const sampleResult = await postgresService.query<Record<string, unknown>>(sampleSql);
    sampleRows = sampleResult.rows;
  }

  const sampleValuesByColumn: Record<string, unknown> = {};
  for (const columnName of table.columns) {
    const sampleValue = sampleRows
      .map((row) => row[columnName])
      .find((value) => value !== null && value !== undefined && String(value).trim() !== '');
    if (sampleValue !== undefined) {
      sampleValuesByColumn[columnName] = sampleValue;
    }
  }

  const textColumns = table.columns.filter((columnName) =>
    isTextLikeType(table.columnTypes[columnName]),
  );
  const numericColumns = table.columns.filter((columnName) =>
    isNumericType(table.columnTypes[columnName]),
  );
  const dateColumns = table.columns.filter((columnName) => isDateLikeType(table.columnTypes[columnName]));
  const nullableColumns = table.columns.filter((columnName) => !notNullColumns.has(columnName));
  const categoricalColumns = Object.keys(table.categoricalValueHints ?? {}).sort();

  return {
    table,
    rowCount,
    primaryKeyColumns,
    sampleRows,
    sampleValuesByColumn,
    textColumns,
    numericColumns,
    dateColumns,
    nullableColumns,
    categoricalColumns,
  };
}

function buildCandidates(
  profiles: TableProfile[],
  _primaryKeys: SchemaPrimaryKey[],
  foreignKeys: SchemaForeignKey[],
  outgoingForeignKeysByTable: Map<string, SchemaForeignKey[]>,
  foreignKeyColumnsByTable: Map<string, Set<string>>,
  profilesByTable: Map<string, TableProfile>,
): Candidate[] {
  const rawCandidates: Candidate[] = [];
  const rawKeySet = new Set<string>();
  const profilesBySchema = groupProfilesBySchema(profiles);

  for (const [schemaName, schemaProfiles] of profilesBySchema.entries()) {
    const coverageProfile =
      schemaProfiles.find((profile) => profile.rowCount > 0) ?? schemaProfiles[0] ?? null;
    if (!coverageProfile) {
      continue;
    }
    maybePushCandidate(rawCandidates, rawKeySet, buildCountCandidate(coverageProfile));
  }

  for (const profile of profiles.sort((left, right) => left.table.tableFqn.localeCompare(right.table.tableFqn))) {
    const foreignKeyColumns = foreignKeyColumnsByTable.get(profile.table.tableFqn) ?? new Set();
    maybePushCandidate(rawCandidates, rawKeySet, buildSimpleSelectCandidate(profile));
    maybePushCandidate(rawCandidates, rawKeySet, buildFilterEqualityCandidate(profile, foreignKeyColumns));
    maybePushCandidate(rawCandidates, rawKeySet, buildStringMatchCandidate(profile));
    maybePushCandidate(rawCandidates, rawKeySet, buildComparisonCandidate(profile));
    maybePushCandidate(rawCandidates, rawKeySet, buildNullCheckCandidate(profile));
    maybePushCandidate(rawCandidates, rawKeySet, buildGroupByCountCandidate(profile, foreignKeyColumns));
    maybePushCandidate(rawCandidates, rawKeySet, buildDistinctCandidate(profile, foreignKeyColumns));
    maybePushCandidate(rawCandidates, rawKeySet, buildAverageCandidate(profile, foreignKeyColumns));
    maybePushCandidate(rawCandidates, rawKeySet, buildSumCandidate(profile, foreignKeyColumns));
    maybePushCandidate(rawCandidates, rawKeySet, buildMinMaxCandidate(profile, foreignKeyColumns));
    maybePushCandidate(rawCandidates, rawKeySet, buildOrderLimitCandidate(profile, foreignKeyColumns));
    maybePushCandidate(rawCandidates, rawKeySet, buildGroupByHavingCandidate(profile, foreignKeyColumns));
    maybePushCandidate(
      rawCandidates,
      rawKeySet,
      buildSubqueryCandidate(profile, foreignKeyColumns),
    );
  }

  for (const foreignKey of foreignKeys) {
    const childProfile = profilesByTable.get(foreignKey.fromTableFqn);
    const parentProfile = profilesByTable.get(foreignKey.toTableFqn);
    if (!childProfile || !parentProfile) {
      continue;
    }

    maybePushCandidate(rawCandidates, rawKeySet, buildJoinCandidate(childProfile, parentProfile, foreignKey));
    maybePushCandidate(rawCandidates, rawKeySet, buildJoinAggregateCandidate(childProfile, parentProfile, foreignKey));
  }

  for (const profile of profiles) {
    const firstHopForeignKeys = outgoingForeignKeysByTable.get(profile.table.tableFqn) ?? [];
    for (const firstHop of firstHopForeignKeys) {
      const middleProfile = profilesByTable.get(firstHop.toTableFqn);
      if (!middleProfile) {
        continue;
      }

      const secondHopForeignKeys = outgoingForeignKeysByTable.get(firstHop.toTableFqn) ?? [];
      for (const secondHop of secondHopForeignKeys) {
        if (secondHop.toTableFqn === profile.table.tableFqn) {
          continue;
        }

        const finalProfile = profilesByTable.get(secondHop.toTableFqn);
        if (!finalProfile) {
          continue;
        }

        maybePushCandidate(
          rawCandidates,
          rawKeySet,
          buildMultiJoinCandidate(profile, middleProfile, finalProfile, firstHop, secondHop),
        );
      }
    }
  }

  return rawCandidates;
}

function buildCountCandidate(profile: TableProfile): Candidate | null {
  const entity = getEntityLabels(profile.table.tableName);
  if (!entity) {
    return null;
  }

  const sql = `SELECT COUNT(*) AS row_count FROM ${formatQualifiedTable(profile.table)}`;
  return finalizeCandidate({
    prompt: `How many ${entity.plural} are there?`,
    sql,
    pattern: 'count_all',
    difficulty: 'easy',
    schemaName: profile.table.schemaName,
    tablesUsed: [profile.table.tableFqn],
  });
}

function buildSimpleSelectCandidate(profile: TableProfile): Candidate | null {
  if (profile.rowCount === 0) {
    return null;
  }

  const entity = getEntityLabels(profile.table.tableName);
  if (!entity) {
    return null;
  }

  const selectedColumns = getBusinessColumns(profile, new Set(), 2);
  if (!selectedColumns.length) {
    return null;
  }

  const sql = `
    SELECT ${selectedColumns.map((column) => formatIdentifier(column.columnName)).join(', ')}
    FROM ${formatQualifiedTable(profile.table)}
    ${buildStableOrderBy(profile.table, profile.primaryKeyColumns) ? `ORDER BY ${buildStableOrderBy(profile.table, profile.primaryKeyColumns)}` : ''}
    LIMIT ${ROW_PREVIEW_LIMIT}
  `;

  return finalizeCandidate({
    prompt: `List up to ${ROW_PREVIEW_LIMIT} ${entity.plural} with their ${joinBusinessLabels(
      selectedColumns.map((column) => localizeLabelForEntity(entity.singular, column.label)),
    )}.`,
    sql,
    pattern: 'simple_select',
    difficulty: 'easy',
    schemaName: profile.table.schemaName,
    tablesUsed: [profile.table.tableFqn],
  });
}

function buildFilterEqualityCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  if (profile.rowCount === 0) {
    return null;
  }

  const entity = getEntityLabels(profile.table.tableName);
  if (!entity) {
    return null;
  }

  const equalityColumn = pickEqualityColumn(profile, foreignKeyColumns);
  if (equalityColumn) {
    const equalityLabel = getColumnLabel(equalityColumn);
    const sampleValue = profile.sampleValuesByColumn[equalityColumn];
    if (sampleValue !== undefined && equalityLabel) {
      const localizedEqualityLabel = localizeLabelForEntity(entity.singular, equalityLabel);
      const selectedColumns = getBusinessColumns(profile, new Set([equalityColumn]), 2);
      const projectedColumns = uniqueColumns(
        [...selectedColumns.map((column) => column.columnName), equalityColumn],
        3,
      );
      const sql = `
        SELECT ${projectedColumns.map((columnName) => formatIdentifier(columnName)).join(', ')}
        FROM ${formatQualifiedTable(profile.table)}
        WHERE ${formatIdentifier(equalityColumn)} = ${formatTypedLiteral(
          sampleValue,
          profile.table.columnTypes[equalityColumn],
        )}
        ${buildStableOrderBy(profile.table, profile.primaryKeyColumns) ? `ORDER BY ${buildStableOrderBy(profile.table, profile.primaryKeyColumns)}` : ''}
        LIMIT ${ROW_PREVIEW_LIMIT}
      `;

      return finalizeCandidate({
        prompt: `Show up to ${ROW_PREVIEW_LIMIT} ${entity.plural} where the ${localizedEqualityLabel} is ${formatPromptValue(
          sampleValue,
        )}.`,
        sql,
        pattern: 'filter_eq',
        difficulty: 'easy',
        schemaName: profile.table.schemaName,
        tablesUsed: [profile.table.tableFqn],
      });
    }
  }

  return null;
}

function buildStringMatchCandidate(profile: TableProfile): Candidate | null {
  if (profile.rowCount === 0) {
    return null;
  }

  const entity = getEntityLabels(profile.table.tableName);
  if (!entity) {
    return null;
  }

  const stringMatchColumn = pickStringMatchColumn(profile);
  if (!stringMatchColumn) {
    return null;
  }

  const stringMatchLabel = getColumnLabel(stringMatchColumn);
  const token = extractSearchToken(String(profile.sampleValuesByColumn[stringMatchColumn] ?? ''));
  if (!token || !stringMatchLabel) {
    return null;
  }

  const localizedStringMatchLabel = localizeLabelForEntity(entity.singular, stringMatchLabel);

  const selectedColumns = getBusinessColumns(profile, new Set([stringMatchColumn]), 2);
  const projectedColumns = uniqueColumns(
    [...selectedColumns.map((column) => column.columnName), stringMatchColumn],
    3,
  );
  const sql = `
    SELECT ${projectedColumns.map((columnName) => formatIdentifier(columnName)).join(', ')}
    FROM ${formatQualifiedTable(profile.table)}
    WHERE ${formatIdentifier(stringMatchColumn)} ILIKE ${formatTypedLiteral(`%${token}%`, 'text')}
    LIMIT ${ROW_PREVIEW_LIMIT}
  `;

  return finalizeCandidate({
    prompt: `Show up to ${ROW_PREVIEW_LIMIT} ${entity.plural} where the ${localizedStringMatchLabel} includes ${formatPromptValue(
      token,
    )}.`,
    sql,
    pattern: 'string_match',
    difficulty: 'medium',
    schemaName: profile.table.schemaName,
    tablesUsed: [profile.table.tableFqn],
  });
}

function buildComparisonCandidate(profile: TableProfile): Candidate | null {
  if (profile.rowCount === 0) {
    return null;
  }

  const entity = getEntityLabels(profile.table.tableName);
  if (!entity) {
    return null;
  }

  const comparisonColumn = pickComparisonColumn(profile);
  if (comparisonColumn) {
    const comparisonLabel = getColumnLabel(comparisonColumn);
    const sampleValue = profile.sampleValuesByColumn[comparisonColumn];
    if (sampleValue !== undefined && comparisonLabel) {
      const localizedComparisonLabel = localizeLabelForEntity(entity.singular, comparisonLabel);
      const selectedColumns = uniqueColumns(
        [
          ...getBusinessColumns(profile, new Set([comparisonColumn]), 2).map(
            (column) => column.columnName,
          ),
          comparisonColumn,
        ],
        3,
      );
      const comparisonDirection = isDateLikeType(profile.table.columnTypes[comparisonColumn])
        ? 'on or after'
        : 'at least';
      const sql = `
        SELECT ${selectedColumns.map((columnName) => formatIdentifier(columnName)).join(', ')}
        FROM ${formatQualifiedTable(profile.table)}
        WHERE ${formatIdentifier(comparisonColumn)} >= ${formatTypedLiteral(
          sampleValue,
          profile.table.columnTypes[comparisonColumn],
        )}
        ORDER BY ${formatIdentifier(comparisonColumn)} DESC
        LIMIT ${ROW_PREVIEW_LIMIT}
      `;

      return finalizeCandidate({
        prompt: `Show up to ${ROW_PREVIEW_LIMIT} ${entity.plural} where the ${localizedComparisonLabel} is ${comparisonDirection} ${formatPromptValue(
          sampleValue,
        )}.`,
        sql,
        pattern: 'comparison_filter',
        difficulty: 'medium',
        schemaName: profile.table.schemaName,
        tablesUsed: [profile.table.tableFqn],
      });
    }
  }

  return null;
}

function buildNullCheckCandidate(profile: TableProfile): Candidate | null {
  if (profile.rowCount === 0) {
    return null;
  }

  const entity = getEntityLabels(profile.table.tableName);
  if (!entity) {
    return null;
  }

  const nullableColumn = pickNullableColumn(profile);
  if (!nullableColumn) {
    return null;
  }

  const nullableLabel = getColumnLabel(nullableColumn);
  if (!nullableLabel) {
    return null;
  }

  const localizedNullableLabel = localizeLabelForEntity(entity.singular, nullableLabel);

  const selectedColumns = uniqueColumns(
    [
      ...getBusinessColumns(profile, new Set([nullableColumn]), 2).map(
        (column) => column.columnName,
      ),
      nullableColumn,
    ],
    3,
  );
  const sql = `
    SELECT ${selectedColumns.map((columnName) => formatIdentifier(columnName)).join(', ')}
    FROM ${formatQualifiedTable(profile.table)}
    WHERE ${formatIdentifier(nullableColumn)} IS NULL
    LIMIT ${ROW_PREVIEW_LIMIT}
  `;

  return finalizeCandidate({
    prompt: `Show up to ${ROW_PREVIEW_LIMIT} ${entity.plural} that do not have ${localizedNullableLabel} listed.`,
    sql,
    pattern: 'null_check',
    difficulty: 'easy',
    schemaName: profile.table.schemaName,
    tablesUsed: [profile.table.tableFqn],
  });
}

function buildGroupByCountCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  const groupColumn = pickGroupColumn(profile, foreignKeyColumns);
  const entity = getEntityLabels(profile.table.tableName);
  const groupLabel = groupColumn ? getColumnLabel(groupColumn) : null;
  if (groupColumn && entity && groupLabel) {
    const localizedGroupLabel = localizeLabelForEntity(entity.singular, groupLabel);
    const sql = `
      SELECT ${formatIdentifier(groupColumn)}, COUNT(*) AS row_count
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(groupColumn)} IS NOT NULL
      GROUP BY ${formatIdentifier(groupColumn)}
      ORDER BY row_count DESC, ${formatIdentifier(groupColumn)} ASC
      LIMIT ${ROW_PREVIEW_LIMIT}
    `;

    return finalizeCandidate({
      prompt: `Which ${pluralizePhrase(localizedGroupLabel)} have the most ${entity.plural}? Show the top ${ROW_PREVIEW_LIMIT} with counts.`,
      sql,
      pattern: 'group_by_count',
      difficulty: 'medium',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  return null;
}

function buildDistinctCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  const distinctColumn = pickDistinctColumn(profile, foreignKeyColumns);
  const entity = getEntityLabels(profile.table.tableName);
  const distinctLabel = distinctColumn ? getColumnLabel(distinctColumn) : null;
  if (distinctColumn && entity && distinctLabel) {
    const localizedDistinctLabel = localizeLabelForEntity(entity.singular, distinctLabel);
    const sql = `
      SELECT DISTINCT ${formatIdentifier(distinctColumn)}
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(distinctColumn)} IS NOT NULL
      ORDER BY ${formatIdentifier(distinctColumn)} ASC
      LIMIT ${ROW_PREVIEW_LIMIT}
    `;

    return finalizeCandidate({
      prompt: `What different ${pluralizePhrase(localizedDistinctLabel)} are represented among ${entity.plural}? Show up to ${ROW_PREVIEW_LIMIT}.`,
      sql,
      pattern: 'distinct',
      difficulty: 'easy',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  return null;
}

function buildAverageCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  const numericMeasureColumn = pickNumericMeasureColumn(profile, foreignKeyColumns);
  const entity = getEntityLabels(profile.table.tableName);
  const measureLabel = numericMeasureColumn ? getColumnLabel(numericMeasureColumn) : null;
  if (numericMeasureColumn && entity && measureLabel) {
    const localizedMeasureLabel = localizeLabelForEntity(entity.singular, measureLabel);
    const avgSql = `
      SELECT AVG(${formatIdentifier(numericMeasureColumn)}) AS average_value
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(numericMeasureColumn)} IS NOT NULL
    `;

    return finalizeCandidate({
      prompt: `What is the average ${localizedMeasureLabel} for ${entity.plural}?`,
      sql: avgSql,
      pattern: 'agg_avg',
      difficulty: 'medium',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  return null;
}

function buildSumCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  const numericMeasureColumn = pickNumericMeasureColumn(profile, foreignKeyColumns);
  const entity = getEntityLabels(profile.table.tableName);
  const measureLabel = numericMeasureColumn ? getColumnLabel(numericMeasureColumn) : null;
  if (numericMeasureColumn && entity && measureLabel) {
    const localizedMeasureLabel = localizeLabelForEntity(entity.singular, measureLabel);
    const sql = `
      SELECT SUM(${formatIdentifier(numericMeasureColumn)}) AS total_value
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(numericMeasureColumn)} IS NOT NULL
    `;

    return finalizeCandidate({
      prompt: `What is the total ${localizedMeasureLabel} across all ${entity.plural}?`,
      sql,
      pattern: 'agg_sum',
      difficulty: 'medium',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  return null;
}

function buildMinMaxCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  const numericMeasureColumn = pickNumericMeasureColumn(profile, foreignKeyColumns);
  const entity = getEntityLabels(profile.table.tableName);
  const numericLabel = numericMeasureColumn ? getColumnLabel(numericMeasureColumn) : null;
  if (numericMeasureColumn && entity && numericLabel) {
    const localizedNumericLabel = localizeLabelForEntity(entity.singular, numericLabel);
    const sql = `
      SELECT MIN(${formatIdentifier(numericMeasureColumn)}) AS lowest_value, MAX(${formatIdentifier(
        numericMeasureColumn,
      )}) AS highest_value
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(numericMeasureColumn)} IS NOT NULL
    `;

    return finalizeCandidate({
      prompt: `What are the lowest and highest ${localizedNumericLabel} values for ${entity.plural}?`,
      sql,
      pattern: 'minmax',
      difficulty: 'medium',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  const dateColumn = pickDateMeasureColumn(profile);
  const dateLabel = dateColumn ? getColumnLabel(dateColumn) : null;
  if (dateColumn && entity && dateLabel) {
    const localizedDateLabel = localizeLabelForEntity(entity.singular, dateLabel);
    const sql = `
      SELECT MIN(${formatIdentifier(dateColumn)}) AS earliest_value, MAX(${formatIdentifier(dateColumn)}) AS latest_value
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(dateColumn)} IS NOT NULL
    `;

    return finalizeCandidate({
      prompt: `What are the earliest and latest ${localizedDateLabel} values for ${entity.plural}?`,
      sql,
      pattern: 'minmax',
      difficulty: 'medium',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  return null;
}

function buildOrderLimitCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  const orderColumn = pickOrderColumn(profile, foreignKeyColumns);
  const entity = getEntityLabels(profile.table.tableName);
  const orderLabel = orderColumn ? getColumnLabel(orderColumn) : null;
  if (orderColumn && entity && orderLabel) {
    const localizedOrderLabel = localizeLabelForEntity(entity.singular, orderLabel);
    const selectedColumns = uniqueColumns(
      [
        ...getBusinessColumns(profile, new Set([orderColumn]), 2).map(
          (column) => column.columnName,
        ),
        orderColumn,
      ],
      3,
    );
    const sql = `
      SELECT ${selectedColumns.map((columnName) => formatIdentifier(columnName)).join(', ')}
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(orderColumn)} IS NOT NULL
      ORDER BY ${formatIdentifier(orderColumn)} DESC
      LIMIT 5
    `;

    const prompt = isDateLikeType(profile.table.columnTypes[orderColumn])
      ? `What are the latest 5 ${entity.plural} based on ${localizedOrderLabel}?`
      : `What are the top 5 ${entity.plural} with the highest ${localizedOrderLabel}?`;

    return finalizeCandidate({
      prompt,
      sql,
      pattern: 'order_limit',
      difficulty: 'medium',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  return null;
}

function buildGroupByHavingCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  const groupColumn = pickGroupColumn(profile, foreignKeyColumns);
  const entity = getEntityLabels(profile.table.tableName);
  const groupLabel = groupColumn ? getColumnLabel(groupColumn) : null;
  if (!groupColumn || !entity || !groupLabel) {
    return null;
  }

  const localizedGroupLabel = localizeLabelForEntity(entity.singular, groupLabel);

  const sql = `
    SELECT ${formatIdentifier(groupColumn)}, COUNT(*) AS row_count
    FROM ${formatQualifiedTable(profile.table)}
    WHERE ${formatIdentifier(groupColumn)} IS NOT NULL
    GROUP BY ${formatIdentifier(groupColumn)}
    HAVING COUNT(*) > 1
    ORDER BY row_count DESC, ${formatIdentifier(groupColumn)} ASC
    LIMIT ${ROW_PREVIEW_LIMIT}
  `;

  return finalizeCandidate({
    prompt: `Which ${pluralizePhrase(localizedGroupLabel)} have more than one ${entity.singular}? Show the top ${ROW_PREVIEW_LIMIT} with counts.`,
    sql,
    pattern: 'group_by_having',
    difficulty: 'hard',
    schemaName: profile.table.schemaName,
    tablesUsed: [profile.table.tableFqn],
  });
}

function buildSubqueryCandidate(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): Candidate | null {
  const numericMeasureColumn = pickNumericMeasureColumn(profile, foreignKeyColumns);
  const entity = getEntityLabels(profile.table.tableName);
  const numericLabel = numericMeasureColumn ? getColumnLabel(numericMeasureColumn) : null;
  if (numericMeasureColumn && entity && numericLabel) {
    const localizedNumericLabel = localizeLabelForEntity(entity.singular, numericLabel);
    const selectedColumns = uniqueColumns(
      [
        ...getBusinessColumns(profile, new Set([numericMeasureColumn]), 2).map(
          (column) => column.columnName,
        ),
        numericMeasureColumn,
      ],
      3,
    );
    const sql = `
      SELECT ${selectedColumns.map((columnName) => formatIdentifier(columnName)).join(', ')}
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(numericMeasureColumn)} = (
        SELECT MAX(${formatIdentifier(numericMeasureColumn)})
        FROM ${formatQualifiedTable(profile.table)}
        WHERE ${formatIdentifier(numericMeasureColumn)} IS NOT NULL
      )
      LIMIT ${ROW_PREVIEW_LIMIT}
    `;

    return finalizeCandidate({
      prompt: `Which ${entity.plural} have the highest ${localizedNumericLabel}? List up to ${ROW_PREVIEW_LIMIT}.`,
      sql,
      pattern: 'subquery_max',
      difficulty: 'hard',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  const dateColumn = pickDateMeasureColumn(profile);
  const dateLabel = dateColumn ? getColumnLabel(dateColumn) : null;
  if (dateColumn && entity && dateLabel) {
    const localizedDateLabel = localizeLabelForEntity(entity.singular, dateLabel);
    const selectedColumns = uniqueColumns(
      [
        ...getBusinessColumns(profile, new Set([dateColumn]), 2).map(
          (column) => column.columnName,
        ),
        dateColumn,
      ],
      3,
    );
    const sql = `
      SELECT ${selectedColumns.map((columnName) => formatIdentifier(columnName)).join(', ')}
      FROM ${formatQualifiedTable(profile.table)}
      WHERE ${formatIdentifier(dateColumn)} = (
        SELECT MAX(${formatIdentifier(dateColumn)})
        FROM ${formatQualifiedTable(profile.table)}
        WHERE ${formatIdentifier(dateColumn)} IS NOT NULL
      )
      LIMIT ${ROW_PREVIEW_LIMIT}
    `;

    return finalizeCandidate({
      prompt: `Which ${entity.plural} are the latest based on ${localizedDateLabel}? List up to ${ROW_PREVIEW_LIMIT}.`,
      sql,
      pattern: 'subquery_max',
      difficulty: 'hard',
      schemaName: profile.table.schemaName,
      tablesUsed: [profile.table.tableFqn],
    });
  }

  return null;
}

function buildJoinCandidate(
  childProfile: TableProfile,
  parentProfile: TableProfile,
  foreignKey: SchemaForeignKey,
): Candidate | null {
  if (childProfile.rowCount === 0 || parentProfile.rowCount === 0) {
    return null;
  }

  const childEntity = getEntityLabels(childProfile.table.tableName);
  const parentEntity = getEntityLabels(parentProfile.table.tableName);
  if (!childEntity || !parentEntity) {
    return null;
  }

  const childColumns = getBusinessColumns(childProfile, new Set(foreignKey.fromColumns), 1);
  const parentColumns = getBusinessColumns(parentProfile, new Set(foreignKey.toColumns), 1);
  const selectedColumns = [
    ...childColumns.map((column) => `child.${formatIdentifier(column.columnName)}`),
    ...parentColumns.map((column) => `parent.${formatIdentifier(column.columnName)}`),
  ];

  if (!selectedColumns.length) {
    return null;
  }

  const sql = `
    SELECT ${selectedColumns.join(', ')}
    FROM ${formatQualifiedTable(childProfile.table, 'child')}
    JOIN ${formatQualifiedTable(parentProfile.table, 'parent')}
      ON ${buildJoinCondition(foreignKey, 'child', 'parent')}
    ${buildStableOrderBy(childProfile.table, childProfile.primaryKeyColumns, 'child') ? `ORDER BY ${buildStableOrderBy(childProfile.table, childProfile.primaryKeyColumns, 'child')}` : ''}
    LIMIT ${ROW_PREVIEW_LIMIT}
  `;

  const childLabelText = joinBusinessLabels(
    childColumns.map((column) => localizeLabelForEntity(childEntity.singular, column.label)),
  );
  const parentLabelText = joinBusinessLabels(
    parentColumns.map((column) => scopeLabelWithEntity(parentEntity.singular, column.label)),
  );
  if (!parentLabelText) {
    return null;
  }

  const prompt = childLabelText
    ? `Show up to ${ROW_PREVIEW_LIMIT} ${childEntity.plural} with their ${childLabelText} and the related ${parentLabelText}.`
    : `Show up to ${ROW_PREVIEW_LIMIT} ${childEntity.plural} with the related ${parentLabelText}.`;

  return finalizeCandidate({
    prompt,
    sql,
    pattern: 'join_simple',
    difficulty: 'medium',
    schemaName: childProfile.table.schemaName,
    tablesUsed: [childProfile.table.tableFqn, parentProfile.table.tableFqn],
  });
}

function buildJoinAggregateCandidate(
  childProfile: TableProfile,
  parentProfile: TableProfile,
  foreignKey: SchemaForeignKey,
): Candidate | null {
  const childEntity = getEntityLabels(childProfile.table.tableName);
  const parentEntity = getEntityLabels(parentProfile.table.tableName);
  if (!childEntity || !parentEntity) {
    return null;
  }

  const parentGroupColumn = getBusinessColumns(parentProfile, new Set(foreignKey.toColumns), 1)[0];
  if (!parentGroupColumn) {
    return null;
  }

  const sql = `
    SELECT parent.${formatIdentifier(parentGroupColumn.columnName)}, COUNT(*) AS related_row_count
    FROM ${formatQualifiedTable(childProfile.table, 'child')}
    JOIN ${formatQualifiedTable(parentProfile.table, 'parent')}
      ON ${buildJoinCondition(foreignKey, 'child', 'parent')}
    WHERE parent.${formatIdentifier(parentGroupColumn.columnName)} IS NOT NULL
    GROUP BY parent.${formatIdentifier(parentGroupColumn.columnName)}
    ORDER BY related_row_count DESC, parent.${formatIdentifier(parentGroupColumn.columnName)} ASC
    LIMIT ${ROW_PREVIEW_LIMIT}
  `;

  return finalizeCandidate({
    prompt: `Which ${parentEntity.plural} have the most related ${childEntity.plural}? Show the top ${ROW_PREVIEW_LIMIT} with counts.`,
    sql,
    pattern: 'join_agg',
    difficulty: 'hard',
    schemaName: childProfile.table.schemaName,
    tablesUsed: [childProfile.table.tableFqn, parentProfile.table.tableFqn],
  });
}

function buildMultiJoinCandidate(
  firstProfile: TableProfile,
  middleProfile: TableProfile,
  lastProfile: TableProfile,
  firstHop: SchemaForeignKey,
  secondHop: SchemaForeignKey,
): Candidate | null {
  if (firstProfile.rowCount === 0 || middleProfile.rowCount === 0 || lastProfile.rowCount === 0) {
    return null;
  }

  const firstEntity = getEntityLabels(firstProfile.table.tableName);
  const middleEntity = getEntityLabels(middleProfile.table.tableName);
  const lastEntity = getEntityLabels(lastProfile.table.tableName);
  if (!firstEntity || !middleEntity || !lastEntity) {
    return null;
  }

  const firstColumn = getBusinessColumns(firstProfile, new Set(firstHop.fromColumns), 1)[0];
  const middleColumn = getBusinessColumns(
    middleProfile,
    new Set([...firstHop.toColumns, ...secondHop.fromColumns]),
    1,
  )[0];
  const lastColumn = getBusinessColumns(lastProfile, new Set(secondHop.toColumns), 1)[0];

  if (!firstColumn || !middleColumn || !lastColumn) {
    return null;
  }

  const sql = `
    SELECT first_table.${formatIdentifier(firstColumn.columnName)}, middle_table.${formatIdentifier(
      middleColumn.columnName,
    )}, last_table.${formatIdentifier(lastColumn.columnName)}
    FROM ${formatQualifiedTable(firstProfile.table, 'first_table')}
    JOIN ${formatQualifiedTable(middleProfile.table, 'middle_table')}
      ON ${buildJoinCondition(firstHop, 'first_table', 'middle_table')}
    JOIN ${formatQualifiedTable(lastProfile.table, 'last_table')}
      ON ${buildJoinCondition(secondHop, 'middle_table', 'last_table')}
    ${buildStableOrderBy(firstProfile.table, firstProfile.primaryKeyColumns, 'first_table') ? `ORDER BY ${buildStableOrderBy(firstProfile.table, firstProfile.primaryKeyColumns, 'first_table')}` : ''}
    LIMIT ${ROW_PREVIEW_LIMIT}
  `;

  return finalizeCandidate({
    prompt: `Show up to ${ROW_PREVIEW_LIMIT} ${firstEntity.plural} with their ${localizeLabelForEntity(
      firstEntity.singular,
      firstColumn.label,
    )}, the related ${scopeLabelWithEntity(middleEntity.singular, middleColumn.label)}, and the related ${scopeLabelWithEntity(
      lastEntity.singular,
      lastColumn.label,
    )}.`,
    sql,
    pattern: 'multi_join',
    difficulty: 'hard',
    schemaName: firstProfile.table.schemaName,
    tablesUsed: [
      firstProfile.table.tableFqn,
      middleProfile.table.tableFqn,
      lastProfile.table.tableFqn,
    ],
  });
}

function maybePushCandidate(
  target: Candidate[],
  rawKeySet: Set<string>,
  candidate: Candidate | null,
): void {
  if (!candidate) {
    return;
  }

  const rawKey = `${candidate.schemaName}|${candidate.pattern}|${normalizeWhitespace(candidate.prompt)}|${normalizeWhitespace(
    candidate.sql,
  )}`;
  if (rawKeySet.has(rawKey)) {
    return;
  }

  rawKeySet.add(rawKey);
  target.push(candidate);
}

async function validateCandidate(
  candidate: Candidate,
  sqlGuardService: SqlGuardService,
  postgresService: PostgresService,
  availableTables: SchemaContextTable[],
): Promise<ValidCandidate | null> {
  try {
    const normalizedSql = sqlGuardService.validateAndNormalize(candidate.sql, availableTables);
    const executionResult = await postgresService.executeReportQuery(normalizedSql);
    if (executionResult.rowCount <= 0 && executionResult.rows.length === 0) {
      return null;
    }

    return {
      ...candidate,
      normalizedSql,
    };
  } catch {
    return null;
  }
}

function selectCandidates(
  candidates: ValidCandidate[],
  schemaNames: string[],
  targetSize: number,
): ValidCandidate[] {
  const sortedCandidates = [...candidates].sort(compareValidCandidates);
  const candidatesBySchema = new Map<string, ValidCandidate[]>();
  const candidatesByPattern = new Map<Pattern, ValidCandidate[]>();

  for (const candidate of sortedCandidates) {
    const schemaBucket = candidatesBySchema.get(candidate.schemaName) ?? [];
    schemaBucket.push(candidate);
    candidatesBySchema.set(candidate.schemaName, schemaBucket);

    const patternBucket = candidatesByPattern.get(candidate.pattern) ?? [];
    patternBucket.push(candidate);
    candidatesByPattern.set(candidate.pattern, patternBucket);
  }

  const selected: ValidCandidate[] = [];
  const selectedSql = new Set<string>();
  const selectedPrompts = new Set<string>();
  const schemaCount = new Map<string, number>();
  const tableCount = new Map<string, number>();

  const trySelect = (candidate: ValidCandidate | null, relaxTableCap = false): boolean => {
    if (!candidate) {
      return false;
    }

    if (selectedSql.has(candidate.normalizedSql)) {
      return false;
    }

    const normalizedPrompt = normalizePrompt(candidate.prompt);
    if (selectedPrompts.has(normalizedPrompt)) {
      return false;
    }

    if (
      !relaxTableCap &&
      candidate.tablesUsed.some((tableFqn) => (tableCount.get(tableFqn) ?? 0) >= MAX_SELECTED_PER_TABLE)
    ) {
      return false;
    }

    selected.push(candidate);
    selectedSql.add(candidate.normalizedSql);
    selectedPrompts.add(normalizedPrompt);
    schemaCount.set(candidate.schemaName, (schemaCount.get(candidate.schemaName) ?? 0) + 1);
    for (const tableFqn of candidate.tablesUsed) {
      tableCount.set(tableFqn, (tableCount.get(tableFqn) ?? 0) + 1);
    }
    return true;
  };

  const coveragePatterns: Pattern[] = [
    'simple_select',
    'filter_eq',
    'group_by_count',
    'agg_avg',
    'distinct',
    'join_simple',
    'count_all',
  ];

  for (const schemaName of schemaNames) {
    const schemaCandidates = candidatesBySchema.get(schemaName) ?? [];
    let chosen = false;

    for (const pattern of coveragePatterns) {
      const candidate = findBestCandidate(
        schemaCandidates.filter((schemaCandidate) => schemaCandidate.pattern === pattern),
        schemaCount,
        tableCount,
        false,
        selectedSql,
        selectedPrompts,
      );
      if (trySelect(candidate)) {
        chosen = true;
        break;
      }
    }

    if (!chosen) {
      const fallbackCandidate = findBestCandidate(
        schemaCandidates,
        schemaCount,
        tableCount,
        false,
        selectedSql,
        selectedPrompts,
      );
      trySelect(fallbackCandidate);
    }
  }

  for (const [pattern, minimum] of PATTERN_MINIMUMS.entries()) {
    while (selected.length < targetSize && countSelectedByPattern(selected, pattern) < minimum) {
      const candidate = findBestCandidate(
        candidatesByPattern.get(pattern) ?? [],
        schemaCount,
        tableCount,
        false,
        selectedSql,
        selectedPrompts,
      );
      if (trySelect(candidate)) {
        continue;
      }

      const relaxedCandidate = findBestCandidate(
        candidatesByPattern.get(pattern) ?? [],
        schemaCount,
        tableCount,
        true,
        selectedSql,
        selectedPrompts,
      );
      if (!trySelect(relaxedCandidate, true)) {
        break;
      }
    }
  }

  while (selected.length < targetSize) {
    let madeProgress = false;

    for (const pattern of PATTERN_CYCLE) {
      const candidate = findBestCandidate(
        candidatesByPattern.get(pattern) ?? [],
        schemaCount,
        tableCount,
        false,
        selectedSql,
        selectedPrompts,
      );
      if (trySelect(candidate)) {
        madeProgress = true;
        if (selected.length >= targetSize) {
          break;
        }
      }
    }

    if (!madeProgress) {
      break;
    }
  }

  if (selected.length < targetSize) {
    for (const candidate of sortedCandidates) {
      if (selected.length >= targetSize) {
        break;
      }
      trySelect(candidate, true);
    }
  }

  return selected.slice(0, targetSize);
}

function findBestCandidate(
  candidates: ValidCandidate[],
  schemaCount: Map<string, number>,
  tableCount: Map<string, number>,
  relaxTableCap: boolean,
  selectedSql: Set<string>,
  selectedPrompts: Set<string>,
): ValidCandidate | null {
  let bestCandidate: ValidCandidate | null = null;

  for (const candidate of candidates) {
    if (selectedSql.has(candidate.normalizedSql)) {
      continue;
    }
    if (selectedPrompts.has(normalizePrompt(candidate.prompt))) {
      continue;
    }
    if (
      !relaxTableCap &&
      candidate.tablesUsed.some((tableFqn) => (tableCount.get(tableFqn) ?? 0) >= MAX_SELECTED_PER_TABLE)
    ) {
      continue;
    }

    if (!bestCandidate) {
      bestCandidate = candidate;
      continue;
    }

    const currentScore = candidateSelectionScore(candidate, schemaCount, tableCount);
    const bestScore = candidateSelectionScore(bestCandidate, schemaCount, tableCount);
    if (compareNumberTuples(currentScore, bestScore) < 0) {
      bestCandidate = candidate;
    }
  }

  return bestCandidate;
}

function candidateSelectionScore(
  candidate: ValidCandidate,
  schemaCount: Map<string, number>,
  tableCount: Map<string, number>,
): number[] {
  const schemaUsage = schemaCount.get(candidate.schemaName) ?? 0;
  const maxTableUsage = Math.max(0, ...candidate.tablesUsed.map((tableFqn) => tableCount.get(tableFqn) ?? 0));
  const totalTableUsage = candidate.tablesUsed.reduce(
    (sum, tableFqn) => sum + (tableCount.get(tableFqn) ?? 0),
    0,
  );

  return [schemaUsage, maxTableUsage, totalTableUsage];
}

function compareValidCandidates(left: ValidCandidate, right: ValidCandidate): number {
  const schemaDiff = left.schemaName.localeCompare(right.schemaName);
  if (schemaDiff !== 0) {
    return schemaDiff;
  }

  const sqlDiff = left.normalizedSql.localeCompare(right.normalizedSql);
  if (sqlDiff !== 0) {
    return sqlDiff;
  }

  return left.prompt.localeCompare(right.prompt);
}

function countSelectedByPattern(
  candidates: ValidCandidate[],
  pattern: Pattern,
): number {
  return candidates.filter((candidate) => candidate.pattern === pattern).length;
}

function groupProfilesBySchema(profiles: TableProfile[]): Map<string, TableProfile[]> {
  const result = new Map<string, TableProfile[]>();

  for (const profile of profiles) {
    const existing = result.get(profile.table.schemaName) ?? [];
    existing.push(profile);
    result.set(profile.table.schemaName, existing);
  }

  for (const items of result.values()) {
    items.sort((left, right) => left.table.tableFqn.localeCompare(right.table.tableFqn));
  }

  return result;
}

function pickDisplayColumns(
  profile: TableProfile,
  excludedColumns: Set<string>,
  limit: number,
): string[] {
  const rankedColumns = [...profile.table.columns].sort((left, right) => {
    const scoreDiff = displayColumnScore(profile, right, excludedColumns) - displayColumnScore(profile, left, excludedColumns);
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    return left.localeCompare(right);
  });

  return uniqueColumns(
    rankedColumns.filter((columnName) => !excludedColumns.has(columnName)),
    limit,
  );
}

function displayColumnScore(
  profile: TableProfile,
  columnName: string,
  excludedColumns: Set<string>,
): number {
  if (excludedColumns.has(columnName)) {
    return -100;
  }

  const normalized = columnName.toLowerCase();
  let score = 0;
  const label = getColumnLabel(columnName);

  if (!label) {
    score -= 60;
  }

  if (/name|title|label/.test(normalized)) {
    score += 50;
  }
  if (/description|summary|comment|text/.test(normalized)) {
    score += 35;
  }
  if (/date|year|time/.test(normalized)) {
    score += 25;
  }
  if (isTextLikeType(profile.table.columnTypes[columnName])) {
    score += 20;
  }
  if (isDateLikeType(profile.table.columnTypes[columnName])) {
    score += 15;
  }
  if (isNumericType(profile.table.columnTypes[columnName])) {
    score += 10;
  }
  if (isIdLikeColumn(columnName)) {
    score -= 20;
  }

  return score;
}

function pickEqualityColumn(profile: TableProfile, foreignKeyColumns: Set<string>): string | null {
  const candidates = [
    ...profile.categoricalColumns,
    ...profile.textColumns,
    ...profile.numericColumns,
    ...profile.dateColumns,
  ];

  for (const columnName of candidates) {
    if (!getColumnLabel(columnName)) {
      continue;
    }

    if (profile.sampleValuesByColumn[columnName] === undefined) {
      continue;
    }

    if (
      isTextLikeType(profile.table.columnTypes[columnName]) &&
      (foreignKeyColumns.has(columnName) || isIdLikeColumn(columnName))
    ) {
      continue;
    }

    const stringValue = String(profile.sampleValuesByColumn[columnName]);
    if (isTextLikeType(profile.table.columnTypes[columnName]) && stringValue.length > 60) {
      continue;
    }

    return columnName;
  }

  return null;
}

function pickStringMatchColumn(profile: TableProfile): string | null {
  for (const columnName of profile.textColumns) {
    if (!getColumnLabel(columnName)) {
      continue;
    }

    const value = profile.sampleValuesByColumn[columnName];
    if (value === undefined) {
      continue;
    }

    const token = extractSearchToken(String(value));
    if (token) {
      return columnName;
    }
  }

  return null;
}

function pickComparisonColumn(profile: TableProfile): string | null {
  const candidates = [...profile.numericColumns, ...profile.dateColumns];

  for (const columnName of candidates) {
    const label = getColumnLabel(columnName);
    if (!label) {
      continue;
    }

    if (
      profile.sampleValuesByColumn[columnName] !== undefined &&
      (isDateLikeType(profile.table.columnTypes[columnName]) || isBusinessMeasureLabel(label))
    ) {
      return columnName;
    }
  }

  return null;
}

function pickNullableColumn(profile: TableProfile): string | null {
  return (
    profile.nullableColumns.find(
      (columnName) => !isIdLikeColumn(columnName) && Boolean(getColumnLabel(columnName)),
    ) ??
    profile.nullableColumns.find((columnName) => Boolean(getColumnLabel(columnName))) ??
    null
  );
}

function pickGroupColumn(profile: TableProfile, foreignKeyColumns: Set<string>): string | null {
  const rankedCandidates = [
    ...profile.categoricalColumns,
    ...profile.textColumns.filter((columnName) => !isIdLikeColumn(columnName)),
    ...Array.from(foreignKeyColumns),
    ...profile.textColumns,
  ];

  for (const columnName of rankedCandidates) {
    if (!profile.table.columns.includes(columnName)) {
      continue;
    }
    if (profile.sampleValuesByColumn[columnName] === undefined) {
      continue;
    }

    const label = getColumnLabel(columnName);
    if (!label) {
      continue;
    }

    if (
      !isCategoryLikeLabel(label) &&
      !/\b(name|title|city|state|country|department|genre|role|language|status|type)\b/i.test(
        label,
      )
    ) {
      continue;
    }

    return columnName;
  }

  return null;
}

function pickDistinctColumn(profile: TableProfile, foreignKeyColumns: Set<string>): string | null {
  const candidates = [
    ...profile.categoricalColumns,
    ...profile.textColumns.filter((columnName) => !isIdLikeColumn(columnName)),
    ...Array.from(foreignKeyColumns),
    ...profile.table.columns,
  ];

  for (const columnName of candidates) {
    if (!profile.table.columns.includes(columnName)) {
      continue;
    }
    if (profile.sampleValuesByColumn[columnName] === undefined) {
      continue;
    }

    const label = getColumnLabel(columnName);
    if (!label) {
      continue;
    }

    if (
      isCategoryLikeLabel(label) ||
      /\b(name|title|city|state|country|department|genre|role|language|status|type)\b/i.test(
        label,
      )
    ) {
      return columnName;
    }
  }

  return null;
}

function pickNumericMeasureColumn(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): string | null {
  const ranked = [...profile.numericColumns].sort((left, right) => {
    const scoreDiff =
      measureColumnScore(profile, left, foreignKeyColumns) -
      measureColumnScore(profile, right, foreignKeyColumns);
    if (scoreDiff !== 0) {
      return -scoreDiff;
    }
    return left.localeCompare(right);
  });

  return (
    ranked.find(
      (columnName) => measureColumnScore(profile, columnName, foreignKeyColumns) >= 0,
    ) ?? null
  );
}

function measureColumnScore(
  profile: TableProfile,
  columnName: string,
  foreignKeyColumns: Set<string>,
): number {
  const normalized = columnName.toLowerCase();
  const label = getColumnLabel(columnName);
  if (!label) {
    return -100;
  }

  let score = 0;

  if (/amount|price|cost|qty|quantity|score|salary|budget|duration|age|year|count|number|total|size|rating|revenue|value|population/.test(normalized)) {
    score += 50;
  }
  if (isBusinessMeasureLabel(label)) {
    score += 40;
  }
  if (/sum|avg|min|max/.test(normalized)) {
    score += 20;
  }
  if (foreignKeyColumns.has(columnName)) {
    score -= 30;
  }
  if (profile.primaryKeyColumns.includes(columnName)) {
    score -= 30;
  }
  if (isIdLikeColumn(columnName)) {
    score -= 40;
  }

  return score;
}

function pickDateMeasureColumn(profile: TableProfile): string | null {
  return (
    profile.dateColumns.find((columnName) => Boolean(getColumnLabel(columnName))) ?? null
  );
}

function pickOrderColumn(
  profile: TableProfile,
  foreignKeyColumns: Set<string>,
): string | null {
  return (
    pickNumericMeasureColumn(profile, foreignKeyColumns) ??
    pickDateMeasureColumn(profile) ??
    null
  );
}

function buildJoinCondition(
  foreignKey: SchemaForeignKey,
  fromAlias: string,
  toAlias: string,
): string {
  return foreignKey.fromColumns
    .map(
      (fromColumnName, index) =>
        `${fromAlias}.${formatIdentifier(fromColumnName)} = ${toAlias}.${formatIdentifier(
          foreignKey.toColumns[index] ?? '',
        )}`,
    )
    .join(' AND ');
}

function buildStableOrderBy(
  table: SchemaContextTable,
  primaryKeyColumns: string[],
  alias?: string,
): string {
  const orderedColumns =
    primaryKeyColumns.length > 0
      ? primaryKeyColumns
      : table.columns.filter((columnName) => isOrderableType(table.columnTypes[columnName])).slice(0, 1);

  return orderedColumns
    .map((columnName) => `${alias ? `${alias}.` : ''}${formatIdentifier(columnName)} ASC`)
    .join(', ');
}

function formatQualifiedTable(table: SchemaContextTable, alias?: string): string {
  const base = `${formatIdentifier(table.schemaName)}.${formatIdentifier(table.tableName)}`;
  return alias ? `${base} AS ${alias}` : base;
}

function formatIdentifier(identifier: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(identifier)
    ? identifier
    : `"${identifier.replace(/"/g, '""')}"`;
}

function formatTypedLiteral(value: unknown, columnType: string): string {
  if (value === null || value === undefined) {
    return 'NULL';
  }

  if (isBooleanType(columnType)) {
    return value === true || String(value).toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
  }

  if (isNumericType(columnType)) {
    const numericString = typeof value === 'number' ? String(value) : String(value).trim();
    if (/^-?\d+(\.\d+)?$/.test(numericString)) {
      return numericString;
    }
  }

  const stringValue =
    value instanceof Date
      ? value.toISOString()
      : Buffer.isBuffer(value)
        ? value.toString('hex')
        : String(value);

  return `'${stringValue.replace(/'/g, "''")}'`;
}

function formatPromptValue(value: unknown): string {
  const raw =
    value instanceof Date
      ? value.toISOString()
      : Buffer.isBuffer(value)
        ? value.toString('hex')
        : String(value);
  const trimmed = raw.length > 40 ? `${raw.slice(0, 37)}...` : raw;
  return /^-?\d+(\.\d+)?$/.test(trimmed) ? trimmed : `"${trimmed}"`;
}

function finalizeCandidate(candidate: Candidate | null): Candidate | null {
  if (!candidate) {
    return null;
  }

  const normalizedPrompt = normalizeBusinessPrompt(candidate.prompt);
  if (!passesPromptQuality(normalizedPrompt, candidate.schemaName)) {
    return null;
  }

  return {
    ...candidate,
    prompt: normalizedPrompt,
  };
}

function getEntityLabels(tableName: string): EntityLabels | null {
  const normalized = tableName.toLowerCase();
  const override = ENTITY_LABEL_OVERRIDES.get(normalized);
  if (override) {
    return override;
  }

  const words = getBusinessWords(tableName, 'entity');
  if (!words?.length) {
    return null;
  }

  const basePhrase = words.join(' ');
  const singular = singularizePhrase(basePhrase);
  return {
    singular,
    plural: singular === basePhrase ? pluralizePhrase(singular) : basePhrase,
  };
}

function getColumnLabel(columnName: string): string | null {
  const normalized = columnName.toLowerCase();
  const override = IDENTIFIER_LABEL_OVERRIDES.get(normalized);
  if (override) {
    return override;
  }

  const words = getBusinessWords(columnName, 'attribute');
  if (!words?.length) {
    return null;
  }

  const label = words.join(' ');
  if (/\b(id|code|database|schema|table|column|row|record|field)\b/i.test(label)) {
    return null;
  }

  return label;
}

function getBusinessWords(
  identifier: string,
  kind: 'entity' | 'attribute',
): string[] | null {
  const normalized = identifier.toLowerCase();
  const splitOverride = IDENTIFIER_SPLIT_OVERRIDES.get(normalized);
  let tokens = splitOverride ?? splitIdentifier(identifier);

  if (kind === 'entity') {
    if (tokens[0] === 'view' || tokens[0] === 'ref') {
      return null;
    }

    if (tokens[0] === 'has') {
      tokens = tokens.slice(1);
    }

    if (tokens.includes('participates') && tokens.includes('in')) {
      tokens = tokens.filter((token) => token !== 'participates' && token !== 'in');
      tokens.push('participation');
    }
  }

  if (!tokens.length) {
    return null;
  }

  const expanded: string[] = [];
  for (const token of tokens) {
    if (DISALLOWED_IDENTIFIER_TOKENS.has(token)) {
      return null;
    }

    const tokenExpansion = TOKEN_EXPANSIONS.get(token);
    if (tokenExpansion) {
      expanded.push(...tokenExpansion);
      continue;
    }

    if (!isReadableToken(token)) {
      return null;
    }

    expanded.push(token);
  }

  return expanded.length > 0 ? expanded : null;
}

function splitIdentifier(identifier: string): string[] {
  const normalized = identifier
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .toLowerCase()
    .replace(/^_+|_+$/g, '');

  if (!normalized) {
    return [];
  }

  return normalized.split('_').filter(Boolean);
}

function isReadableToken(token: string): boolean {
  if (!/^[a-z]+$/.test(token)) {
    return false;
  }

  if (DISALLOWED_IDENTIFIER_TOKENS.has(token)) {
    return false;
  }

  if (token.length <= 2 && !ALLOWED_SHORT_TOKENS.has(token)) {
    return false;
  }

  if (/^(?:f\d+|[a-z]{1,5}id|tmp|temp|ref|xref|yn)$/i.test(token)) {
    return false;
  }

  return true;
}

function pluralizePhrase(phrase: string): string {
  if (phrase === 'staff') {
    return 'staff';
  }
  if (phrase === 'aircraft') {
    return 'aircraft';
  }
  if (phrase === 'person') {
    return 'people';
  }
  if (phrase === 'faculty member') {
    return 'faculty members';
  }

  const words = phrase.split(' ');
  const lastWord = words.at(-1);
  if (!lastWord) {
    return phrase;
  }

  let pluralLastWord = lastWord;
  if (lastWord.endsWith('s')) {
    pluralLastWord = lastWord;
  } else if (/[^aeiou]y$/.test(lastWord)) {
    pluralLastWord = `${lastWord.slice(0, -1)}ies`;
  } else if (/(s|x|z|ch|sh)$/.test(lastWord)) {
    pluralLastWord = `${lastWord}es`;
  } else {
    pluralLastWord = `${lastWord}s`;
  }

  return [...words.slice(0, -1), pluralLastWord].join(' ');
}

function singularizePhrase(phrase: string): string {
  if (phrase === 'staff' || phrase === 'aircraft') {
    return phrase;
  }
  if (phrase === 'people') {
    return 'person';
  }
  if (phrase === 'faculty members') {
    return 'faculty member';
  }

  const words = phrase.split(' ');
  const lastWord = words.at(-1);
  if (!lastWord) {
    return phrase;
  }

  let singularLastWord = lastWord;
  if (/ies$/.test(lastWord) && lastWord.length > 3) {
    singularLastWord = `${lastWord.slice(0, -3)}y`;
  } else if (/sses$/.test(lastWord)) {
    singularLastWord = lastWord.slice(0, -2);
  } else if (/(ches|shes|xes|zes)$/.test(lastWord)) {
    singularLastWord = lastWord.slice(0, -2);
  } else if (/ses$/.test(lastWord) && !/sses$/.test(lastWord)) {
    singularLastWord = lastWord.slice(0, -2);
  } else if (lastWord.endsWith('s') && !lastWord.endsWith('ss')) {
    singularLastWord = lastWord.slice(0, -1);
  }

  return [...words.slice(0, -1), singularLastWord].join(' ');
}

function getBusinessColumns(
  profile: TableProfile,
  excludedColumns: Set<string>,
  limit: number,
): BusinessColumn[] {
  const rankedColumns = [...profile.table.columns].sort((left, right) => {
    const scoreDiff =
      displayColumnScore(profile, right, excludedColumns) -
      displayColumnScore(profile, left, excludedColumns);
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    return left.localeCompare(right);
  });

  const selected: BusinessColumn[] = [];
  for (const columnName of rankedColumns) {
    if (excludedColumns.has(columnName)) {
      continue;
    }

    const label = getColumnLabel(columnName);
    if (!label) {
      continue;
    }

    selected.push({ columnName, label });
    if (selected.length >= limit) {
      break;
    }
  }

  return selected;
}

function joinBusinessLabels(labels: string[]): string {
  if (labels.length === 0) {
    return '';
  }

  if (labels.length === 1) {
    return labels[0];
  }

  if (labels.length === 2) {
    return `${labels[0]} and ${labels[1]}`;
  }

  return `${labels.slice(0, -1).join(', ')}, and ${labels.at(-1)}`;
}

function normalizeBusinessPrompt(prompt: string): string {
  let normalized = normalizeWhitespace(prompt);

  normalized = normalized.replace(/\bwith their and the related\b/gi, 'with the related');
  normalized = normalized.replace(/\bwith their and\b/gi, 'with their');

  let previous = '';
  while (previous !== normalized) {
    previous = normalized;
    normalized = normalized.replace(/\b([A-Za-z]+)\s+\1\b/gi, '$1');
  }

  return normalized;
}

function localizeLabelForEntity(entitySingular: string, label: string): string {
  const normalizedEntity = entitySingular.toLowerCase();
  const normalizedLabel = label.toLowerCase();
  if (normalizedLabel === normalizedEntity) {
    return 'name';
  }

  if (normalizedLabel.startsWith(`${normalizedEntity} `)) {
    return label.slice(entitySingular.length + 1);
  }

  const lastEntityWord = normalizedEntity.split(' ').at(-1);
  if (lastEntityWord && normalizedLabel === lastEntityWord) {
    return 'name';
  }

  if (lastEntityWord && normalizedLabel.startsWith(`${lastEntityWord} `)) {
    return label.slice(lastEntityWord.length + 1);
  }

  return label;
}

function scopeLabelWithEntity(entitySingular: string, label: string): string {
  const localizedLabel = localizeLabelForEntity(entitySingular, label);
  if (!localizedLabel || localizedLabel === entitySingular) {
    return entitySingular;
  }

  return `${entitySingular} ${localizedLabel}`;
}

function isCategoryLikeLabel(label: string): boolean {
  return /\b(status|type|category|country|city|state|department|genre|role|result|party|publisher|company|theme|language|membership|location|color|size|class|level)\b/i.test(
    label,
  );
}

function isBusinessMeasureLabel(label: string): boolean {
  if (/\b(phone|fax|postal|website|email|address|name|title|description|text)\b/i.test(label)) {
    return false;
  }

  return /\b(age|price|cost|salary|rating|score|duration|year|budget|amount|quantity|attendance|enrollment|population|revenue|passengers|platforms|ranking|rank|weight|height|mileage|distance|sales|income|balance|count|time|date)\b/i.test(
    label,
  );
}

function passesPromptQuality(prompt: string, schemaName: string): boolean {
  if (!prompt.trim()) {
    return false;
  }

  if (DISALLOWED_PROMPT_PATTERNS.some((pattern) => pattern.test(prompt))) {
    return false;
  }

  const normalizedSchemaName = humanizeIdentifier(schemaName).toLowerCase();
  if (normalizedSchemaName && prompt.toLowerCase().includes(normalizedSchemaName)) {
    return false;
  }

  return !/_/.test(prompt);
}

function humanizeIdentifier(identifier: string): string {
  return identifier.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

function humanizeColumnList(columnNames: string[]): string {
  return columnNames.map((columnName) => humanizeIdentifier(columnName)).join(' and ');
}

function isBenchmarkSchema(schemaName: string): boolean {
  return !(
    schemaName === 'public' ||
    schemaName === 'spider_meta' ||
    schemaName === 'pg_toast' ||
    schemaName.startsWith('pg_temp_') ||
    schemaName.startsWith('pg_toast_temp_')
  );
}

function isTextLikeType(columnType: string | undefined): boolean {
  if (!columnType) {
    return false;
  }

  const normalized = columnType.toLowerCase();
  return (
    normalized.includes('text') ||
    normalized.includes('character') ||
    normalized === 'varchar' ||
    normalized === 'bpchar' ||
    normalized === 'citext' ||
    normalized === 'uuid'
  );
}

function isNumericType(columnType: string | undefined): boolean {
  if (!columnType) {
    return false;
  }

  return new Set([
    'smallint',
    'integer',
    'bigint',
    'numeric',
    'decimal',
    'real',
    'double precision',
  ]).has(columnType.toLowerCase());
}

function isDateLikeType(columnType: string | undefined): boolean {
  if (!columnType) {
    return false;
  }

  return new Set([
    'date',
    'timestamp without time zone',
    'timestamp with time zone',
    'time without time zone',
    'time with time zone',
  ]).has(columnType.toLowerCase());
}

function isBooleanType(columnType: string | undefined): boolean {
  return columnType?.toLowerCase() === 'boolean';
}

function isOrderableType(columnType: string | undefined): boolean {
  if (!columnType) {
    return false;
  }

  const normalized = columnType.toLowerCase();
  return (
    isTextLikeType(normalized) ||
    isNumericType(normalized) ||
    isDateLikeType(normalized) ||
    isBooleanType(normalized)
  );
}

function isIdLikeColumn(columnName: string): boolean {
  const normalized = columnName.toLowerCase();
  return (
    normalized === 'id' ||
    normalized.endsWith('_id') ||
    /^(?:[a-z]{1,5}id)$/.test(normalized)
  );
}

function extractSearchToken(input: string): string | null {
  const match = input.trim().match(/[A-Za-z0-9]{3,}/);
  if (!match) {
    return null;
  }

  return match[0].slice(0, 8);
}

function uniqueColumns(columnNames: string[], maxLength: number): string[] {
  return Array.from(new Set(columnNames)).slice(0, maxLength);
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizePrompt(value: string): string {
  return normalizeWhitespace(value).toLowerCase();
}

function compareNumberTuples(left: number[], right: number[]): number {
  const maxLength = Math.max(left.length, right.length);
  for (let index = 0; index < maxLength; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    if (leftValue !== rightValue) {
      return leftValue - rightValue;
    }
  }
  return 0;
}

async function mapWithConcurrency<T, U>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<U>,
): Promise<U[]> {
  if (items.length === 0) {
    return [];
  }

  const results = new Array<U>(items.length);
  let nextIndex = 0;

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      if (currentIndex >= items.length) {
        return;
      }

      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  });

  await Promise.all(runners);
  return results;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
