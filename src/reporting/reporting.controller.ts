import {
  Body,
  Controller,
  Get,
  Param,
  Post,
} from '@nestjs/common';

import { CreateReportDto } from './dto/create-report.dto';
import { ReportingService } from './reporting.service';

@Controller('v1/reports')
export class ReportingController {
  constructor(private readonly reportingService: ReportingService) {}

  @Post()
  async create(@Body() request: CreateReportDto) {
    return this.reportingService.create(request.prompt, request.title);
  }

  @Get(':jobId/status')
  async status(@Param('jobId') jobId: string) {
    return this.reportingService.getStatus(jobId);
  }
}
