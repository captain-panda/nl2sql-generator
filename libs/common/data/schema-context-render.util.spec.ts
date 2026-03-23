import type { SchemaContextTable, SchemaSummary } from '@common/types';

import {
  buildExactColumnMapText,
  buildRichSchemaContextText,
  buildSchemaEmbeddingDescription,
  buildTableEmbeddingDescription,
  getNormalizedTableEmbeddingMetadata,
} from './schema-context-render.util';

describe('schema-context-render.util', () => {
  const schemaSummaries: SchemaSummary[] = [
    {
      schemaName: 'spider_meta',
      summary: 'Spider benchmark metadata.',
    },
    {
      schemaName: 'academic',
      summary: 'Academic publication graph.',
    },
  ];

  const availableTables: SchemaContextTable[] = [
    {
      tableFqn: 'public.customer',
      schemaName: 'public',
      tableName: 'customer',
      description: 'Customer rows.',
      columns: ['partnerId', 'id', 'status'],
      columnTypes: {
        partnerId: 'uuid',
        id: 'integer',
        status: 'text',
      },
      categoricalValueHints: {
        status: ['INACTIVE', 'ACTIVE'],
      },
    },
    {
      tableFqn: 'spider_meta.child',
      schemaName: 'spider_meta',
      tableName: 'child',
      description: 'Child rows.',
      columns: ['parent_seq', 'parent_id'],
      columnTypes: {
        parent_seq: 'integer',
        parent_id: 'integer',
      },
    },
  ];

  it('renders stable schema context with sorted columns and categorical hints', () => {
    expect(
      buildRichSchemaContextText({
        schemaSummaries,
        availableTables,
      }),
    ).toBe([
      'Selected schema summaries:',
      '- academic: Academic publication graph.',
      '- spider_meta: Spider benchmark metadata.',
      'Selected tables:',
      '- public.customer',
      '  Description: Customer rows.',
      '  Columns: id: integer, "partnerId": uuid, status: text',
      '  Categorical value hints: status=[ACTIVE | INACTIVE]',
      '- spider_meta.child',
      '  Description: Child rows.',
      '  Columns: parent_id: integer, parent_seq: integer',
    ].join('\n'));
  });

  it('builds schema embedding descriptions with sorted table identifiers', () => {
    expect(
      buildSchemaEmbeddingDescription({
        schemaName: 'spider_meta',
        schemaSummary: 'Spider benchmark metadata.',
        tables: availableTables,
      }),
    ).toBe('Schema spider_meta. Spider benchmark metadata. Tables: spider_meta.child.');
  });

  it('builds table embedding descriptions with metadata already present at runtime', () => {
    expect(
      buildTableEmbeddingDescription({
        table: availableTables[0],
        schemaSummary: 'Customer operations.',
      }),
    ).toBe(
      'Schema public. Customer operations. Table public.customer. Description: Customer rows. Columns: id: integer, "partnerId": uuid, status: text. Categorical value hints: status=[ACTIVE | INACTIVE].',
    );
  });

  it('normalizes embedding metadata deterministically', () => {
    expect(
      getNormalizedTableEmbeddingMetadata({
        ...availableTables[0],
        categoricalValueHints: {
          status: [' INACTIVE', 'ACTIVE', 'ACTIVE '],
        },
      }),
    ).toEqual({
      columnTypes: {
        id: 'integer',
        partnerId: 'uuid',
        status: 'text',
      },
      categoricalValueHints: {
        status: ['ACTIVE', 'INACTIVE'],
      },
    });
  });

  it('builds a deterministic exact column map with original column casing', () => {
    expect(buildExactColumnMapText(availableTables)).toBe(`{
  "public.customer": [
    "id",
    "partnerId",
    "status"
  ],
  "spider_meta.child": [
    "parent_id",
    "parent_seq"
  ]
}`);
  });
});
