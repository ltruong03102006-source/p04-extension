import Dexie, { type Table } from 'dexie';
import type {
  CheckpointEntity,
  RecordEntity,
  RecordIdentityEntity,
  RecordVersionEntity,
  SettingEntity,
  SourceEntity,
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

  constructor(databaseName: string = DATABASE_NAME) {
    super(databaseName);
    this.version(DATABASE_SCHEMA_VERSION).stores({
      records:
        'id, sourceId, type, publishedAt, firstCollectedAt, lastCollectedAt, [sourceId+type], [sourceId+publishedAt]',
      recordIdentities:
        'identityKey, recordId, sourceId, [sourceId+contentType]',
      recordVersions: '[recordId+version], recordId, recordedAt',
      checkpoints: '[sourceId+scopeId], sourceId',
      sources: 'sourceId, enabled',
      settings: 'key',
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
