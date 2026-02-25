import dotenv from 'dotenv';
dotenv.config();
import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { SchemaContextService } from '@common/data';

import { AppModule } from '../src/app.module';

const logger = new Logger('RefreshSchemaEmbeddings');

async function refreshSchemaEmbeddings(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule);

  try {
    const schemaContextService = app.get(SchemaContextService);
    await schemaContextService.refreshSchemaEmbeddings();
    logger.log('Schema embeddings refreshed successfully.');
  } catch (error) {
    logger.error(
      `Schema embedding refresh script failed: ${(error as Error).message}`,
      error instanceof Error ? error.stack : undefined,
    );
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void refreshSchemaEmbeddings();
