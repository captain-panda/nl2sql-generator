import { Module } from '@nestjs/common';

import { JwtAuthGuard } from './jwt-auth.guard';
import { JwtVerifierService } from './jwt-verifier.service';

@Module({
  providers: [JwtVerifierService, JwtAuthGuard],
  exports: [JwtVerifierService, JwtAuthGuard],
})
export class AuthModule {}
