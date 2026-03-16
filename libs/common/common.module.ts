import { Global, Module } from '@nestjs/common';

import { EnvService } from '@common/config/env';
import { PostgresService } from '@common/data/postgres.service';
import { SchemaContextService } from '@common/data/schema-context.service';
import { SummaryCatalogService } from '@common/data/summary-catalog.service';
import { TableCatalogService } from '@common/data/table-catalog.service';

@Global()
@Module({
  providers: [
    EnvService,
    PostgresService,
    TableCatalogService,
    SummaryCatalogService,
    SchemaContextService,
  ],
  exports: [
    EnvService,
    PostgresService,
    TableCatalogService,
    SummaryCatalogService,
    SchemaContextService,
  ],
})
export class CommonModule {}
