CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.report_schema_embeddings (
  schema_name text PRIMARY KEY,
  description text NOT NULL,
  metadata_hash text NOT NULL,
  embedding vector(1536) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_schema_embeddings_embedding
ON public.report_schema_embeddings
USING ivfflat (embedding vector_cosine_ops)
WITH (lists = 100);

\if :{?runtime_pg_user}
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'runtime_pg_user') AS grant_sql
\gexec
SELECT format(
  'GRANT SELECT ON public.report_schema_embeddings TO %I',
  :'runtime_pg_user'
) AS grant_sql
\gexec
\else
\echo 'runtime_pg_user not provided; skipping GRANT statements.'
\endif
