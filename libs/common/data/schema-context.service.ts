import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import OpenAI from 'openai';

import { EnvService } from '@common/config/env';
import {
  QUERY_COMPLEXITY_LEVELS,
  QUERY_COMPLEXITY_RETRIEVAL_PROFILES,
} from '@common/constants';
import {
  EmbeddedContextItem,
  EmbeddedContextItemType,
  QueryComplexityProfile,
  SchemaContextGraph,
  SchemaContextTable,
} from '@common/types';
import {
  buildSchemaJoinOptions,
  classifyPromptComplexity,
  scopeSchemaJoinOptions,
  toPgVectorLiteral,
} from '@common/utils';

import { buildEmbeddedContextItems } from './context-embedding.util';
import { PostgresService } from './postgres.service';
import { SummaryCatalogService } from './summary-catalog.service';
import {
  applyTableDescriptionsFromCatalog,
  buildSchemaSummariesFromCatalog,
  getSchemaNamesFromTables,
} from './summary-catalog.util';
import { TableCatalogService } from './table-catalog.service';

interface ContextEmbeddingRow {
  item_key: string;
  schema_name: string;
}

interface ExistingEmbeddingMetadataRow {
  item_type: EmbeddedContextItemType;
  item_key: string;
  metadata_hash: string;
}

interface ContextEmbeddingAvailabilityRow {
  item_type: EmbeddedContextItemType;
  item_count: string;
}

interface ContextEmbeddingResult {
  vector: number[];
  description: string;
}

const CONTEXT_EMBEDDING_AVAILABILITY_CACHE_TTL_MS = 60_000;
const CONTEXT_EMBEDDINGS_TABLE_FQN = 'public.report_context_embeddings';
const CONTEXT_EMBEDDING_BATCH_SIZE = 32;
const MIN_CONTEXT_EMBEDDING_DESCRIPTION_LENGTH = 512;
const CONTEXT_EMBEDDING_TRUNCATION_FACTOR = 0.75;

@Injectable()
export class SchemaContextService implements OnModuleInit {
  private readonly logger = new Logger(SchemaContextService.name);
  private readonly openai: OpenAI;
  private bootstrapPromise: Promise<void> | null = null;
  private contextEmbeddingAvailabilityCache:
    | { value: boolean; expiresAtMs: number }
    | null = null;

  constructor(
    private readonly envService: EnvService,
    private readonly postgresService: PostgresService,
    private readonly tableCatalogService: TableCatalogService,
    private readonly summaryCatalogService: SummaryCatalogService,
  ) {
    this.openai = new OpenAI({ apiKey: this.envService.config.OPENAI_API_KEY });
  }

  onModuleInit(): void {
    if (this.envService.schemaEmbeddingBootstrapMode === 'startup') {
      this.startStartupEmbeddingBootstrap();
      return;
    }

    this.logger.log(
      'Schema embedding bootstrap mode is manual. Skipping startup curated context embedding refresh.',
    );
  }

  async getAllowedTables(): Promise<SchemaContextTable[]> {
    const graph = await this.getAllowedSchemaGraph();
    return graph.tables;
  }

  async getAllowedSchemaGraph(): Promise<SchemaContextGraph> {
    const graph = await this.tableCatalogService.getAllowedSchemaGraph();
    if (!graph.tables.length) {
      return graph;
    }

    const catalog = this.summaryCatalogService.getValidatedCatalog(graph.tables);
    const tables = applyTableDescriptionsFromCatalog(graph.tables, catalog);
    const joinOptions = buildSchemaJoinOptions(
      graph.foreignKeys,
      catalog.businessKeyJoins,
    );

    return {
      ...graph,
      tables,
      joinOptions,
      schemaSummaries: buildSchemaSummariesFromCatalog(tables, catalog),
    };
  }

