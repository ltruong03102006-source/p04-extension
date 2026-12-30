import type { FinancialCollectorDatabase } from '../database/database';
import type { CollectionRunEntity } from '../entities/entities';

export class DexieCollectionRunRepository {
  constructor(private readonly db: FinancialCollectorDatabase) {}

  async get(runId: string): Promise<CollectionRunEntity | null> {
    const entity = await this.db.collectionRuns.get(runId);
    return entity ?? null;
  }

  async save(run: CollectionRunEntity): Promise<void> {
    await this.db.collectionRuns.put(run);
  }

  async listRecent(limit = 20): Promise<readonly CollectionRunEntity[]> {
    const bounded = Math.min(100, Math.max(1, limit));
    const rows = await this.db.collectionRuns
      .orderBy('startedAt')
      .reverse()
      .limit(bounded)
      .toArray();
    return rows;
  }

  async latestAccepted(sourceId:string): Promise<CollectionRunEntity | null> {
    const rows = await this.db.collectionRuns.where('sourceId').equals(sourceId).filter((run)=>run.status==='completed' && (run.metrics.insertedCount+run.metrics.updatedCount+run.metrics.unchangedCount)>0).sortBy('startedAt');
    return rows.at(-1) ?? null;
  }

  async findRunning(): Promise<readonly CollectionRunEntity[]> {
    return this.db.collectionRuns
      .where('status')
      .equals('running')
      .toArray();
  }
}
