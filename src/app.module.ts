import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

import { CommonModule } from '@common/common.module';

import { ReportingModule } from './reporting/reporting.module';

const redisHost = process.env.REDIS_HOST ?? '127.0.0.1';
const redisPort = Number(process.env.REDIS_PORT ?? 6379);

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host: redisHost,
        port: redisPort,
      },
    }),
    CommonModule,
    ReportingModule,
  ],
})
export class AppModule {}
