import {
  collectionCheckpointSchema,
  type CollectionCheckpoint,
} from '@/core/contracts';
import { createValidationError } from '@/core/errors';
import type { CheckpointRepository } from '../contracts/repositories';
import type { FinancialCollectorDatabase } from '../database/database';
import type { CheckpointEntity } from '../entities/entities';
import { PersistenceError } from '../errors/persistence-error';

const toContract = (entity: CheckpointEntity): CollectionCheckpoint => ({
  schemaVersion: entity.schemaVersion,
  sourceId: entity.sourceId,
  scopeId: entity.scopeId,
  cursor: entity.cursor,
  highWatermark: entity.highWatermark,
  lastSeenExternalId: entity.lastSeenExternalId,
  lastSuccessfulCollectedAt: entity.lastSuccessfulCollectionAt,
});

export const toCheckpointEntity = (
  checkpoint: CollectionCheckpoint,
  updatedAt: string,
): CheckpointEntity => {
  const parsed = collectionCheckpointSchema.safeParse(checkpoint);
  if (!parsed.success) {
    throw new PersistenceError(
      createValidationError(
        'Invalid collection checkpoint.',
        parsed.error,
        checkpoint.sourceId,
      ),
    );
  }
  return {
    sourceId: parsed.data.sourceId,
    scopeId: parsed.data.scopeId,
    schemaVersion: parsed.data.schemaVersion,
    cursor: parsed.data.cursor,
    highWatermark: parsed.data.highWatermark,
    lastSeenExternalId: parsed.data.lastSeenExternalId,
    lastSuccessfulCollectionAt: parsed.data.lastSuccessfulCollectedAt,
    updatedAt,
  };
};

export class DexieCheckpointRepository implements CheckpointRepository {
  constructor(
    private readonly db: FinancialCollectorDatabase,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async get(
    sourceId: string,
    scopeId: string,
  ): Promise<CollectionCheckpoint | null> {
    const entity = await this.db.checkpoints.get([sourceId, scopeId]);
    return entity ? toContract(entity) : null;
  }

  async list(): Promise<readonly CollectionCheckpoint[]> {
    const rows = await this.db.checkpoints.toArray();
    return rows.map(toContract);
  }

  async save(checkpoint: CollectionCheckpoint): Promise<void> {
    const entity = toCheckpointEntity(checkpoint, this.now());
    await this.db.checkpoints.put(entity);
  }

  async reset(sourceId: string, scopeId: string): Promise<void> {
    await this.db.checkpoints.delete([sourceId, scopeId]);
  }

  async count(): Promise<number> {
    return this.db.checkpoints.count();
  }
}
