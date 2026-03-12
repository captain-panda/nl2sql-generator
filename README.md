# NL2SQL Report Generator (NestJS Prototype)

Prototype service that accepts a natural-language prompt, generates safe SQL with a single LLM agent, and returns tabular query output immediately.

## Run

```bash
npm install
cp .env.sample .env
npm run build
npm start
```

Optional full reset and rebuild of schema embeddings:

```bash
npm run setup:schemas
```

`setup:schemas` loads `.env`, uses the same `PG_HOST`, `PG_PORT`, `PG_DATABASE`, and `PG_SSL` as the app, preflights server-side `pgvector` availability, provisions `public.report_schema_embeddings`, deletes all existing rows from that table, and rebuilds embeddings immediately in the same run. If `EMBEDDING_PG_USER` / `EMBEDDING_PG_PASSWORD` are set, the command uses them as a privileged maintenance credential while still granting runtime `PG_USER` read access to the embedding table. This command is intentionally destructive for existing embedding rows, and if the rebuild fails after truncation the table may remain empty until rerun.

Validate the current `.env` against the target database before starting:

```bash
npm run validate:db
```

Manual refresh of schema embeddings without an explicit truncate step:

```bash
npm run refresh:schemas
```

`refresh:schemas` also loads `.env` and targets the same database as the app. If `EMBEDDING_PG_USER` / `EMBEDDING_PG_PASSWORD` are set, the command uses them for the refresh while forcing `SCHEMA_EMBEDDING_BOOTSTRAP_MODE=manual` for the script run.

Schema summary map minification (for `SCHEMA_SUMMARY_MAP` env):

```bash
npm run summary-map:minify -- docs/schema-summary-map.json
```

## Dev Debugging

```bash
npm run start:dev
npm run start:debug
```

## Logging

- The service logs to console at all Nest levels by default.
- Default `LOG_LEVELS` is `log,error,warn,debug,verbose`.
- Payload logging is metadata-only by default:
  - prompt text hidden (`LOG_PROMPT_TEXT=false`)
  - result rows hidden (`LOG_RESULT_ROWS=false`)
- To increase verbosity, set:
  - `LOG_PROMPT_TEXT=true` to print prompt text
  - `LOG_RESULT_ROWS=true` to print full output rows
- Responses API storage is off by default:
  - `OPENAI_RESPONSES_STORE=false`
  - `OPENAI_PROMPT_VERSION=agent_sql_v1`
  - `OPENAI_MONITORING_EVAL_ID=` only when running monitoring evals
- Phoenix tracing is off by default:
  - `PHOENIX_ENABLED=false`
  - `PHOENIX_EVAL_MODEL=gpt-4.1-mini`

## Monitoring Evals

- The app can optionally store Responses API outputs for monitoring evals.
- Enable storage in staging or production by setting:
  - `OPENAI_RESPONSES_STORE=true`
  - `OPENAI_PROMPT_VERSION=agent_sql_v1`
- Create the monitoring eval definition once:

```bash
npm run evals:monitor:create
```

- Save the returned eval ID into `OPENAI_MONITORING_EVAL_ID`.
- If you change the monitoring grader prompt in code, create a fresh eval definition and replace `OPENAI_MONITORING_EVAL_ID`; existing evals are not updated automatically.
- Run a monitoring slice over recent stored responses:

```bash
npm run evals:monitor:run -- --window-hours=24
```

- Recommended rollout:
  - enable in staging first and generate a small amount of report traffic
  - create the eval definition and verify the report in staging
  - in production, start with `--window-hours=1`
  - expand to `--window-hours=24` after the first production slice looks healthy

## Phoenix Pre-Built Evals

- Phoenix evals are a separate live-trace workflow from the OpenAI monitoring evals above.
- Enable Phoenix tracing in the app by setting:
  - `PHOENIX_ENABLED=true`
  - `PHOENIX_COLLECTOR_ENDPOINT=` your Phoenix OTEL collector URL
  - `PHOENIX_PROJECT=` your Phoenix project name or ID
- Run the Phoenix evaluator slice by setting:
  - `PHOENIX_HOST=` your Phoenix base URL
  - `PHOENIX_API_KEY=` if your Phoenix deployment requires auth
  - `PHOENIX_EVAL_MODEL=gpt-4.1-mini` or another evaluator model supported by `@ai-sdk/openai`

```bash
npm run evals:phoenix:run -- --window-hours=24
```

- The Phoenix runner fetches spans in larger pages and evaluates records concurrently by default.
- Useful tuning flags:
  - `--concurrency=5` controls how many records are processed in parallel
  - `--judge-concurrency=15` controls the total simultaneous evaluator calls to OpenAI
  - `--page-size=500` controls how many Phoenix spans are fetched per page
  - `--max-records=25` caps the run for quick smoke checks
