import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { randomUUID } from 'crypto';

import { ERROR_CODES, REPORT_GENERATE_JOB, REPORT_QUEUE_NAME } from '@common/constants';
import {
  ReportCreateResponse,
  ReportJobPayload,
  ReportJobResult,
  ReportStatusResponse,
} from '@common/types';

@Injectable()
export class ReportingService {
  constructor(
    @InjectQueue(REPORT_QUEUE_NAME)
    private readonly reportingQueue: Queue<ReportJobPayload, ReportJobResult>,
  ) {}

  async create(prompt: string, title?: string): Promise<ReportCreateResponse> {
    const jobId = randomUUID();

    await this.reportingQueue.add(
      REPORT_GENERATE_JOB,
      {
        jobId,
        prompt,
        title,
      },
      {
        jobId,
        attempts: 2,
        backoff: { type: 'fixed', delay: 2_000 },
        removeOnComplete: { age: 3_600 },
        removeOnFail: false,
      },
    );

    return {
      jobId,
      status: 'QUEUED',
    };
  }

  async getStatus(jobId: string): Promise<ReportStatusResponse> {
    const job = await this.reportingQueue.getJob(jobId);

    if (!job) {
      return {
        jobId,
        status: 'NOT_FOUND',
        errorMessage: ERROR_CODES.JOB_NOT_FOUND,
        result: null,
      };
    }

    const state = await job.getState();

    switch (state) {
      case 'completed': {
        if (!job.returnvalue) {
          return {
            jobId,
            status: 'FAILED',
            errorMessage: 'Completed job has no result payload.',
            result: null,
          };
        }

        return {
          jobId,
          status: 'COMPLETED',
          errorMessage: null,
          result: job.returnvalue,
        };
      }
      case 'failed':
        return {
          jobId,
          status: 'FAILED',
          errorMessage: job.failedReason ?? 'Job execution failed',
          result: null,
        };
      case 'active':
        return {
          jobId,
          status: 'ACTIVE',
          errorMessage: null,
          result: null,
        };
      case 'waiting':
      case 'delayed':
      case 'waiting-children':
      default:
        return {
          jobId,
          status: 'QUEUED',
          errorMessage: null,
          result: null,
        };
    }
  }
}
