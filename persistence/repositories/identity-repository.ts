import type { RecordIdentityRepository } from '../contracts/repositories';
import type { FinancialCollectorDatabase } from '../database/database';
import type { RecordIdentityEntity } from '../entities/entities';

export class DexieRecordIdentityRepository
  implements RecordIdentityRepository
{
  constructor(private readonly db: FinancialCollectorDatabase) {}

  async getByKey(identityKey: string): Promise<RecordIdentityEntity | null> {
    const entity = await this.db.recordIdentities.get(identityKey);
    return entity ?? null;
  }

  async getByKeys(
    identityKeys: readonly string[],
  ): Promise<readonly RecordIdentityEntity[]> {
    if (identityKeys.length === 0) {
      return [];
    }
    const rows = await this.db.recordIdentities.bulkGet([...identityKeys]);
    return rows.filter(
      (row): row is RecordIdentityEntity => row !== undefined,
    );
  }

  async listByRecordId(
    recordId: string,
  ): Promise<readonly RecordIdentityEntity[]> {
    return this.db.recordIdentities
      .where('recordId')
      .equals(recordId)
      .toArray();
  }

  async count(): Promise<number> {
    return this.db.recordIdentities.count();
  }
}
