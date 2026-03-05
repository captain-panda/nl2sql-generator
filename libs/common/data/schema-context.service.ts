import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import OpenAI from 'openai';

import { EnvService } from '@common/config/env';
import { FALLBACK_SCHEMA_DESCRIPTION } from '@common/constants';
import { SchemaContextGraph, SchemaContextTable } from '@common/types';
import { toPgVectorLiteral } from '@common/utils';

import { PostgresService } from './postgres.service';
import {
  buildSchemaDescriptors,
  buildSchemaSummaries,
  getSchemaNamesFromTables,
  SchemaDescriptor,
} from './schema-descriptor.util';
import { TableCatalogService } from './table-catalog.service';

interface SchemaEmbeddingRow {
  schema_name: string;
  description: string | null;
}

interface ExistingEmbeddingMetadataRow {
  schema_name: string;
  metadata_hash: string;
}

interface SchemaEmbeddingResult {
  vector: number[];
  description: string;
}

const SCHEMA_SELECTION_TOP_K = 2;
const SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS = 60_000;
const SCHEMA_EMBEDDINGS_TABLE_FQN = 'public.report_schema_embeddings';
const SCHEMA_EMBEDDING_BATCH_SIZE = 32;
const MIN_SCHEMA_EMBEDDING_DESCRIPTION_LENGTH = 512;
const SCHEMA_EMBEDDING_TRUNCATION_FACTOR = 0.75;

@Injectable()
export class SchemaContextService implements OnModuleInit {
  private readonly logger = new Logger(SchemaContextService.name);
  private readonly openai: OpenAI;
  private bootstrapPromise: Promise<void> | null = null;
  private schemaEmbeddingAvailabilityCache:
    | { value: boolean; expiresAtMs: number }
    | null = null;

  constructor(
    private readonly envService: EnvService,
    private readonly postgresService: PostgresService,
    private readonly tableCatalogService: TableCatalogService,
  ) {
    this.openai = new OpenAI({ apiKey: this.envService.config.OPENAI_API_KEY });
  }

  onModuleInit(): void {
    if (this.envService.schemaEmbeddingBootstrapMode === 'startup') {
      this.startStartupEmbeddingBootstrap();
      return;
    }

    this.logger.log(
      'Schema embedding bootstrap mode is manual. Skipping startup embedding refresh.',
    );
  }

  async getAllowedTables(): Promise<SchemaContextTable[]> {
    const graph = await this.getAllowedSchemaGraph();
    return graph.tables;
  }

  async getAllowedSchemaGraph(): Promise<SchemaContextGraph> {
    return this.tableCatalogService.getAllowedSchemaGraph();
  }

  async getContextForPrompt(prompt: string): Promise<SchemaContextGraph> {
    const startMs = Date.now();
    const allowedGraph = await this.getAllowedSchemaGraph();
    if (!allowedGraph.tables.length) {
      this.logger.warn('No allowed report tables discovered from metadata.');
      return this.buildEmptyGraph();
    }

    const schemasByTable = this.groupTablesBySchema(allowedGraph.tables);
    const allSchemas = Array.from(schemasByTable.keys()).sort();

    let selectedSchemas: string[] = allSchemas;
    if (prompt.trim()) {
      selectedSchemas = await this.getSchemasForPrompt(prompt, allSchemas);
      if (!selectedSchemas.length) {
        selectedSchemas = allSchemas;
      }
    } else {
      this.logger.debug('Prompt is empty. Falling back to all discovered schemas.');
    }

    const selectedSchemaSet = new Set(selectedSchemas);
    const tables = allowedGraph.tables.filter((table) =>
      selectedSchemaSet.has(table.schemaName),
    );
    const selectedTableSet = new Set(tables.map((table) => table.tableFqn));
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
    const schemaSummaries = buildSchemaSummaries(tables, this.envService.schemaSummaryMap);

    this.logger.debug(
      `Schema scope resolved. durationMs=${Date.now() - startMs} selectedSchemas=${selectedSchemas.join(',') || 'none'} selectedSchemaCount=${selectedSchemas.length} tableCount=${tables.length} primaryKeyCount=${primaryKeys.length} foreignKeyCount=${foreignKeys.length} uniqueKeyCount=${uniqueKeys.length} checkConstraintCount=${checkConstraints.length} exclusionConstraintCount=${exclusionConstraints.length} columnRuleCount=${columnRules.length} schemaSummaryCount=${schemaSummaries.length}`,
    );

    return {
      tables,
      primaryKeys,
      foreignKeys,
      uniqueKeys,
      checkConstraints,
      exclusionConstraints,
      columnRules,
      schemaSummaries,
    };
  }

