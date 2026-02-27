import { Module } from '@nestjs/common';

import { AgentService } from './agent.service';
import { SqlConstraintCheckService } from './sql-constraint-check.service';

@Module({
  providers: [AgentService, SqlConstraintCheckService],
  exports: [AgentService],
})
export class AgentModule {}
