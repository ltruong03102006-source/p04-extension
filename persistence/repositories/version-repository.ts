import type { RecordVersionRepository } from '../contracts/repositories';
import type { FinancialCollectorDatabase } from '../database/database';
import type { RecordVersionEntity } from '../entities/entities';

export class DexieRecordVersionRepository implements RecordVersionRepository {
  constructor(private readonly db: FinancialCollectorDatabase) {}

  async getVersion(
    recordId: string,
    version: number,
  ): Promise<RecordVersionEntity | null> {
    const entity = await this.db.recordVersions.get([recordId, version]);
    return entity ?? null;
  }

  async listByRecordId(
    recordId: string,
  ): Promise<readonly RecordVersionEntity[]> {
    const rows = await this.db.recordVersions
      .where('recordId')
      .equals(recordId)
      .toArray();
    return rows.sort((left, right) => left.version - right.version);
  }

  async count(): Promise<number> {
    return this.db.recordVersions.count();
  }
}
