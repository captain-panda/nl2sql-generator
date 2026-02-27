import { Injectable, Logger } from "@nestjs/common";
import OpenAI from "openai";
import { z } from "zod";

import { EnvService } from "@common/config/env";
import {
  AgentSqlOutput,
  SchemaContextTable,
  SchemaForeignKey,
  SchemaPrimaryKey,
} from "@common/types";
import { getErrorMessage } from "@common/utils";

const agentSqlSchema = z.object({
  sql: z.string().min(1),
  summary: z.string().optional(),
});

interface GenerateSqlInput {
  prompt: string;
  title?: string;
  availableTables: SchemaContextTable[];
  primaryKeys: SchemaPrimaryKey[];
  foreignKeys: SchemaForeignKey[];
}

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);
  private readonly openai: OpenAI;

  constructor(private readonly envService: EnvService) {
    this.openai = new OpenAI({ apiKey: this.envService.config.OPENAI_API_KEY });
  }

  async generateSql(input: GenerateSqlInput): Promise<AgentSqlOutput> {
    const startMs = Date.now();
    this.logger.debug(
      `SQL generation started. titleProvided=${Boolean(input.title)} promptLength=${input.prompt.length} availableTableCount=${input.availableTables.length} primaryKeyCount=${input.primaryKeys.length} foreignKeyCount=${input.foreignKeys.length}`,
    );

    const context = input.availableTables
      .map(
        (table) =>
          `- ${table.tableFqn} (${table.columns.join(", ")}): ${
            table.description || "No description provided."
          }`,
      )
      .join("\n");

    const relationshipContext = JSON.stringify(
      {
        primaryKeys: input.primaryKeys,
        foreignKeys: input.foreignKeys,
      },
      null,
      2,
    );

    const systemPrompt = [
      "You are a PostgreSQL analytics SQL generator.",
      'Return only valid JSON with this shape: {"sql": "...", "summary": "..."}.',
      "Rules:",
      "1) Output exactly one SQL statement.",
      "2) SQL must be SELECT-only.",
      "3) Use only the provided tables.",
      "4) Always use schema-qualified table names (schema.table).",
      "5) Do not include comments or markdown formatting.",
      "6) SQL must be syntactically valid PostgreSQL and executable.",
      "Intent & correctness rules:",
      "7) Fully satisfy the user’s intent: include ALL stated conditions (filters, time range, grouping, sorting, limits).",
      "8) Use safe filtering:",
      "   - Use ILIKE for “contains / search / name includes …”",
      "   - Use = for exact matches",
      "   - Use BETWEEN for inclusive ranges when appropriate",
      "9) Use column types from the table context.",
      "10) If numeric comparison/sort/aggregation is needed on text/varchar columns, cast safely.",
      "   - Prefer NULLIF(regexp_replace(column, '[^0-9.-]', '', 'g'), '')::numeric for dirty numeric text values.",
      "11) When joins are required, prefer joins that follow the provided foreign-key to primary-key mappings.",
      "Available reporting tables (all tables from selected schemas):",
      context || "- none",
      "Structured relationships (machine-readable):",
      relationshipContext,
    ].join("\n");

    const userPrompt = [
      `Report title: ${input.title ?? "Untitled report"}`,
      `User question: ${input.prompt}`,
      "Generate SQL and a short summary sentence for the report.",
    ].join("\n");

    try {
      const response = await this.openai.chat.completions.create({
        model: this.envService.config.OPENAI_MODEL,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      });

      const content = response.choices[0]?.message?.content;
      if (!content) {
        throw new Error("OpenAI response did not contain content.");
      }

      const parsed = agentSqlSchema.parse(JSON.parse(content));
      this.logger.debug(
        `SQL generation completed. durationMs=${Date.now() - startMs} sqlLength=${parsed.sql.length}`,
      );
      return parsed;
    } catch (error) {
      this.logger.error(
        `SQL generation failed. durationMs=${Date.now() - startMs} reason=${getErrorMessage(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new Error(`Failed to generate SQL: ${getErrorMessage(error)}`);
    }
  }
}
