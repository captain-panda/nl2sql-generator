import type {
  SchemaContextTable,
  SchemaJoinOption,
  SchemaSummary,
} from '@common/types';

export interface BuildRichSchemaContextTextArgs {
  availableTables: SchemaContextTable[];
  schemaSummaries: SchemaSummary[];
}

export interface BuildSchemaEmbeddingDescriptionArgs {
  schemaName: string;
  schemaSummary: string;
  tables: SchemaContextTable[];
}

export interface BuildTableEmbeddingDescriptionArgs {
  table: SchemaContextTable;
  schemaSummary: string;
}

export function buildRichSchemaContextText({
  availableTables,
  schemaSummaries,
}: BuildRichSchemaContextTextArgs): string {
  const schemaSummaryLines = buildSchemaSummaryLines(schemaSummaries);
  const tableLines = availableTables
    .slice()
    .sort((left, right) => left.tableFqn.localeCompare(right.tableFqn))
    .map((table) => buildRichSchemaContextTableBlock(table));

  return [
    'Selected schema summaries:',
    ...(schemaSummaryLines.length ? schemaSummaryLines : ['- none']),
    'Selected tables:',
    ...(tableLines.length ? tableLines : ['- none']),
  ].join('\n');
}

export function buildSchemaEmbeddingDescription({
  schemaName,
  schemaSummary,
  tables,
}: BuildSchemaEmbeddingDescriptionArgs): string {
  const schemaTables = tables
    .filter((table) => table.schemaName === schemaName)
    .map((table) => table.tableFqn)
    .sort((left, right) => left.localeCompare(right));

  return [`Schema ${schemaName}. ${schemaSummary}`, renderSentence('Tables: ', schemaTables.length ? schemaTables.join(', ') : 'none')].join(' ');
}

export function buildExactColumnMapText(
  tables: SchemaContextTable[],
): string {
  const entries = tables
    .slice()
    .sort((left, right) => left.tableFqn.localeCompare(right.tableFqn))
    .map((table) => [
      table.tableFqn,
      table.columns
        .slice()
        .sort((left, right) => left.localeCompare(right)),
    ] as const);

  return JSON.stringify(Object.fromEntries(entries), null, 2);
}

export function buildJoinOptionsText(joinOptions: SchemaJoinOption[]): string {
  return joinOptions
    .slice()
    .sort((left, right) => left.optionKey.localeCompare(right.optionKey))
    .map((joinOption) => {
      const fromColumns = joinOption.fromColumns
        .map((columnName) => formatSqlIdentifier(columnName))
        .join(', ');
      const toColumns = joinOption.toColumns
        .map((columnName) => formatSqlIdentifier(columnName))
        .join(', ');
      const qualifier = joinOption.constraintName
        ? `${joinOption.source}:${joinOption.constraintName}`
        : joinOption.source;
      const descriptionSuffix = joinOption.description
        ? ` | ${joinOption.description}`
        : '';

      return `- [${qualifier}] ${joinOption.fromTableFqn}(${fromColumns}) -> ${joinOption.toTableFqn}(${toColumns})${descriptionSuffix}`;
    })
    .join('\n');
}

export function buildTableEmbeddingDescription({
  table,
  schemaSummary,
}: BuildTableEmbeddingDescriptionArgs): string {
  const metadata = buildTableMetadata(table);
  const parts = [
    `Schema ${table.schemaName}. ${schemaSummary}`,
    `Table ${table.tableFqn}.`,
    renderSentence('Description: ', metadata.descriptionText),
    renderSentence('Columns: ', metadata.columnsText),
  ];

  if (metadata.categoricalValueHintsText) {
    parts.push(
      renderSentence('Categorical value hints: ', metadata.categoricalValueHintsText),
    );
  }

  return parts.join(' ');
}

export function getNormalizedTableEmbeddingMetadata(
  table: SchemaContextTable,
): {
  columnTypes: Record<string, string>;
  categoricalValueHints?: Record<string, string[]>;
} {
  const sortedColumnTypes = Object.fromEntries(
    Object.entries(table.columnTypes)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([columnName, columnType]) => [columnName, columnType]),
  );

  const normalizedCategoricalValueHints = normalizeCategoricalValueHints(
    table.categoricalValueHints,
  );

  return normalizedCategoricalValueHints
    ? {
        columnTypes: sortedColumnTypes,
        categoricalValueHints: normalizedCategoricalValueHints,
      }
    : {
        columnTypes: sortedColumnTypes,
      };
}

function buildSchemaSummaryLines(schemaSummaries: SchemaSummary[]): string[] {
  return schemaSummaries
    .slice()
    .sort((left, right) => left.schemaName.localeCompare(right.schemaName))
    .map((schemaSummary) => `- ${schemaSummary.schemaName}: ${schemaSummary.summary}`);
}

function buildRichSchemaContextTableBlock(table: SchemaContextTable): string {
  const metadata = buildTableMetadata(table);
  const lines = [
    `- ${table.tableFqn}`,
    `  Description: ${metadata.descriptionText}`,
    `  Columns: ${metadata.columnsText}`,
  ];

  if (metadata.categoricalValueHintsText) {
    lines.push(`  Categorical value hints: ${metadata.categoricalValueHintsText}`);
  }

  return lines.join('\n');
}

function buildTableMetadata(table: SchemaContextTable): {
  descriptionText: string;
  columnsText: string;
  categoricalValueHintsText?: string;
} {
  const columnsText = table.columns
    .slice()
    .sort((left, right) => left.localeCompare(right))
    .map(
      (columnName) =>
        `${formatSqlIdentifier(columnName)}: ${table.columnTypes[columnName] ?? 'unknown'}`,
    )
    .join(', ');

  const normalizedCategoricalValueHints = normalizeCategoricalValueHints(
    table.categoricalValueHints,
  );

  const renderedCategoricalValueHints = normalizedCategoricalValueHints
    ? Object.entries(normalizedCategoricalValueHints)
        .map(([columnName, values]) => {
          const renderedValues = values.join(' | ');
          return renderedValues
            ? `${formatSqlIdentifier(columnName)}=[${renderedValues}]`
            : null;
        })
        .filter((entry): entry is string => Boolean(entry))
        .join(', ')
    : undefined;

  return renderedCategoricalValueHints
    ? {
        descriptionText: table.description || 'No description provided.',
        columnsText: columnsText || 'none',
        categoricalValueHintsText: renderedCategoricalValueHints,
      }
    : {
        descriptionText: table.description || 'No description provided.',
        columnsText: columnsText || 'none',
      };
}

function normalizeCategoricalValueHints(
  categoricalValueHints: SchemaContextTable['categoricalValueHints'],
): Record<string, string[]> | undefined {
  if (!categoricalValueHints) {
    return undefined;
  }

  const normalizedEntries = Object.entries(categoricalValueHints)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([columnName, values]) => {
      const normalizedValues = Array.from(
        new Set(values.map((value) => value.trim()).filter((value) => value.length > 0)),
      ).sort((left, right) => left.localeCompare(right));

      return [columnName, normalizedValues] as const;
    })
    .filter(([, values]) => values.length > 0);

  return normalizedEntries.length ? Object.fromEntries(normalizedEntries) : undefined;
}

function renderSentence(prefix: string, value: string): string {
  return `${prefix}${/[.!?]$/.test(value) ? value : `${value}.`}`;
}

function formatSqlIdentifier(identifier: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(identifier)
    ? identifier
    : `"${identifier.replace(/"/g, '""')}"`;
}
