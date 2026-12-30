import Dexie, { type Table } from 'dexie';
import type {
  CheckpointEntity,
  CollectionRunEntity,
  DeliveryStateEntity,
  ExportBatchEntity,
  OutboxEventEntity,
  RecordEntity,
  RecordIdentityEntity,
  RecordVersionEntity,
  SettingEntity,
  SocialQuarantineEntity,
  SourceEntity,
  SourceStateEntity,
} from '../entities/entities';
import { createPersistenceError, mapToPersistenceError } from '../errors/persistence-error';
import { DATABASE_NAME, DATABASE_SCHEMA_VERSION } from './database-config';

export class FinancialCollectorDatabase extends Dexie {
  records!: Table<RecordEntity, string>;
  recordIdentities!: Table<RecordIdentityEntity, string>;
  recordVersions!: Table<RecordVersionEntity, [string, number]>;
  checkpoints!: Table<CheckpointEntity, [string, string]>;
  sources!: Table<SourceEntity, string>;
  settings!: Table<SettingEntity, string>;
  sourceStates!: Table<SourceStateEntity, [string, string]>;
  collectionRuns!: Table<CollectionRunEntity, string>;
  outbox!: Table<OutboxEventEntity, string>;
  deliveries!: Table<DeliveryStateEntity, [string, string]>;
  exportBatches!: Table<ExportBatchEntity, string>;
  socialQuarantine!: Table<SocialQuarantineEntity, string>;

  constructor(databaseName: string = DATABASE_NAME) {
    super(databaseName);
    this.version(1).stores({
      records:
        'id, sourceId, type, publishedAt, firstCollectedAt, lastCollectedAt, [sourceId+type], [sourceId+publishedAt]',
      recordIdentities:
        'identityKey, recordId, sourceId, [sourceId+contentType]',
      recordVersions: '[recordId+version], recordId, recordedAt',
      checkpoints: '[sourceId+scopeId], sourceId',
      sources: 'sourceId, enabled',
      settings: 'key',
    });
    this.version(2).stores({
      records:
        'id, sourceId, type, publishedAt, firstCollectedAt, lastCollectedAt, [sourceId+type], [sourceId+publishedAt]',
      recordIdentities:
        'identityKey, recordId, sourceId, [sourceId+contentType]',
      recordVersions: '[recordId+version], recordId, recordedAt',
      checkpoints: '[sourceId+scopeId], sourceId',
      sources: 'sourceId, enabled',
      settings: 'key',
      sourceStates: '[sourceId+scopeId], sourceId, nextRunAt, leaseOwnerId',
      collectionRuns: 'runId, sourceId, [sourceId+scopeId], status, startedAt',
    });
    this.version(3).stores({
      records:
        'id, sourceId, type, publishedAt, firstCollectedAt, lastCollectedAt, [sourceId+type], [sourceId+publishedAt]',
      recordIdentities:
        'identityKey, recordId, sourceId, [sourceId+contentType]',
      recordVersions: '[recordId+version], recordId, recordedAt',
      checkpoints: '[sourceId+scopeId], sourceId',
      sources: 'sourceId, enabled',
      settings: 'key',
      sourceStates: '[sourceId+scopeId], sourceId, nextRunAt, leaseOwnerId',
      collectionRuns: 'runId, sourceId, [sourceId+scopeId], status, startedAt',
      outbox:
        'eventId, recordId, [recordId+recordVersion], eventType, occurredAt, sourceId',
      deliveries:
        '[eventId+sinkId], sinkId, status, batchId, nextRetryAt, leaseOwnerId',
      exportBatches: 'batchId, sinkId, status, createdAt, downloadId',
    });
    this.version(DATABASE_SCHEMA_VERSION).stores({
      socialQuarantine: 'quarantineId, sourceId, scopeId, lastObservedAt, reviewStatus',
    });
  }
}

export const initializeDatabase = async (
  database: FinancialCollectorDatabase,
): Promise<void> => {
  try {
    if (!database.isOpen()) {
      await database.open();
    }
  } catch (error) {
    throw mapToPersistenceError(
      error,
      'DATABASE_INITIALIZATION_FAILED',
      'Failed to initialize IndexedDB database.',
    );
  }
};

export const closeDatabase = (database: FinancialCollectorDatabase): void => {
  if (database.isOpen()) {
    database.close();
  }
};

export const assertDatabaseOpen = (
  database: FinancialCollectorDatabase,
): void => {
  if (!database.isOpen()) {
    throw createPersistenceError(
      'DATABASE_INITIALIZATION_FAILED',
      'STORAGE_ERROR',
      'IndexedDB database is not open.',
      { retryable: true },
    );
  }
};
