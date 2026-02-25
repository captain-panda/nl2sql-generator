# NL2SQL Report Generator (NestJS Prototype)

Prototype service that accepts a natural-language prompt, generates safe SQL with a single LLM agent, and returns tabular query output via async job status.

## Run

```bash
npm install
cp .env.sample .env
npm run seed:views
npm run build
npm start
```

## APIs

- `POST /v1/reports`
- `GET /v1/reports/:jobId/status`

### Status response (when completed)

```json
{
  "jobId": "uuid",
  "status": "COMPLETED",
  "errorMessage": null,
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
- Queue state is transient in Redis.
