import { Global, Module } from '@nestjs/common';

import { EnvService } from '@common/config/env';
import { PostgresService } from '@common/data/postgres.service';
import { SchemaContextService } from '@common/data/schema-context.service';

@Global()
@Module({
  providers: [EnvService, PostgresService, SchemaContextService],
  exports: [EnvService, PostgresService, SchemaContextService],
})
export class CommonModule {}
