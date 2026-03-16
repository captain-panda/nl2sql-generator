CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.report_context_embeddings (
  item_type text NOT NULL CHECK (item_type IN ('schema', 'table')),
  item_key text NOT NULL,
  schema_name text NOT NULL,
  description text NOT NULL,
  metadata_hash text NOT NULL,
  embedding vector(1536) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (item_type, item_key)
);

CREATE INDEX IF NOT EXISTS idx_report_context_embeddings_embedding
ON public.report_context_embeddings
USING ivfflat (embedding vector_cosine_ops)
WITH (lists = 100);

CREATE INDEX IF NOT EXISTS idx_report_context_embeddings_item_type_schema_name
ON public.report_context_embeddings (item_type, schema_name);

\if :{?runtime_pg_user}
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'runtime_pg_user') AS grant_sql
\gexec
SELECT format(
  'GRANT SELECT ON public.report_context_embeddings TO %I',
  :'runtime_pg_user'
) AS grant_sql
\gexec
\else
\echo 'runtime_pg_user not provided; skipping GRANT statements.'
\endif
