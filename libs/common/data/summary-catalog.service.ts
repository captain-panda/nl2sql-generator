import { Injectable } from '@nestjs/common';

import { SchemaContextTable, SummaryCatalog } from '@common/types';

import {
  loadSummaryCatalogFromFile,
  validateSummaryCatalogCoverage,
} from './summary-catalog.util';

@Injectable()
export class SummaryCatalogService {
  private cachedCatalog: SummaryCatalog | null = null;
  private cachedRaw = '';

  getValidatedCatalog(
    tables: SchemaContextTable[],
    options?: { forceRefresh?: boolean },
  ): SummaryCatalog {
    const forceRefresh = options?.forceRefresh ?? false;
    const rawCatalog = loadSummaryCatalogFromFile();
    const signature = JSON.stringify(rawCatalog);

    if (forceRefresh || !this.cachedCatalog || this.cachedRaw !== signature) {
      this.cachedCatalog = rawCatalog;
      this.cachedRaw = signature;
    }

    validateSummaryCatalogCoverage(this.cachedCatalog, tables);
    return this.cachedCatalog;
  }
}