  async getContextForPrompt(
    prompt: string,
    queryComplexityProfile?: QueryComplexityProfile,
  ): Promise<SchemaContextGraph> {
    const startMs = Date.now();
    const allowedGraph = await this.getAllowedSchemaGraph();
    if (!allowedGraph.tables.length) {
      this.logger.warn('No allowed report tables discovered from metadata.');
      return this.buildEmptyGraph();
    }

    const complexityProfile = queryComplexityProfile ?? classifyPromptComplexity(prompt);

    let tables = allowedGraph.tables;
    if (prompt.trim()) {
      const retrievedTables = await this.getRetrievedTablesForPrompt(
        prompt,
        allowedGraph.tables,
        complexityProfile,
      );
      if (retrievedTables.length > 0) {
        tables = retrievedTables;
      } else {
        this.logger.debug(
          'Context retrieval fallback [retrieved_tables_empty]: using full allowed graph.',
        );
      }
    } else {
      this.logger.debug('Prompt is empty. Falling back to all discovered tables.');
    }

    const selectedTableSet = new Set(tables.map((table) => table.tableFqn));
    const selectedSchemaSet = new Set(tables.map((table) => table.schemaName));
    const joinOptions = scopeSchemaJoinOptions(allowedGraph.joinOptions, selectedTableSet);
    const primaryKeys = allowedGraph.primaryKeys.filter((primaryKey) =>
      selectedTableSet.has(primaryKey.tableFqn),
    );
    const foreignKeys = allowedGraph.foreignKeys.filter((foreignKey) => {
      return (
        selectedTableSet.has(foreignKey.fromTableFqn) &&
        selectedTableSet.has(foreignKey.toTableFqn)
      );
    });
    const uniqueKeys = allowedGraph.uniqueKeys.filter((uniqueKey) =>
      selectedTableSet.has(uniqueKey.tableFqn),
    );
    const checkConstraints = allowedGraph.checkConstraints.filter(
      (checkConstraint) => selectedTableSet.has(checkConstraint.tableFqn),
    );
    const exclusionConstraints = allowedGraph.exclusionConstraints.filter(
      (exclusionConstraint) => selectedTableSet.has(exclusionConstraint.tableFqn),
    );
    const columnRules = allowedGraph.columnRules.filter((columnRule) =>
      selectedTableSet.has(columnRule.tableFqn),
    );
    const schemaSummaries = allowedGraph.schemaSummaries.filter((schemaSummary) =>
      selectedSchemaSet.has(schemaSummary.schemaName),
    );

    this.logger.debug(
      `Schema scope resolved. durationMs=${Date.now() - startMs} selectedSchemas=${Array.from(
        selectedSchemaSet,
      )
        .sort((left, right) => left.localeCompare(right))
        .join(',') || 'none'} selectedSchemaCount=${selectedSchemaSet.size} tableCount=${tables.length} joinOptionCount=${joinOptions.length} primaryKeyCount=${primaryKeys.length} foreignKeyCount=${foreignKeys.length} uniqueKeyCount=${uniqueKeys.length} checkConstraintCount=${checkConstraints.length} exclusionConstraintCount=${exclusionConstraints.length} columnRuleCount=${columnRules.length} schemaSummaryCount=${schemaSummaries.length} queryComplexity=${complexityProfile.level}`,
    );

    return {
      tables,
      primaryKeys,
      foreignKeys,
      joinOptions,
      uniqueKeys,
      checkConstraints,
      exclusionConstraints,
      columnRules,
      schemaSummaries,
    };
  }

  async getTablesForPrompt(
    prompt: string,
    queryComplexityProfile?: QueryComplexityProfile,
  ): Promise<SchemaContextTable[]> {
    const context = await this.getContextForPrompt(prompt, queryComplexityProfile);
    return context.tables;
  }

