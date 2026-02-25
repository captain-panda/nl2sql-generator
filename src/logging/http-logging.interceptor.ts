import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';

@Injectable()
export class HttpLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger(HttpLoggingInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<Request & { requestId?: string }>();
    const response = http.getResponse<Response>();
    const requestId = randomUUID();
    const startMs = Date.now();
    const method = request.method;
    const path = request.originalUrl ?? request.url;

    request.requestId = requestId;
    response.setHeader('x-request-id', requestId);

    this.logger.log(
      `[${requestId}] request started method=${method} path=${path}`,
    );

    return next.handle().pipe(
      tap({
        next: (responseBody) => {
          const durationMs = Date.now() - startMs;
          const responseSize = this.resolveResponseSize(response, responseBody);

          this.logger.log(
            `[${requestId}] request completed method=${method} path=${path} status=${response.statusCode} durationMs=${durationMs}` +
              (responseSize === null ? '' : ` responseBytes=${responseSize}`),
          );
        },
        error: (error: unknown) => {
          const durationMs = Date.now() - startMs;
          const message =
            error instanceof Error ? error.message : 'Request failed with unknown error';
          const stack = error instanceof Error ? error.stack : undefined;

          this.logger.error(
            `[${requestId}] request failed method=${method} path=${path} status=${response.statusCode} durationMs=${durationMs} message=${message}`,
            stack,
          );
        },
      }),
    );
  }

  private resolveResponseSize(response: Response, body: unknown): number | null {
    const contentLengthHeader = response.getHeader('content-length');

    if (typeof contentLengthHeader === 'number') {
      return contentLengthHeader;
    }

    if (typeof contentLengthHeader === 'string') {
      const parsed = Number(contentLengthHeader);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }

    if (body === undefined || body === null) {
      return null;
    }

    try {
      return Buffer.byteLength(JSON.stringify(body));
    } catch {
      return null;
    }
  }
}
