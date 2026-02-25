import { CallHandler, ExecutionContext, Logger } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';

import { HttpLoggingInterceptor } from './http-logging.interceptor';

function createHttpContext() {
  const request = {
    method: 'POST',
    originalUrl: '/v1/reports',
  } as any;

  const response = {
    statusCode: 200,
    getHeader: jest.fn().mockReturnValue(undefined),
    setHeader: jest.fn(),
  } as any;

  const context = {
    getType: jest.fn().mockReturnValue('http'),
    switchToHttp: jest.fn().mockReturnValue({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;

  return { context, request, response };
}

describe('HttpLoggingInterceptor', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('logs request start and completion for successful responses', async () => {
    const { context, request, response } = createHttpContext();
    const interceptor = new HttpLoggingInterceptor();
    const next: CallHandler = {
      handle: () => of({ status: 'COMPLETED' }),
    };

    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();

    await lastValueFrom(interceptor.intercept(context, next));

    expect(response.setHeader).toHaveBeenCalledWith(
      'x-request-id',
      expect.any(String),
    );
    expect(request.requestId).toEqual(expect.any(String));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('request started'));
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('request completed'),
    );
  });

  it('logs request failures with stack trace', async () => {
    const { context } = createHttpContext();
    const interceptor = new HttpLoggingInterceptor();
    const next: CallHandler = {
      handle: () => throwError(() => new Error('boom')),
    };

    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(lastValueFrom(interceptor.intercept(context, next))).rejects.toThrow(
      'boom',
    );

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('request failed'),
      expect.any(String),
    );
  });
});
