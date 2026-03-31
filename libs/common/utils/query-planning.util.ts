import {
  QUERY_COMPLEXITY_CUE_DEFINITIONS,
  QUERY_COMPLEXITY_LEVELS,
} from '@common/constants';
import {
  BusinessKeyJoin,
  QueryComplexityProfile,
  SchemaForeignKey,
  SchemaJoinOption,
} from '@common/types';

export function classifyPromptComplexity(prompt: string): QueryComplexityProfile {
  const matchedCueIds = QUERY_COMPLEXITY_CUE_DEFINITIONS.filter((definition) =>
    definition.patterns.some((pattern) => pattern.test(prompt)),
  ).map((definition) => definition.cueId);

  return {
    level: matchedCueIds.length
      ? QUERY_COMPLEXITY_LEVELS.COMPLEX
      : QUERY_COMPLEXITY_LEVELS.SIMPLE,
    matchedCueIds,
  };
}

export function buildSchemaJoinOptions(
  foreignKeys: SchemaForeignKey[],
  businessKeyJoins: BusinessKeyJoin[] = [],
): SchemaJoinOption[] {
  const optionByKey = new Map<string, SchemaJoinOption>();

  for (const foreignKey of foreignKeys) {
    const option = {
      optionKey: buildSchemaJoinOptionKey({
        fromTableFqn: foreignKey.fromTableFqn,
        fromColumns: foreignKey.fromColumns,
        toTableFqn: foreignKey.toTableFqn,
        toColumns: foreignKey.toColumns,
      }),
      source: 'foreign_key' as const,
      fromTableFqn: foreignKey.fromTableFqn,
      fromColumns: [...foreignKey.fromColumns],
      toTableFqn: foreignKey.toTableFqn,
      toColumns: [...foreignKey.toColumns],
      constraintName: foreignKey.constraintName,
    };
    optionByKey.set(option.optionKey, option);
  }

  for (const businessKeyJoin of businessKeyJoins) {
    const optionKey = buildSchemaJoinOptionKey(businessKeyJoin);
    if (optionByKey.has(optionKey)) {
      continue;
    }

    optionByKey.set(optionKey, {
      optionKey,
      source: 'business_key',
      fromTableFqn: businessKeyJoin.fromTableFqn,
      fromColumns: [...businessKeyJoin.fromColumns],
      toTableFqn: businessKeyJoin.toTableFqn,
      toColumns: [...businessKeyJoin.toColumns],
      description: businessKeyJoin.description,
    });
  }

  return Array.from(optionByKey.values()).sort((left, right) =>
    left.optionKey.localeCompare(right.optionKey),
  );
}

export function scopeSchemaJoinOptions(
  joinOptions: SchemaJoinOption[],
  tableFqns: Iterable<string>,
): SchemaJoinOption[] {
  const tableSet = new Set(tableFqns);
  return joinOptions.filter(
    (joinOption) =>
      tableSet.has(joinOption.fromTableFqn) && tableSet.has(joinOption.toTableFqn),
  );
}

export function buildSchemaJoinOptionKey(joinLike: {
  fromTableFqn: string;
  fromColumns: string[];
  toTableFqn: string;
  toColumns: string[];
}): string {
  const normalized =
    joinLike.fromTableFqn.localeCompare(joinLike.toTableFqn) <= 0
      ? {
          leftTableFqn: joinLike.fromTableFqn,
          leftColumns: joinLike.fromColumns,
          rightTableFqn: joinLike.toTableFqn,
          rightColumns: joinLike.toColumns,
        }
      : {
          leftTableFqn: joinLike.toTableFqn,
          leftColumns: joinLike.toColumns,
          rightTableFqn: joinLike.fromTableFqn,
          rightColumns: joinLike.fromColumns,
        };

  const pairKeys = normalized.leftColumns
    .map((leftColumn, index) => `${leftColumn}->${normalized.rightColumns[index] ?? ''}`)
    .sort((left, right) => left.localeCompare(right));

  return `${normalized.leftTableFqn}|${normalized.rightTableFqn}|${pairKeys.join('&')}`;
}

export function doesJoinMatchJoinOption(
  joinLike: {
    fromTableFqn: string;
    fromColumns: string[];
    toTableFqn: string;
    toColumns: string[];
  },
  joinOptions: SchemaJoinOption[],
): boolean {
  const optionKey = buildSchemaJoinOptionKey(joinLike);
  return joinOptions.some((joinOption) => joinOption.optionKey === optionKey);
}
