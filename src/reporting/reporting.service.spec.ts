import { ReportingService } from './reporting.service';

describe('ReportingService', () => {
  it('enqueues a report job and returns queued response', async () => {
    const add = jest.fn().mockResolvedValue(undefined);
    const queue = { add };

    const service = new ReportingService(queue as never);

    const response = await service.create('Top products', 'Monthly Report');

    expect(response.status).toBe('QUEUED');
    expect(response.jobId).toBeDefined();
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0]).toBe('generate-report');
    expect(add.mock.calls[0][2]).toMatchObject({
      removeOnComplete: { age: 3600 },
    });
  });

  it('returns completed status with result payload', async () => {
    const queue = {
      getJob: jest.fn().mockResolvedValue({
        getState: jest.fn().mockResolvedValue('completed'),
        returnvalue: {
          summary: 'Top products by revenue.',
          sql: 'SELECT * FROM report_sales LIMIT 10',
          rowCount: 1,
          rows: [{ product: 'Laptop', revenue: 1000 }],
        },
      }),
    };

    const service = new ReportingService(queue as never);

    const status = await service.getStatus('job-1');

    expect(status.status).toBe('COMPLETED');
    expect(status.result).toEqual({
      summary: 'Top products by revenue.',
      sql: 'SELECT * FROM report_sales LIMIT 10',
      rowCount: 1,
      rows: [{ product: 'Laptop', revenue: 1000 }],
    });
  });

  it('returns not found when queue job is missing', async () => {
    const queue = {
      getJob: jest.fn().mockResolvedValue(null),
    };

    const service = new ReportingService(queue as never);

    const status = await service.getStatus('missing-job');

    expect(status.status).toBe('NOT_FOUND');
    expect(status.result).toBeNull();
  });

  it('returns failed status for failed queue jobs', async () => {
    const queue = {
      getJob: jest.fn().mockResolvedValue({
        getState: jest.fn().mockResolvedValue('failed'),
        failedReason: 'query timeout',
      }),
    };

    const service = new ReportingService(queue as never);

    const status = await service.getStatus('job-2');

    expect(status.status).toBe('FAILED');
    expect(status.errorMessage).toBe('query timeout');
    expect(status.result).toBeNull();
  });
});
