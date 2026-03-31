import {
  Body,
  Controller,
  Post,
  UseGuards,
} from '@nestjs/common';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CreateReportDto } from './dto/create-report.dto';
import { ReportingService } from './reporting.service';

@Controller('v1/reports')
export class ReportingController {
  constructor(private readonly reportingService: ReportingService) {}

  @Post()
  @UseGuards(JwtAuthGuard)
  async create(@Body() request: CreateReportDto) {
    return this.reportingService.execute(request.prompt, request.title);
  }
}
