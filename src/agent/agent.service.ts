import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import { z } from 'zod';

import { EnvService } from '@common/config/env';
import { AgentSqlOutput, SchemaContextView } from '@common/types';
import { getErrorMessage } from '@common/utils';

const agentSqlSchema = z.object({
  sql: z.string().min(1),
  summary: z.string().optional(),
});

interface GenerateSqlInput {
  prompt: string;
  title?: string;
  relevantViews: SchemaContextView[];
}

@Injectable()
export class AgentService {
  private readonly openai: OpenAI;

  constructor(private readonly envService: EnvService) {
    this.openai = new OpenAI({ apiKey: this.envService.config.OPENAI_API_KEY });
  }

  async generateSql(input: GenerateSqlInput): Promise<AgentSqlOutput> {
    const context = input.relevantViews
      .map(
        (view) =>
          `- ${view.viewName}: ${view.description || 'No description provided.'}`,
      )
      .join('\n');

    const maxLimit = this.envService.config.MAX_SQL_LIMIT;
    const systemPrompt = [
      'You are a PostgreSQL analytics SQL generator.',
      'Return only valid JSON with this shape: {"sql": "...", "summary": "..."}.',
      'Rules:',
      '1) Output exactly one SQL statement.',
      '2) SQL must be SELECT-only.',
      '3) Use only the provided views.',
      `4) Always include LIMIT and keep LIMIT <= ${maxLimit}.`,
      '5) Do not include comments or markdown formatting.',
      'Available reporting views:',
      context || '- none',
    ].join('\n');

    const userPrompt = [
      `Report title: ${input.title ?? 'Untitled report'}`,
      `User question: ${input.prompt}`,
      'Generate SQL and a short summary sentence for the report.',
    ].join('\n');

    try {
      const response = await this.openai.chat.completions.create({
        model: this.envService.config.OPENAI_MODEL,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      });

      const content = response.choices[0]?.message?.content;
      if (!content) {
        throw new Error('OpenAI response did not contain content.');
      }

      const parsed = agentSqlSchema.parse(JSON.parse(content));
      return parsed;
    } catch (error) {
      throw new Error(`Failed to generate SQL: ${getErrorMessage(error)}`);
    }
  }
}
