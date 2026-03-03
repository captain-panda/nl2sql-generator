import { readFileSync } from 'fs';
import { resolve } from 'path';

function main(): void {
  const inputPath = process.argv[2];
  if (!inputPath) {
    throw new Error(
      'Usage: npm run summary-map:minify -- <path-to-schema-summary-map.json>',
    );
  }

  const absolutePath = resolve(process.cwd(), inputPath);
  const raw = readFileSync(absolutePath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Schema summary map must be a JSON object of {"schema":"summary"} entries.');
  }

  const normalizedEntries = Object.entries(parsed)
    .map(([rawKey, rawValue]) => {
      if (typeof rawValue !== 'string') {
        throw new Error(`Summary for schema "${rawKey}" must be a string.`);
      }

      return [rawKey.trim().toLowerCase(), rawValue.trim()] as const;
    })
    .filter(([schemaName, summary]) => schemaName.length > 0 && summary.length > 0)
    .sort(([left], [right]) => left.localeCompare(right));

  process.stdout.write(JSON.stringify(Object.fromEntries(normalizedEntries)));
}

main();
