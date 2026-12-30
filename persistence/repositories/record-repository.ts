import { isVerifiedDeliveryRecord } from '@/core/contracts';
import { compareRecordsByPublication } from '@/core/contracts/record-order';
import { matchesRelatedRecordRoot } from '@/core/contracts/record-relations';
import type {
  FinancialRecordRepository,
  PaginatedResult,
  RecordQueryOptions,
} from '../contracts/repositories';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from '../database/database-config';
import type { FinancialCollectorDatabase } from '../database/database';
import type { RecordEntity } from '../entities/entities';

export class DexieFinancialRecordRepository
  implements FinancialRecordRepository
{
  constructor(private readonly db: FinancialCollectorDatabase) {}

  async getById(id: string): Promise<RecordEntity | null> {
    const record = await this.db.records.get(id);
    return record ?? null;
  }

  async getByIds(ids: readonly string[]): Promise<readonly RecordEntity[]> {
    if (ids.length === 0) {
      return [];
    }
    const rows = await this.db.records.bulkGet([...ids]);
    return rows.filter((row): row is RecordEntity => row !== undefined);
  }

  async exists(id: string): Promise<boolean> {
    const key = await this.db.records.get(id);
    return key !== undefined;
  }

  async query(
    options: RecordQueryOptions = {},
  ): Promise<PaginatedResult<RecordEntity>> {
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.min(
      MAX_PAGE_SIZE,
      Math.max(1, options.limit ?? DEFAULT_PAGE_SIZE),
    );

    let collection = this.db.records.toCollection();
    if (options.order === 'collected_desc') {
      collection = this.db.records.orderBy('firstCollectedAt').reverse().filter(
        (record) =>
          (options.sourceId === undefined || record.sourceId === options.sourceId) &&
          (options.type === undefined || record.type === options.type),
      );
    } else if (options.sourceId !== undefined && options.type !== undefined) {
      collection = this.db.records
        .where('[sourceId+type]')
        .equals([options.sourceId, options.type]);
    } else if (options.sourceId !== undefined) {
      collection = this.db.records.where('sourceId').equals(options.sourceId);
    } else if (options.type !== undefined) {
      collection = this.db.records.where('type').equals(options.type);
    }

    if (options.verifiedOnly || options.excludeMock) {
      collection = collection.filter((record) => (!options.verifiedOnly || isVerifiedDeliveryRecord(record)) && (!options.excludeMock || record.sourceId !== 'mock'));
    }
    const containerId = options.containerId;
    if (containerId) collection = collection.filter((record) => record.metadata['containerId'] === containerId || record.metadata['relatedContainerId'] === containerId);
    const relatedRoot = options.relatedRoot;
    if (relatedRoot) collection = collection.filter((record) => matchesRelatedRecordRoot(record, relatedRoot));
    if (options.order === 'published_desc') {
      const sorted = (await collection.toArray()).sort(compareRecordsByPublication);
      const total = sorted.length;
      const items = sorted.slice(offset, offset + limit);
      return { items, total, offset, limit, hasMore: offset + items.length < total };
    }
    const total = await collection.count();
    const items = await collection
      .offset(offset)
      .limit(limit)
      .toArray();

    return {
      items,
      total,
      offset,
      limit,
      hasMore: offset + items.length < total,
    };
  }

  async count(sourceId?: string): Promise<number> {
    if (sourceId !== undefined) {
      return this.db.records.where('sourceId').equals(sourceId).count();
    }
    return this.db.records.count();
  }

  async countBySource(verifiedOnly = false): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const keys = await this.db.records.orderBy('sourceId').uniqueKeys();
    for (const key of keys) {
      if (typeof key === 'string') {
        const collection = this.db.records.where('sourceId').equals(key);
        counts[key] = await (verifiedOnly ? collection.filter(isVerifiedDeliveryRecord) : collection).count();
      }
    }
    return counts;
  }
}