- The runner reevaluates every matched Phoenix span in the selected time window on each run.
- The app traces one dedicated SQL-generation span per request and stores:
  - `requestText` as report title plus user question
  - `schemaContextText` as schema summaries plus selected tables/descriptions/columns
  - `rawSql` as the direct model SQL before SQL guard normalization
- The Phoenix runner applies three pre-built evaluators:
  - document relevance for request vs selected schema context
  - faithfulness for request + schema context vs raw SQL
  - hallucination as an additional informational signal
- Results are written back to Phoenix as span annotations.
- This workflow measures retrieval relevance and SQL grounding signals. It is not a direct replacement for the OpenAI monitor’s request-to-SQL pass/fail judge.

## Switching Databases

- Stop the running process before changing `.env`.
- Update `.env` to point to the target database and restart with `npm run start`.
- If code changed since the last build, run `npm run build` before `npm run start`.
- For the safest first cutover to a different database, keep:
  - `SCHEMA_EMBEDDING_BOOTSTRAP_MODE=manual`
  - `SCHEMA_SUMMARY_MAP={}`
  - `ALLOWED_REPORT_TABLE_SCHEMAS` as an explicit comma-separated list for the target database
- Run `npm run validate:db` after updating `.env` and before starting traffic. The validator checks:
  - PostgreSQL connectivity
  - visible and allowed schemas
  - table discovery and SELECT privileges
  - schema summary-map coverage
  - embedding-table presence and embedding freshness
- If the validator reports stale or incomplete embeddings, reset and rebuild them with a sufficiently privileged credential:

```bash
npm run setup:schemas
```

- Recommended admin flow for database B:
  - set runtime `PG_*` to database B
  - optionally set `EMBEDDING_PG_USER` / `EMBEDDING_PG_PASSWORD`
  - run `npm run setup:schemas`
  - start the app with `npm run start`
  - use `npm run refresh:schemas` later for follow-up refreshes when schemas or summaries change

## Schema Summary Maps

- Runtime uses the `SCHEMA_SUMMARY_MAP` env var. The app does not read `docs/schema-summary-map.json` automatically.
- Treat `docs/schema-summary-map.json` as a maintained source file that must be minified into `SCHEMA_SUMMARY_MAP`.
- When switching between database A and B, prefer separate files such as:
  - `docs/schema-summary-map.a.json`
  - `docs/schema-summary-map.b.json`
- If the same schema name exists in both databases but means different things, do not reuse the same summary text.
- The safest immediate cross-database cutover is `SCHEMA_SUMMARY_MAP={}`. After the target database is stable, add target-specific summaries and refresh embeddings.

## APIs

- `POST /v1/reports`

### POST response (success)

```json
{
  "status": "COMPLETED",
  "result": {
    "summary": "Top products by revenue.",
    "sql": "SELECT ...",
    "rowCount": 10,
    "rows": [{ "product": "A", "revenue": 1200 }]
  }
}
```

## Notes

- Report metadata/results are not persisted in app DB.
- No PDF generation or object storage is used.
- SQL generation is restricted to discovered base tables in the selected schemas.
- SQL must use schema-qualified table names (for example: `spider_meta.train_gold_pairs`).
- Mixed-case PostgreSQL column names are preserved from metadata and normalized to quoted identifiers in generated SQL when needed.
- `ALLOWED_REPORT_TABLE_SCHEMAS=*` includes all discovered schemas except `pg_catalog` and `information_schema`.
- Prompt processing selects top 2 relevant schemas from schema embeddings, then includes all tables from those schemas.
- If schema embedding retrieval fails or is unavailable, runtime falls back to all discovered schemas.
- If schema embeddings are unavailable, prompt-time embedding generation is skipped and fallback is used directly.
- Schema summaries are sourced from `SCHEMA_SUMMARY_MAP` (JSON object text) with deterministic fallback for missing schemas.
- Schema embeddings are built from schema summary text plus table names, column names, and column data types.
- Canonical summary map file is `docs/schema-summary-map.json` (pretty-printed for maintenance).
- When schema summary text or column datatypes change, run `npm run refresh:schemas` to regenerate summary-enriched schema embeddings.
- Default `SCHEMA_EMBEDDING_BOOTSTRAP_MODE=manual` avoids startup embedding refresh and token use.
- `manual` disables startup refresh only; if `public.report_schema_embeddings` already exists in the target database, runtime still reads it and may require a reset/rebuild after a database switch.
- `EMBEDDING_PG_USER` and `EMBEDDING_PG_PASSWORD` are optional maintenance-only credential overrides for `setup:schemas` and `refresh:schemas`.
- `setup:schemas` performs a destructive row reset before rebuilding embeddings.
- Run `npm run refresh:schemas` to update schema embeddings explicitly.
- After deploying datatype-aware embedding changes, refresh or reset existing embeddings because stored rows will be stale relative to the new descriptor format.
- Set `SCHEMA_EMBEDDING_BOOTSTRAP_MODE=startup` to restore automatic startup refresh.
- `rows` are returned as an array of output objects.
