import { Module } from '@nestjs/common';

import { CommonModule } from '@common/common.module';

import { ReportingModule } from './reporting/reporting.module';

@Module({
  imports: [CommonModule, ReportingModule],
})
export class AppModule {}
