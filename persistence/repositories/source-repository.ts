import type { JsonObject } from '@/core/validation';
import type { SourceRepository } from '../contracts/repositories';
import type { FinancialCollectorDatabase } from '../database/database';
import type { SourceEntity } from '../entities/entities';
import { createPersistenceError } from '../errors/persistence-error';

export class DexieSourceRepository implements SourceRepository {
  constructor(
    private readonly db: FinancialCollectorDatabase,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async get(sourceId: string): Promise<SourceEntity | null> {
    const entity = await this.db.sources.get(sourceId);
    return entity ?? null;
  }

  async list(): Promise<readonly SourceEntity[]> {
    return this.db.sources.toArray();
  }

  async upsert(input: {
    readonly sourceId: string;
    readonly enabled: boolean;
    readonly configuration: JsonObject;
  }): Promise<SourceEntity> {
    const timestamp = this.now();
    return this.db.transaction('rw', this.db.sources, async () => {
      const existing = await this.db.sources.get(input.sourceId);
      const next: SourceEntity = {
        sourceId: input.sourceId,
        enabled: input.enabled,
        configuration: input.configuration,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      await this.db.sources.put(next);
      return next;
    });
  }

  async setEnabled(sourceId: string, enabled: boolean): Promise<SourceEntity> {
    const timestamp = this.now();
    return this.db.transaction('rw', this.db.sources, async () => {
      const existing = await this.db.sources.get(sourceId);
      if (!existing) {
        throw createPersistenceError(
          'RECORD_NOT_FOUND',
          'SOURCE_UNAVAILABLE',
          `Source configuration "${sourceId}" was not found.`,
          { sourceId },
        );
      }
      const next: SourceEntity = {
        ...existing,
        enabled,
        updatedAt: timestamp,
      };
      await this.db.sources.put(next);
      return next;
    });
  }
}