  async getTablesForPrompt(prompt: string): Promise<SchemaContextTable[]> {
    const context = await this.getContextForPrompt(prompt);
    return context.tables;
  }

  async refreshSchemaEmbeddings(): Promise<void> {
    this.logger.log('Manual schema embedding refresh requested.');

    if (this.bootstrapPromise) {
      this.logger.log(
        'Schema embedding refresh is already in progress. Waiting for ongoing run.',
      );
      await this.bootstrapPromise;
      return;
    }

    this.bootstrapPromise = this.bootstrapSchemaEmbeddings().finally(() => {
      this.bootstrapPromise = null;
    });

    try {
      await this.bootstrapPromise;
      this.logger.log('Manual schema embedding refresh completed.');
    } catch (error) {
      this.logger.error(
        `Manual schema embedding refresh failed: ${(error as Error).message}`,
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
          `Schema embedding bootstrap failed: ${(error as Error).message}`,
          error instanceof Error ? error.stack : undefined,
        );
      })
      .finally(() => {
        this.bootstrapPromise = null;
      });
  }

  private async bootstrapSchemaEmbeddings(): Promise<void> {
    const bootstrapStartMs = Date.now();
    this.logger.log('Schema embedding bootstrap started.');

    const tables = await this.tableCatalogService.getAllowedTables({ forceRefresh: true });
    if (!tables.length) {
      this.logger.warn(
        'Skipping schema embedding bootstrap because no allowed tables were found.',
      );
      this.schemaEmbeddingAvailabilityCache = {
        value: false,
        expiresAtMs: Date.now() + SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };
      return;
    }

    const schemaDescriptors = this.buildSchemaDescriptors(tables);
    if (!schemaDescriptors.length) {
      this.logger.warn('Skipping schema embedding bootstrap because no schemas were discovered.');
      this.schemaEmbeddingAvailabilityCache = {
        value: false,
        expiresAtMs: Date.now() + SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };
      return;
    }

    await this.ensureEmbeddingTable();

    const schemaNames = schemaDescriptors.map((descriptor) => descriptor.schemaName);
    const existingRows = await this.postgresService.query<ExistingEmbeddingMetadataRow>(
      `
        SELECT schema_name, metadata_hash
        FROM ${SCHEMA_EMBEDDINGS_TABLE_FQN}
        WHERE schema_name = ANY($1::text[])
      `,
      [schemaNames],
    );

    const existingBySchemaName = new Map(
      existingRows.rows.map((row) => [row.schema_name.toLowerCase(), row.metadata_hash]),
    );

    const pendingSchemas = schemaDescriptors.filter((descriptor) => {
      return existingBySchemaName.get(descriptor.schemaName) !== descriptor.metadataHash;
    });

    if (!pendingSchemas.length) {
      this.logger.log(
        `Schema embedding bootstrap completed. No updates required. durationMs=${Date.now() - bootstrapStartMs}`,
      );
      this.schemaEmbeddingAvailabilityCache = {
        value: true,
        expiresAtMs: Date.now() + SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };
      return;
    }

    for (
      let index = 0;
      index < pendingSchemas.length;
      index += SCHEMA_EMBEDDING_BATCH_SIZE
    ) {
      const batch = pendingSchemas.slice(index, index + SCHEMA_EMBEDDING_BATCH_SIZE);
      const embeddingResults = await this.embedSchemaDescriptorBatch(batch);

      for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
        const schema = batch[batchIndex];
        const embeddingResult = embeddingResults[batchIndex];
        const vector = embeddingResult?.vector;

        if (!vector?.length || !embeddingResult) {
          throw new Error(`No embedding generated for schema: ${schema.schemaName}`);
        }

        const vectorLiteral = toPgVectorLiteral(vector);

        await this.postgresService.query(
          `
            INSERT INTO ${SCHEMA_EMBEDDINGS_TABLE_FQN} (
              schema_name,
              description,
              metadata_hash,
              embedding,
              updated_at
            )
            VALUES ($1, $2, $3, $4::vector, NOW())
            ON CONFLICT (schema_name)
            DO UPDATE SET
              description = EXCLUDED.description,
              metadata_hash = EXCLUDED.metadata_hash,
              embedding = EXCLUDED.embedding,
              updated_at = NOW()
          `,
          [
            schema.schemaName,
            embeddingResult.description,
            schema.metadataHash,
            vectorLiteral,
          ],
        );
      }
    }

    await this.postgresService.query(
      `
        DELETE FROM ${SCHEMA_EMBEDDINGS_TABLE_FQN}
        WHERE NOT (schema_name = ANY($1::text[]))
      `,
      [schemaNames],
    );

    this.logger.log(
      `Schema embedding bootstrap completed. updatedSchemas=${pendingSchemas.length} durationMs=${Date.now() - bootstrapStartMs}`,
    );
    this.schemaEmbeddingAvailabilityCache = {
      value: true,
      expiresAtMs: Date.now() + SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
    };
  }

  private async embedSchemaDescriptorBatch(
    schemas: SchemaDescriptor[],
  ): Promise<SchemaEmbeddingResult[]> {
    if (!schemas.length) {
      return [];
    }

    try {
      const embeddingResponse = await this.openai.embeddings.create({
        model: this.envService.config.OPENAI_EMBEDDING_MODEL,
        input: schemas.map((schema) => schema.description),
      });

      return schemas.map((schema, index) => {
        const vector = embeddingResponse.data[index]?.embedding;
        if (!vector?.length) {
          throw new Error(`No embedding generated for schema: ${schema.schemaName}`);
        }

        return {
          vector,
          description: schema.description,
        };
      });
    } catch (error) {
      if (!this.isEmbeddingContextLengthError(error)) {
        throw error;
      }

      if (schemas.length === 1) {
        return [await this.embedSingleSchemaDescriptorWithTruncation(schemas[0])];
      }

      const midpoint = Math.ceil(schemas.length / 2);
      const leftEmbeddings = await this.embedSchemaDescriptorBatch(
        schemas.slice(0, midpoint),
      );
      const rightEmbeddings = await this.embedSchemaDescriptorBatch(
        schemas.slice(midpoint),
      );
      return [...leftEmbeddings, ...rightEmbeddings];
    }
  }

  private async embedSingleSchemaDescriptorWithTruncation(
    schema: SchemaDescriptor,
  ): Promise<SchemaEmbeddingResult> {
    const sourceDescription = schema.description;
    let candidateLength = sourceDescription.length;

    while (candidateLength >= MIN_SCHEMA_EMBEDDING_DESCRIPTION_LENGTH) {
      const candidateDescription = sourceDescription.slice(0, candidateLength);

      try {
        const embeddingResponse = await this.openai.embeddings.create({
          model: this.envService.config.OPENAI_EMBEDDING_MODEL,
          input: candidateDescription,
        });

        const vector = embeddingResponse.data[0]?.embedding;
        if (!vector?.length) {
          throw new Error(`No embedding generated for schema: ${schema.schemaName}`);
        }

        if (candidateLength !== sourceDescription.length) {
          this.logger.warn(
            `Truncated schema descriptor for embedding. schema=${schema.schemaName} originalLength=${sourceDescription.length} embeddedLength=${candidateLength}`,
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
          MIN_SCHEMA_EMBEDDING_DESCRIPTION_LENGTH,
          Math.floor(candidateLength * SCHEMA_EMBEDDING_TRUNCATION_FACTOR),
        );

        if (nextLength >= candidateLength) {
          break;
        }

        this.logger.warn(
          `Schema descriptor exceeded embedding context length. schema=${schema.schemaName} attemptedLength=${candidateLength} nextLength=${nextLength}`,
        );
        candidateLength = nextLength;
      }
    }

    throw new Error(
      `Schema descriptor too large for embedding after truncation: ${schema.schemaName}`,
    );
  }

  private async ensureEmbeddingTable(): Promise<void> {
    await this.postgresService.query('CREATE EXTENSION IF NOT EXISTS vector');

    await this.postgresService.query(`
      CREATE TABLE IF NOT EXISTS ${SCHEMA_EMBEDDINGS_TABLE_FQN} (
        schema_name text PRIMARY KEY,
        description text NOT NULL,
        metadata_hash text NOT NULL,
        embedding vector(1536) NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT NOW()
      )
    `);

    await this.postgresService.query(`
      CREATE INDEX IF NOT EXISTS idx_report_schema_embeddings_embedding
      ON ${SCHEMA_EMBEDDINGS_TABLE_FQN}
      USING ivfflat (embedding vector_cosine_ops)
      WITH (lists = 100)
    `);
  }

  private async getSchemasForPrompt(
    prompt: string,
    allSchemas: string[],
  ): Promise<string[]> {
    const allSchemaSet = new Set(allSchemas);
    const retrievalLimit = Math.max(
      SCHEMA_SELECTION_TOP_K,
      this.envService.config.PGVECTOR_TOP_K,
    );

    try {
      this.logger.debug(
        `Schema selection started. promptLength=${prompt.length} schemaCount=${allSchemas.length} retrievalLimit=${retrievalLimit}`,
      );

      const schemaEmbeddingsAvailable = await this.hasSchemaEmbeddingsAvailable();
      if (!schemaEmbeddingsAvailable) {
        this.logger.debug(
          'Schema selection fallback [embeddings_unavailable]: using all schemas without prompt embedding.',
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
          'Schema selection fallback [prompt_embedding_empty]: using all schemas.',
        );
        return [];
      }

      const vectorLiteral = toPgVectorLiteral(embedding);
      const rows = await this.postgresService.query<SchemaEmbeddingRow>(
        `
          SELECT schema_name, COALESCE(description, $4) AS description
          FROM ${SCHEMA_EMBEDDINGS_TABLE_FQN}
          WHERE schema_name = ANY($1::text[])
          ORDER BY embedding <=> $2::vector
          LIMIT $3
        `,
        [allSchemas, vectorLiteral, retrievalLimit, FALLBACK_SCHEMA_DESCRIPTION],
      );

      if (!rows.rows.length) {
        this.logger.warn(
          'Schema selection fallback [no_embedding_rows]: using all schemas.',
        );
        return [];
      }

      const selectedSchemas: string[] = [];
      for (const row of rows.rows) {
        const schemaName = row.schema_name.toLowerCase();
        if (!allSchemaSet.has(schemaName)) {
          continue;
        }

        if (!selectedSchemas.includes(schemaName)) {
          selectedSchemas.push(schemaName);
        }

        if (selectedSchemas.length >= SCHEMA_SELECTION_TOP_K) {
          break;
        }
      }

      if (!selectedSchemas.length) {
        this.logger.warn(
          'Schema selection fallback [no_matching_schemas]: using all schemas.',
        );
      }
      return selectedSchemas;
    } catch (error) {
      if (this.isUndefinedTableError(error)) {
        this.schemaEmbeddingAvailabilityCache = {
          value: false,
          expiresAtMs: Date.now() + SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
        };
        this.logger.warn(
          'Schema selection fallback [embedding_table_missing]: using all schemas.',
        );
        return [];
      }

      this.logger.error(
        `Schema selection fallback [unexpected_error]: ${(error as Error).message}`,
        error instanceof Error ? error.stack : undefined,
      );
      return [];
    }
  }

  private async hasSchemaEmbeddingsAvailable(): Promise<boolean> {
    const now = Date.now();
    if (
      this.schemaEmbeddingAvailabilityCache &&
      now < this.schemaEmbeddingAvailabilityCache.expiresAtMs
    ) {
      return this.schemaEmbeddingAvailabilityCache.value;
    }

    try {
      const result = await this.postgresService.query<{ available: number }>(
        `SELECT 1 AS available FROM ${SCHEMA_EMBEDDINGS_TABLE_FQN} LIMIT 1`,
      );
      const available = result.rows.length > 0;
      this.schemaEmbeddingAvailabilityCache = {
        value: available,
        expiresAtMs: now + SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };

      if (!available) {
        this.logger.warn(
          `Schema selection fallback [no_embeddings_seeded]: ${SCHEMA_EMBEDDINGS_TABLE_FQN} is empty.`,
        );
      }

      return available;
    } catch (error) {
      if (this.isUndefinedTableError(error)) {
        this.schemaEmbeddingAvailabilityCache = {
          value: false,
          expiresAtMs: now + SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
        };
        this.logger.warn(
          `Schema selection fallback [embedding_table_missing]: ${SCHEMA_EMBEDDINGS_TABLE_FQN} not found.`,
        );
        return false;
      }

      this.logger.error(
        `Schema embedding availability check failed: ${(error as Error).message}`,
        error instanceof Error ? error.stack : undefined,
      );
      this.schemaEmbeddingAvailabilityCache = {
        value: false,
        expiresAtMs: now + SCHEMA_EMBEDDING_AVAILABILITY_CACHE_TTL_MS,
      };
      return false;
    }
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

  private buildSchemaDescriptors(tables: SchemaContextTable[]): SchemaDescriptor[] {
    return buildSchemaDescriptors(tables, this.envService.schemaSummaryMap);
  }

  private groupTablesBySchema(
    tables: SchemaContextTable[],
  ): Map<string, SchemaContextTable[]> {
    const grouped = new Map<string, SchemaContextTable[]>();
    for (const table of tables) {
      const schemaTables = grouped.get(table.schemaName);
      if (schemaTables) {
        schemaTables.push(table);
      } else {
        grouped.set(table.schemaName, [table]);
      }
    }
    return grouped;
  }

  getSchemaNamesFromTables(tables: SchemaContextTable[]): string[] {
    return getSchemaNamesFromTables(tables);
  }

  private buildEmptyGraph(): SchemaContextGraph {
    return {
      tables: [],
      primaryKeys: [],
      foreignKeys: [],
      uniqueKeys: [],
      checkConstraints: [],
      exclusionConstraints: [],
      columnRules: [],
      schemaSummaries: [],
    };
  }
}
