import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';

import { EnvService } from '@common/config/env';
import { FALLBACK_VIEW_DESCRIPTION } from '@common/constants';
import { PostgresService } from '@common/data/postgres.service';
import { SchemaContextView } from '@common/types';
import { toPgVectorLiteral } from '@common/utils';

@Injectable()
export class SchemaContextService {
  private readonly logger = new Logger(SchemaContextService.name);
  private readonly openai: OpenAI;

  constructor(
    private readonly envService: EnvService,
    private readonly postgresService: PostgresService,
  ) {
    this.openai = new OpenAI({ apiKey: this.envService.config.OPENAI_API_KEY });
  }

  getAllowlistedViews(): string[] {
    return this.envService.allowedReportViews;
  }

  async getRelevantViews(prompt: string): Promise<SchemaContextView[]> {
    const allowlistedViews = this.getAllowlistedViews();
    const topK = Math.min(this.envService.config.PGVECTOR_TOP_K, allowlistedViews.length);

    if (!allowlistedViews.length) {
      return [];
    }

    if (!prompt.trim()) {
      return this.fallbackViews(allowlistedViews, topK);
    }

    try {
      const embeddingResponse = await this.openai.embeddings.create({
        model: this.envService.config.OPENAI_EMBEDDING_MODEL,
        input: prompt,
      });

      const embedding = embeddingResponse.data[0]?.embedding;
      if (!embedding?.length) {
        return this.fallbackViews(allowlistedViews, topK);
      }

      const vectorLiteral = toPgVectorLiteral(embedding);

      const result = await this.postgresService.query<{
        view_name: string;
        description: string | null;
      }>(
        `
          SELECT view_name, COALESCE(description, $4) AS description
          FROM report_view_embeddings
          WHERE view_name = ANY($1::text[])
          ORDER BY embedding <=> $2::vector
          LIMIT $3
        `,
        [allowlistedViews, vectorLiteral, topK, FALLBACK_VIEW_DESCRIPTION],
      );

      if (!result.rows.length) {
        return this.fallbackViews(allowlistedViews, topK);
      }

      return result.rows.map((row: { view_name: string; description: string | null }) => ({
        viewName: row.view_name,
        description: row.description ?? FALLBACK_VIEW_DESCRIPTION,
      }));
    } catch (error) {
      this.logger.warn(
        `Schema context fallback triggered. Reason: ${(error as Error).message}`,
      );
      return this.fallbackViews(allowlistedViews, topK);
    }
  }

  private fallbackViews(views: string[], topK: number): SchemaContextView[] {
    return views.slice(0, topK).map((viewName) => ({
      viewName,
      description: FALLBACK_VIEW_DESCRIPTION,
    }));
  }
}
