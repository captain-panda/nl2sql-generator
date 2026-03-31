import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sign } from 'jsonwebtoken';
import request from 'supertest';

import { EnvService } from '@common/config/env';
import { ERROR_CODES } from '@common/constants';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { JwtVerifierService } from '../auth/jwt-verifier.service';
import { ReportingController } from './reporting.controller';
import { ReportingService } from './reporting.service';

describe('ReportingController auth', () => {
  const secret = 'integration-test-secret';
  const reportingService = {
    execute: jest.fn(),
  };
  let app: INestApplication;

  beforeEach(async () => {
    reportingService.execute.mockReset();
    reportingService.execute.mockResolvedValue({
      status: 'COMPLETED',
      result: {
        summary: 'Report generated.',
        sql: 'SELECT 1;',
        rowCount: 1,
        rows: [{ value: 1 }],
      },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [ReportingController],
      providers: [
        JwtAuthGuard,
        JwtVerifierService,
        {
          provide: EnvService,
          useValue: {
            isJwtAuthEnabled: true,
            jwtSecret: secret,
            jwtIssuer: undefined,
            jwtAudience: undefined,
          },
        },
        {
          provide: ReportingService,
          useValue: reportingService,
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 401 when auth is enabled and the bearer token is missing', async () => {
    const response = await request(app.getHttpServer())
      .post('/v1/reports')
      .send({ prompt: 'Top products by revenue' })
      .expect(401);

    expect(response.body).toEqual({
      statusCode: 401,
      errorCode: ERROR_CODES.AUTH_UNAUTHORIZED,
      message: 'Unauthorized',
    });
    expect(reportingService.execute).not.toHaveBeenCalled();
  });

  it('allows valid bearer tokens to reach the reporting controller', async () => {
    const token = sign({ sub: 'service-user' }, secret, {
      algorithm: 'HS256',
    });

    const response = await request(app.getHttpServer())
      .post('/v1/reports')
      .set('Authorization', `Bearer ${token}`)
      .send({ prompt: 'Top products by revenue' })
      .expect(201);

    expect(response.body).toEqual({
      status: 'COMPLETED',
      result: {
        summary: 'Report generated.',
        sql: 'SELECT 1;',
        rowCount: 1,
        rows: [{ value: 1 }],
      },
    });
    expect(reportingService.execute).toHaveBeenCalledWith(
      'Top products by revenue',
      undefined,
    );
  });
});
