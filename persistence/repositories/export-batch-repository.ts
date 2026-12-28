import type { FinancialCollectorDatabase } from '../database/database';
import type { ExportBatchEntity } from '../entities/entities';

export class DexieExportBatchRepository {
  constructor(private readonly db: FinancialCollectorDatabase) {}

  async get(batchId: string): Promise<ExportBatchEntity | null> {
    const entity = await this.db.exportBatches.get(batchId);
    return entity ?? null;
  }

  async findByDownloadId(
    downloadId: number,
  ): Promise<ExportBatchEntity | null> {
    const entity = await this.db.exportBatches
      .where('downloadId')
      .equals(downloadId)
      .first();
    return entity ?? null;
  }

  async save(batch: ExportBatchEntity): Promise<void> {
    await this.db.exportBatches.put(batch);
  }

  async listRecent(limit = 20): Promise<readonly ExportBatchEntity[]> {
    const bounded = Math.min(100, Math.max(1, limit));
    return this.db.exportBatches
      .orderBy('createdAt')
      .reverse()
      .limit(bounded)
      .toArray();
  }
}
