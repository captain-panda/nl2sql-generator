import {
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtPayload, VerifyOptions, verify } from 'jsonwebtoken';

import { EnvService } from '@common/config/env';
import { ERROR_CODES } from '@common/constants';

@Injectable()
export class JwtVerifierService {
  constructor(private readonly envService: EnvService) {}

  verify(token: string): JwtPayload {
    const secret = this.envService.jwtSecret;
    if (!secret) {
      throw this.createUnauthorizedException();
    }

    const options: VerifyOptions = {
      algorithms: ['HS256'],
    };

    if (this.envService.jwtIssuer) {
      options.issuer = this.envService.jwtIssuer;
    }

    if (this.envService.jwtAudience) {
      options.audience = this.envService.jwtAudience;
    }

    try {
      const payload = verify(token, secret, options);
      if (!payload || typeof payload === 'string') {
        throw this.createUnauthorizedException();
      }

      return payload;
    } catch {
      throw this.createUnauthorizedException();
    }
  }

  private createUnauthorizedException(): UnauthorizedException {
    return new UnauthorizedException({
      statusCode: HttpStatus.UNAUTHORIZED,
      errorCode: ERROR_CODES.AUTH_UNAUTHORIZED,
      message: 'Unauthorized',
    });
  }
}
