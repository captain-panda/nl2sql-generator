import { Module } from '@nestjs/common';

import { CommonModule } from '@common/common.module';

import { AgentModule } from '../agent/agent.module';
import { SqlGuardModule } from '../sql-guard/sql-guard.module';
import { ReportingController } from './reporting.controller';
import { ReportingService } from './reporting.service';

@Module({
  imports: [CommonModule, AgentModule, SqlGuardModule],
  controllers: [ReportingController],
  providers: [ReportingService],
  exports: [ReportingService],
})
export class ReportingModule {}
