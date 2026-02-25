import {
  Body,
  Controller,
  Post,
} from '@nestjs/common';

import { CreateReportDto } from './dto/create-report.dto';
import { ReportingService } from './reporting.service';

@Controller('v1/reports')
export class ReportingController {
  constructor(private readonly reportingService: ReportingService) {}

  @Post()
  async create(@Body() request: CreateReportDto) {
    return this.reportingService.execute(request.prompt, request.title);
  }
}
