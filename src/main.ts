import dotenv from 'dotenv';
dotenv.config();
import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { EnvService, parseEnv } from '@common/config/env';
import { AppModule } from './app.module';
import { HttpLoggingInterceptor } from './logging/http-logging.interceptor';
import { registerPhoenixTelemetry } from './telemetry/phoenix-telemetry';

const bootstrapLogger = new Logger('Bootstrap');

async function bootstrap() {
  const bootstrapEnv = parseEnv(process.env);
  registerPhoenixTelemetry(bootstrapEnv);
  const app = await NestFactory.create(AppModule, {
    logger: bootstrapEnv.LOG_LEVELS,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalInterceptors(new HttpLoggingInterceptor());

  const envService = app.get(EnvService);
  await app.listen(envService.config.PORT);
  bootstrapLogger.log(`Server started on port ${envService.config.PORT}`);
}

bootstrap();
