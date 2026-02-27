# NL2SQL Report Generator (NestJS Prototype)

Prototype service that accepts a natural-language prompt, generates safe SQL with a single LLM agent, and returns tabular query output immediately.

## Run

```bash
npm install
cp .env.sample .env
npm run build
npm start
```

Optional manual pre-provisioning of schema embeddings:

```bash
npm run setup:schemas
```

Manual refresh of schema embeddings (default mode):

```bash
npm run refresh:schemas
```

Schema summary map minification (for `SCHEMA_SUMMARY_MAP` env):

```bash
node -e "const fs=require('fs');const data=JSON.parse(fs.readFileSync('docs/schema-summary-map.json','utf8'));process.stdout.write(JSON.stringify(data));"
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
- `ALLOWED_REPORT_TABLE_SCHEMAS=*` includes all non-system schemas in the target DB.
- Prompt processing selects top 2 relevant schemas from schema embeddings, then includes all tables from those schemas.
- If schema embedding retrieval fails or is unavailable, runtime falls back to all discovered schemas.
- If schema embeddings are unavailable, prompt-time embedding generation is skipped and fallback is used directly.
- Schema summaries are sourced from `SCHEMA_SUMMARY_MAP` (JSON object text) with deterministic fallback for missing schemas.
- Canonical summary map file is `docs/schema-summary-map.json` (pretty-printed for maintenance).
- When schema summary text changes, run `npm run refresh:schemas` to regenerate summary-enriched schema embeddings.
- Default `SCHEMA_EMBEDDING_BOOTSTRAP_MODE=manual` avoids startup embedding refresh and token use.
- Run `npm run refresh:schemas` to update schema embeddings explicitly.
- Set `SCHEMA_EMBEDDING_BOOTSTRAP_MODE=startup` to restore automatic startup refresh.
- `rows` are returned as an array of output objects.
