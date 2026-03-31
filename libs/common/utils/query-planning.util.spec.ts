import { QUERY_COMPLEXITY_CUE_DEFINITIONS } from '@common/constants';

import {
  buildSchemaJoinOptionKey,
  buildSchemaJoinOptions,
  classifyPromptComplexity,
  doesJoinMatchJoinOption,
  scopeSchemaJoinOptions,
} from './query-planning.util';

describe('query-planning.util', () => {
  it('classifies prompts using centralized cue definitions', () => {
    const cueDefinitions = QUERY_COMPLEXITY_CUE_DEFINITIONS as unknown as Array<{
      cueId: string;
      level: 'simple' | 'complex';
      patterns: RegExp[];
    }>;
    const injectedCue = {
      cueId: 'test_only_complexity_cue',
      level: 'complex' as const,
      patterns: [/\bfrabjous\b/i],
    };

    cueDefinitions.push(injectedCue);

    try {
      expect(classifyPromptComplexity('show frabjous totals')).toEqual({
        level: 'complex',
        matchedCueIds: ['test_only_complexity_cue'],
      });
    } finally {
      cueDefinitions.pop();
    }
  });

  it('builds, deduplicates, and scopes join options from FK and business-key metadata', () => {
    const joinOptions = buildSchemaJoinOptions(
      [
        {
          constraintName: 'child_parent_fk',
          fromTableFqn: 'public.child',
          fromColumns: ['parentId'],
          toTableFqn: 'public.parent',
          toColumns: ['id'],
        },
      ],
      [
        {
          fromTableFqn: 'public.parent',
          fromColumns: ['id'],
          toTableFqn: 'public.child',
          toColumns: ['parentId'],
          description: 'Duplicate business-key mapping.',
        },
        {
          fromTableFqn: 'public.audit',
          fromColumns: ['businessId'],
          toTableFqn: 'public.parent',
          toColumns: ['businessId'],
          description: 'Curated business-key join.',
        },
      ],
    );

    expect(joinOptions).toHaveLength(2);
    expect(scopeSchemaJoinOptions(joinOptions, ['public.child', 'public.parent'])).toEqual([
      expect.objectContaining({
        source: 'foreign_key',
        fromTableFqn: 'public.child',
        toTableFqn: 'public.parent',
      }),
    ]);
  });

  it('matches joins independent of direction when validating candidate options', () => {
    const optionKey = buildSchemaJoinOptionKey({
      fromTableFqn: 'public.child',
      fromColumns: ['parentId', 'tenantId'],
      toTableFqn: 'public.parent',
      toColumns: ['id', 'tenantId'],
    });

    expect(
      doesJoinMatchJoinOption(
        {
          fromTableFqn: 'public.parent',
          fromColumns: ['id', 'tenantId'],
          toTableFqn: 'public.child',
          toColumns: ['parentId', 'tenantId'],
        },
        [
          {
            optionKey,
            source: 'foreign_key',
            fromTableFqn: 'public.child',
            fromColumns: ['parentId', 'tenantId'],
            toTableFqn: 'public.parent',
            toColumns: ['id', 'tenantId'],
            constraintName: 'child_parent_fk',
          },
        ],
      ),
    ).toBe(true);
  });
});