  async refreshSchemaEmbeddings(): Promise<void> {
    this.logger.log('Manual context embedding refresh requested.');

    if (this.bootstrapPromise) {
      this.logger.log(
        'Context embedding refresh is already in progress. Waiting for ongoing run.',
      );
      await this.bootstrapPromise;
      return;
    }

    this.bootstrapPromise = this.bootstrapSchemaEmbeddings().finally(() => {
      this.bootstrapPromise = null;
    });

    try {
      await this.bootstrapPromise;
      this.logger.log('Manual context embedding refresh completed.');
    } catch (error) {
      this.logger.error(
        `Manual context embedding refresh failed: ${(error as Error).message}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  private startStartupEmbeddingBootstrap(): void {
    if (this.bootstrapPromise) {
      return;
    }

    this.bootstrapPromise = this.bootstrapSchemaEmbeddings()
      .catch((error) => {
        this.logger.error(
          `Context embedding bootstrap failed: ${(error as Error).message}`,
          error instanceof Error ? error.stack : undefined,
        );
      })
      .finally(() => {
        this.bootstrapPromise = null;
      });
  }

  private async bootstrapSchemaEmbeddings(): Promise<void> {
    const bootstrapStartMs = Date.now();
    this.logger.log('Context embedding bootstrap started.');

    const rawTables = await this.tableCatalogService.getAllowedTables({
      forceRefresh: true,
    });
    if (!rawTables.length) {
      this.logger.warn(
        'Skipping context embedding bootstrap because no allowed tables were found.',
      );
      this.contextEmbeddingAvailabilityCache = {
        value: false,
        expiresAtMs: Date.now() + CONTEXT_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };
      return;
    }

    const catalog = this.summaryCatalogService.getValidatedCatalog(rawTables, {
      forceRefresh: true,
    });
    const tables = applyTableDescriptionsFromCatalog(rawTables, catalog);
    const contextItems = buildEmbeddedContextItems(tables, catalog);
    if (!contextItems.length) {
      this.logger.warn(
        'Skipping context embedding bootstrap because no embedding items were discovered.',
      );
      this.contextEmbeddingAvailabilityCache = {
        value: false,
        expiresAtMs: Date.now() + CONTEXT_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };
      return;
    }

    await this.ensureEmbeddingTable();

    const existingRows = await this.postgresService.query<ExistingEmbeddingMetadataRow>(
      `
        SELECT item_type, item_key, metadata_hash
        FROM ${CONTEXT_EMBEDDINGS_TABLE_FQN}
      `,
    );

    const existingByKey = new Map(
      existingRows.rows.map((row) => [
        this.buildContextItemMapKey(row.item_type, row.item_key),
        row.metadata_hash,
      ]),
    );

    const pendingItems = contextItems.filter((item) => {
      return (
        existingByKey.get(this.buildContextItemMapKey(item.itemType, item.itemKey)) !==
        item.metadataHash
      );
    });

    for (
      let index = 0;
      index < pendingItems.length;
      index += CONTEXT_EMBEDDING_BATCH_SIZE
    ) {
      const batch = pendingItems.slice(index, index + CONTEXT_EMBEDDING_BATCH_SIZE);
      const embeddingResults = await this.embedContextItemsBatch(batch);

      for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
        const item = batch[batchIndex];
        const embeddingResult = embeddingResults[batchIndex];
        const vector = embeddingResult?.vector;

        if (!item || !vector?.length || !embeddingResult) {
          throw new Error('No embedding generated for a curated context item.');
        }

        await this.upsertContextEmbedding(item, embeddingResult.description, vector);
      }
    }

    await this.deleteStaleContextEmbeddings(contextItems);

    this.logger.log(
      `Context embedding bootstrap completed. updatedItems=${pendingItems.length} durationMs=${Date.now() - bootstrapStartMs}`,
    );
    this.contextEmbeddingAvailabilityCache = {
      value: true,
      expiresAtMs: Date.now() + CONTEXT_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
    };
  }

  private async embedContextItemsBatch(
    items: EmbeddedContextItem[],
  ): Promise<ContextEmbeddingResult[]> {
    if (!items.length) {
      return [];
    }

    try {
      const embeddingResponse = await this.openai.embeddings.create({
        model: this.envService.config.OPENAI_EMBEDDING_MODEL,
        input: items.map((item) => item.description),
      });

      return items.map((item, index) => {
        const vector = embeddingResponse.data[index]?.embedding;
        if (!vector?.length) {
          throw new Error(
            `No embedding generated for ${item.itemType} item ${item.itemKey}.`,
          );
        }

        return {
          vector,
          description: item.description,
        };
      });
    } catch (error) {
      if (!this.isEmbeddingContextLengthError(error)) {
        throw error;
      }

      if (items.length === 1) {
        return [await this.embedSingleContextItemWithTruncation(items[0])];
      }

      const midpoint = Math.ceil(items.length / 2);
      const leftEmbeddings = await this.embedContextItemsBatch(items.slice(0, midpoint));
      const rightEmbeddings = await this.embedContextItemsBatch(items.slice(midpoint));
      return [...leftEmbeddings, ...rightEmbeddings];
    }
  }

  private async embedSingleContextItemWithTruncation(
    item: EmbeddedContextItem,
  ): Promise<ContextEmbeddingResult> {
    const sourceDescription = item.description;
    let candidateLength = sourceDescription.length;

    while (candidateLength >= MIN_CONTEXT_EMBEDDING_DESCRIPTION_LENGTH) {
      const candidateDescription = sourceDescription.slice(0, candidateLength);

      try {
        const embeddingResponse = await this.openai.embeddings.create({
          model: this.envService.config.OPENAI_EMBEDDING_MODEL,
          input: candidateDescription,
        });

        const vector = embeddingResponse.data[0]?.embedding;
        if (!vector?.length) {
          throw new Error(
            `No embedding generated for ${item.itemType} item ${item.itemKey}.`,
          );
        }

        if (candidateLength !== sourceDescription.length) {
          this.logger.warn(
            `Truncated context descriptor for embedding. itemType=${item.itemType} itemKey=${item.itemKey} originalLength=${sourceDescription.length} embeddedLength=${candidateLength}`,
          );
        }

        return {
          vector,
          description: candidateDescription,
        };
      } catch (error) {
        if (!this.isEmbeddingContextLengthError(error)) {
          throw error;
        }

        const nextLength = Math.max(
          MIN_CONTEXT_EMBEDDING_DESCRIPTION_LENGTH,
          Math.floor(candidateLength * CONTEXT_EMBEDDING_TRUNCATION_FACTOR),
        );

        if (nextLength >= candidateLength) {
          break;
        }

        this.logger.warn(
          `Context descriptor exceeded embedding context length. itemType=${item.itemType} itemKey=${item.itemKey} attemptedLength=${candidateLength} nextLength=${nextLength}`,
        );
        candidateLength = nextLength;
      }
    }

    throw new Error(
      `Context descriptor too large for embedding after truncation: ${item.itemType} ${item.itemKey}`,
    );
  }

  private async ensureEmbeddingTable(): Promise<void> {
    await this.postgresService.query('CREATE EXTENSION IF NOT EXISTS vector');

    await this.postgresService.query(`
      CREATE TABLE IF NOT EXISTS ${CONTEXT_EMBEDDINGS_TABLE_FQN} (
        item_type text NOT NULL CHECK (item_type IN ('schema', 'table')),
        item_key text NOT NULL,
        schema_name text NOT NULL,
        description text NOT NULL,
        metadata_hash text NOT NULL,
        embedding vector(1536) NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT NOW(),
        PRIMARY KEY (item_type, item_key)
      )
    `);

    await this.postgresService.query(`
      CREATE INDEX IF NOT EXISTS idx_report_context_embeddings_embedding
      ON ${CONTEXT_EMBEDDINGS_TABLE_FQN}
      USING ivfflat (embedding vector_cosine_ops)
      WITH (lists = 100)
    `);

    await this.postgresService.query(`
      CREATE INDEX IF NOT EXISTS idx_report_context_embeddings_item_type_schema_name
      ON ${CONTEXT_EMBEDDINGS_TABLE_FQN} (item_type, schema_name)
    `);
  }

  private async upsertContextEmbedding(
    item: EmbeddedContextItem,
    description: string,
    vector: number[],
  ): Promise<void> {
    const vectorLiteral = toPgVectorLiteral(vector);

    await this.postgresService.query(
      `
        INSERT INTO ${CONTEXT_EMBEDDINGS_TABLE_FQN} (
          item_type,
          item_key,
          schema_name,
          description,
          metadata_hash,
          embedding,
          updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6::vector, NOW())
        ON CONFLICT (item_type, item_key)
        DO UPDATE SET
          schema_name = EXCLUDED.schema_name,
          description = EXCLUDED.description,
          metadata_hash = EXCLUDED.metadata_hash,
          embedding = EXCLUDED.embedding,
          updated_at = NOW()
      `,
      [
        item.itemType,
        item.itemKey,
        item.schemaName,
        description,
        item.metadataHash,
        vectorLiteral,
      ],
    );
  }

  private async deleteStaleContextEmbeddings(
    items: EmbeddedContextItem[],
  ): Promise<void> {
    const schemaKeys = items
      .filter((item) => item.itemType === 'schema')
      .map((item) => item.itemKey);
    const tableKeys = items
      .filter((item) => item.itemType === 'table')
      .map((item) => item.itemKey);

    await this.postgresService.query(
      `
        DELETE FROM ${CONTEXT_EMBEDDINGS_TABLE_FQN}
        WHERE (item_type = 'schema' AND NOT (item_key = ANY($1::text[])))
           OR (item_type = 'table' AND NOT (item_key = ANY($2::text[])))
      `,
      [schemaKeys, tableKeys],
    );
  }

  private async getRetrievedTablesForPrompt(
    prompt: string,
    allTables: SchemaContextTable[],
    queryComplexityProfile: QueryComplexityProfile,
  ): Promise<SchemaContextTable[]> {
    const allSchemas = getSchemaNamesFromTables(allTables);
    const allSchemaSet = new Set(allSchemas);
    const retrievalProfile =
      QUERY_COMPLEXITY_RETRIEVAL_PROFILES[queryComplexityProfile.level];
    const tableRetrievalLimit =
      queryComplexityProfile.level === QUERY_COMPLEXITY_LEVELS.SIMPLE
        ? Math.min(
            QUERY_COMPLEXITY_RETRIEVAL_PROFILES[QUERY_COMPLEXITY_LEVELS.SIMPLE]
              .tableSelectionTopK,
            this.envService.config.PGVECTOR_TOP_K,
          )
        : this.envService.config.PGVECTOR_TOP_K;
    const schemaRetrievalLimit = Math.max(
      retrievalProfile.schemaSelectionTopK,
      tableRetrievalLimit,
    );

    try {
      this.logger.debug(
        `Hybrid context retrieval started. promptLength=${prompt.length} schemaCount=${allSchemas.length} tableCount=${allTables.length} schemaRetrievalLimit=${schemaRetrievalLimit} tableRetrievalLimit=${tableRetrievalLimit} queryComplexity=${queryComplexityProfile.level}`,
      );

      const contextEmbeddingsAvailable = await this.hasContextEmbeddingsAvailable();
      if (!contextEmbeddingsAvailable) {
        this.logger.debug(
          'Context retrieval fallback [embeddings_unavailable]: using full allowed graph without prompt embedding.',
        );
        return [];
      }

      const embeddingResponse = await this.openai.embeddings.create({
        model: this.envService.config.OPENAI_EMBEDDING_MODEL,
        input: prompt,
      });

      const embedding = embeddingResponse.data[0]?.embedding;
      if (!embedding?.length) {
        this.logger.warn(
          'Context retrieval fallback [prompt_embedding_empty]: using full allowed graph.',
        );
        return [];
      }

      const vectorLiteral = toPgVectorLiteral(embedding);
      const schemaRows = await this.postgresService.query<ContextEmbeddingRow>(
        `
          SELECT item_key, schema_name
          FROM ${CONTEXT_EMBEDDINGS_TABLE_FQN}
          WHERE item_type = 'schema'
            AND item_key = ANY($1::text[])
          ORDER BY embedding <=> $2::vector
          LIMIT $3
        `,
        [allSchemas, vectorLiteral, schemaRetrievalLimit],
      );

      if (!schemaRows.rows.length) {
        this.logger.warn(
          'Context retrieval fallback [no_schema_embedding_rows]: using full allowed graph.',
        );
        return [];
      }

      const selectedSchemas: string[] = [];
      for (const row of schemaRows.rows) {
        const schemaName = row.schema_name.toLowerCase();
        if (!allSchemaSet.has(schemaName) || selectedSchemas.includes(schemaName)) {
          continue;
        }

        selectedSchemas.push(schemaName);
        if (selectedSchemas.length >= retrievalProfile.schemaSelectionTopK) {
          break;
        }
      }

      if (!selectedSchemas.length) {
        this.logger.warn(
          'Context retrieval fallback [no_matching_schemas]: using full allowed graph.',
        );
        return [];
      }

      const selectedSchemaSet = new Set(selectedSchemas);
      const schemaScopedTables = allTables.filter((table) =>
        selectedSchemaSet.has(table.schemaName),
      );
      const tableFqns = schemaScopedTables.map((table) => table.tableFqn);
      const tableByFqn = new Map(
        schemaScopedTables.map((table) => [table.tableFqn, table]),
      );

      const tableRows = await this.postgresService.query<ContextEmbeddingRow>(
        `
          SELECT item_key, schema_name
          FROM ${CONTEXT_EMBEDDINGS_TABLE_FQN}
          WHERE item_type = 'table'
            AND schema_name = ANY($1::text[])
            AND item_key = ANY($2::text[])
          ORDER BY embedding <=> $3::vector
          LIMIT $4
        `,
        [selectedSchemas, tableFqns, vectorLiteral, tableRetrievalLimit],
      );

      if (!tableRows.rows.length) {
        this.logger.warn(
          'Context retrieval fallback [no_table_embedding_rows]: using full allowed graph.',
        );
        return [];
      }

      const selectedTables: SchemaContextTable[] = [];
      for (const row of tableRows.rows) {
        const table = tableByFqn.get(row.item_key.toLowerCase());
        if (!table || selectedTables.some((entry) => entry.tableFqn === table.tableFqn)) {
          continue;
        }

        selectedTables.push(table);
      }

      if (!selectedTables.length) {
        this.logger.warn(
          'Context retrieval fallback [no_matching_tables]: using full allowed graph.',
        );
      }

      return selectedTables;
    } catch (error) {
      if (this.isUndefinedTableError(error)) {
        this.contextEmbeddingAvailabilityCache = {
          value: false,
          expiresAtMs: Date.now() + CONTEXT_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
        };
        this.logger.warn(
          'Context retrieval fallback [embedding_table_missing]: using full allowed graph.',
        );
        return [];
      }

      this.logger.error(
        `Context retrieval fallback [unexpected_error]: ${(error as Error).message}`,
        error instanceof Error ? error.stack : undefined,
      );
      return [];
    }
  }

  private async hasContextEmbeddingsAvailable(): Promise<boolean> {
    const now = Date.now();
    if (
      this.contextEmbeddingAvailabilityCache &&
      now < this.contextEmbeddingAvailabilityCache.expiresAtMs
    ) {
      return this.contextEmbeddingAvailabilityCache.value;
    }

    try {
      const result = await this.postgresService.query<ContextEmbeddingAvailabilityRow>(
        `
          SELECT item_type, COUNT(*)::text AS item_count
          FROM ${CONTEXT_EMBEDDINGS_TABLE_FQN}
          GROUP BY item_type
        `,
      );
      const counts = new Map(
        result.rows.map((row) => [row.item_type, Number(row.item_count)]),
      );
      const available = (counts.get('schema') ?? 0) > 0 && (counts.get('table') ?? 0) > 0;
      this.contextEmbeddingAvailabilityCache = {
        value: available,
        expiresAtMs: now + CONTEXT_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };

      if (!available) {
        this.logger.warn(
          `Context retrieval fallback [no_embeddings_seeded]: ${CONTEXT_EMBEDDINGS_TABLE_FQN} is empty or incomplete.`,
        );
      }

      return available;
    } catch (error) {
      if (this.isUndefinedTableError(error)) {
        this.contextEmbeddingAvailabilityCache = {
          value: false,
          expiresAtMs: now + CONTEXT_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
        };
        this.logger.warn(
          `Context retrieval fallback [embedding_table_missing]: ${CONTEXT_EMBEDDINGS_TABLE_FQN} not found.`,
        );
        return false;
      }

      this.logger.error(
        `Context embedding availability check failed: ${(error as Error).message}`,
        error instanceof Error ? error.stack : undefined,
      );
      this.contextEmbeddingAvailabilityCache = {
        value: false,
        expiresAtMs: now + CONTEXT_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };
      return false;
    }
  }

  private buildContextItemMapKey(
    itemType: EmbeddedContextItemType,
    itemKey: string,
  ): string {
    return `${itemType}|${itemKey.toLowerCase()}`;
  }

  private isUndefinedTableError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }

    const maybePgError = error as { code?: string };
    return maybePgError.code === '42P01';
  }

  private isEmbeddingContextLengthError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }

    const maybeApiError = error as { status?: number; message?: string };
    if (maybeApiError.status !== 400) {
      return false;
    }

    const message = maybeApiError.message?.toLowerCase() ?? '';
    return (
      message.includes('maximum context length') ||
      (message.includes('requested') && message.includes('tokens'))
    );
  }

  getSchemaNamesFromTables(tables: SchemaContextTable[]): string[] {
    return getSchemaNamesFromTables(tables);
  }

  private buildEmptyGraph(): SchemaContextGraph {
    return {
      tables: [],
      primaryKeys: [],
      foreignKeys: [],
      joinOptions: [],
      uniqueKeys: [],
      checkConstraints: [],
      exclusionConstraints: [],
      columnRules: [],
      schemaSummaries: [],
    };
  }
}
