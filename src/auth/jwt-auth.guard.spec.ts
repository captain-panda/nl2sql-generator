import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtPayload, sign } from 'jsonwebtoken';

import { ERROR_CODES } from '@common/constants';

import { JwtAuthGuard } from './jwt-auth.guard';
import { JwtVerifierService } from './jwt-verifier.service';

function createHttpContext(authorization?: string) {
  const request = {
    headers: authorization ? { authorization } : {},
  } as any;

  const context = {
    getType: jest.fn().mockReturnValue('http'),
    switchToHttp: jest.fn().mockReturnValue({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;

  return { context, request };
}

function expectUnauthorized(callback: () => unknown) {
  try {
    callback();
    fail('Expected UnauthorizedException');
  } catch (error) {
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).getResponse()).toEqual({
      statusCode: 401,
      errorCode: ERROR_CODES.AUTH_UNAUTHORIZED,
      message: 'Unauthorized',
    });
  }
}

describe('JwtAuthGuard', () => {
  const secret = 'test-shared-secret';

  function createGuard(options?: {
    isJwtAuthEnabled?: boolean;
    jwtSecret?: string;
    jwtIssuer?: string;
    jwtAudience?: string;
  }) {
    const envService = {
      isJwtAuthEnabled: options?.isJwtAuthEnabled ?? true,
      jwtSecret: options?.jwtSecret ?? secret,
      jwtIssuer: options?.jwtIssuer,
      jwtAudience: options?.jwtAudience,
    };
    const jwtVerifierService = new JwtVerifierService(envService as never);
    const guard = new JwtAuthGuard(envService as never, jwtVerifierService);

    return { guard };
  }

  it('skips verification when JWT auth is disabled', () => {
    const jwtVerifierService = {
      verify: jest.fn(),
    };
    const guard = new JwtAuthGuard(
      {
        isJwtAuthEnabled: false,
      } as never,
      jwtVerifierService as never,
    );
    const { context } = createHttpContext();

    expect(guard.canActivate(context)).toBe(true);
    expect(jwtVerifierService.verify).not.toHaveBeenCalled();
  });

  it('rejects requests without an authorization header', () => {
    const { guard } = createGuard();
    const { context } = createHttpContext();

    expectUnauthorized(() => guard.canActivate(context));
  });

  it('rejects non-bearer authorization schemes', () => {
    const { guard } = createGuard();
    const { context } = createHttpContext('Basic abc123');

    expectUnauthorized(() => guard.canActivate(context));
  });

  it('rejects empty bearer tokens', () => {
    const { guard } = createGuard();
    const { context } = createHttpContext('Bearer');

    expectUnauthorized(() => guard.canActivate(context));
  });

  it('rejects tokens with invalid signatures', () => {
    const { guard } = createGuard();
    const token = sign({ sub: 'service-user' }, 'wrong-secret', {
      algorithm: 'HS256',
    });
    const { context } = createHttpContext(`Bearer ${token}`);

    expectUnauthorized(() => guard.canActivate(context));
  });

  it('rejects expired tokens', () => {
    const { guard } = createGuard();
    const token = sign(
      {
        sub: 'service-user',
        exp: Math.floor(Date.now() / 1000) - 60,
      },
      secret,
      {
        algorithm: 'HS256',
      },
    );
    const { context } = createHttpContext(`Bearer ${token}`);

    expectUnauthorized(() => guard.canActivate(context));
  });

  it('rejects issuer mismatches when an issuer is configured', () => {
    const { guard } = createGuard({
      jwtIssuer: 'expected-issuer',
    });
    const token = sign({ sub: 'service-user' }, secret, {
      algorithm: 'HS256',
      issuer: 'unexpected-issuer',
    });
    const { context } = createHttpContext(`Bearer ${token}`);

    expectUnauthorized(() => guard.canActivate(context));
  });

  it('rejects audience mismatches when an audience is configured', () => {
    const { guard } = createGuard({
      jwtAudience: 'expected-audience',
    });
    const token = sign({ sub: 'service-user' }, secret, {
      algorithm: 'HS256',
      audience: 'unexpected-audience',
    });
    const { context } = createHttpContext(`Bearer ${token}`);

    expectUnauthorized(() => guard.canActivate(context));
  });

  it('attaches verified claims for valid bearer tokens', () => {
    const { guard } = createGuard({
      jwtIssuer: 'reporting-service',
      jwtAudience: 'reporting-clients',
    });
    const token = sign({ sub: 'service-user' }, secret, {
      algorithm: 'HS256',
      issuer: 'reporting-service',
      audience: 'reporting-clients',
    });
    const { context, request } = createHttpContext(`Bearer ${token}`);

    expect(guard.canActivate(context)).toBe(true);
    expect(request.auth).toEqual(
      expect.objectContaining<JwtPayload>({
        sub: 'service-user',
        iss: 'reporting-service',
        aud: 'reporting-clients',
      }),
    );
  });
});
