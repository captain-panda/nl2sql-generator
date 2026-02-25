import { Module } from '@nestjs/common';

import { CommonModule } from '@common/common.module';

import { AgentModule } from '../agent/agent.module';
import { SqlGuardModule } from '../sql-guard/sql-guard.module';
import { ReportingController } from './reporting.controller';
import { ReportingProcessor } from './reporting.processor';
import { ReportingQueue } from './reporting.queue';
import { ReportingService } from './reporting.service';

@Module({
  imports: [
    CommonModule,
    ReportingQueue,
    AgentModule,
    SqlGuardModule,
  ],
  controllers: [ReportingController],
  providers: [ReportingService, ReportingProcessor],
  exports: [ReportingService],
})
export class ReportingModule {}
