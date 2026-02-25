import 'dotenv/config';

import fs from 'fs';
import path from 'path';

import OpenAI from 'openai';
import { Pool } from 'pg';

import { parseEnv } from '@common/config/env';
import { getErrorMessage, splitCsv, toPgVectorLiteral } from '@common/utils';

async function loadDescriptions(filePath?: string): Promise<Record<string, string>> {
  if (!filePath) {
    return {};
  }

  const absolutePath = path.resolve(filePath);
  if (!fs.existsSync(absolutePath)) {
    return {};
  }

  const fileContent = await fs.promises.readFile(absolutePath, 'utf-8');
  const parsed = JSON.parse(fileContent) as Record<string, string>;
  const normalized: Record<string, string> = {};

  for (const [key, value] of Object.entries(parsed)) {
    normalized[key.toLowerCase()] = value;
  }

  return normalized;
}

async function main() {
  const env = parseEnv(process.env);
  const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY });

  const pool = new Pool({
    host: env.PG_HOST,
    port: env.PG_PORT,
    database: env.PG_DATABASE,
    user: env.PG_USER,
    password: env.PG_PASSWORD,
    ssl: env.PG_SSL ? { rejectUnauthorized: false } : undefined,
  });

  const descriptions = await loadDescriptions(env.VIEW_DESCRIPTIONS_JSON);
  const allowlistedViews = splitCsv(env.ALLOWED_REPORT_VIEWS).map((name) =>
    name.toLowerCase(),
  );

  if (!allowlistedViews.length) {
    throw new Error('ALLOWED_REPORT_VIEWS is empty.');
  }

  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS report_view_embeddings (
        view_name text PRIMARY KEY,
        description text NOT NULL,
        embedding vector(1536) NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT NOW()
      )
    `);

    for (const viewName of allowlistedViews) {
      const description =
        descriptions[viewName] ??
        `Reporting view ${viewName} used to answer analytical business questions.`;

      const embeddingResult = await openai.embeddings.create({
        model: env.OPENAI_EMBEDDING_MODEL,
        input: `${viewName}: ${description}`,
      });

      const embedding = embeddingResult.data[0]?.embedding;
      if (!embedding?.length) {
        throw new Error(`No embedding generated for view: ${viewName}`);
      }

      const vectorLiteral = toPgVectorLiteral(embedding);

      await pool.query(
        `
          INSERT INTO report_view_embeddings (view_name, description, embedding, updated_at)
          VALUES ($1, $2, $3::vector, NOW())
          ON CONFLICT (view_name)
          DO UPDATE SET
            description = EXCLUDED.description,
            embedding = EXCLUDED.embedding,
            updated_at = NOW()
        `,
        [viewName, description, vectorLiteral],
      );
    }

    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_report_view_embeddings_embedding
      ON report_view_embeddings
      USING ivfflat (embedding vector_cosine_ops)
      WITH (lists = 100)
    `);

    console.log(
      `Seed complete. Upserted ${allowlistedViews.length} report view embeddings.`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(`Seed failed: ${getErrorMessage(error)}`);
  process.exit(1);
});
