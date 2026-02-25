CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS report_view_embeddings (
  view_name text PRIMARY KEY,
  description text NOT NULL,
  embedding vector(1536) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_view_embeddings_embedding
ON report_view_embeddings
USING ivfflat (embedding vector_cosine_ops)
WITH (lists = 100);
