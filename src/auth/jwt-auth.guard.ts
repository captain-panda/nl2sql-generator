import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtPayload } from 'jsonwebtoken';

import { EnvService } from '@common/config/env';
import { ERROR_CODES } from '@common/constants';

import { JwtVerifierService } from './jwt-verifier.service';

interface AuthenticatedRequest extends Request {
  auth?: JwtPayload;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly envService: EnvService,
    private readonly jwtVerifierService: JwtVerifierService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http' || !this.envService.isJwtAuthEnabled) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractBearerToken(request.headers.authorization);
    request.auth = this.jwtVerifierService.verify(token);
    return true;
  }

  private extractBearerToken(
    authorizationHeader: string | string[] | undefined,
  ): string {
    if (typeof authorizationHeader !== 'string') {
      throw this.createUnauthorizedException();
    }

    const parts = authorizationHeader.trim().split(/\s+/);
    if (parts.length !== 2) {
      throw this.createUnauthorizedException();
    }

    const [scheme, token] = parts;
    if (scheme.toLowerCase() !== 'bearer' || token.length === 0) {
      throw this.createUnauthorizedException();
    }

    return token;
  }

  private createUnauthorizedException(): UnauthorizedException {
    return new UnauthorizedException({
      statusCode: HttpStatus.UNAUTHORIZED,
      errorCode: ERROR_CODES.AUTH_UNAUTHORIZED,
      message: 'Unauthorized',
    });
  }
}
