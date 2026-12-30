export {
  DATABASE_NAME,
  DATABASE_SCHEMA_VERSION,
  DEFAULT_BATCH_CHUNK_SIZE,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from './database/database-config';
export {
  FinancialCollectorDatabase,
  assertDatabaseOpen,
  closeDatabase,
  initializeDatabase,
} from './database/database';
export {
  PersistenceError,
  createPersistenceError,
  mapToPersistenceError,
} from './errors/persistence-error';
export {
  batchPersistenceResultSchema,
  persistenceActionSchema,
  persistenceResultSchema,
  storageEstimateSchema,
  storageStatisticsSchema,
  storageStatusSchema,
  toRecordSnapshot,
  type BatchPersistenceResult,
  type CheckpointRepository,
  type EstimateStorageFn,
  type ExistingRecordStatus,
  type FinancialRecordRepository,
  type PaginatedResult,
  type PaginationOptions,
  type PersistRecordBatchOptions,
  type PersistRecordInput,
  type PersistenceAction,
  type PersistenceResult,
  type PrefetchLookupOptions,
  type PrefetchLookupResult,
  type RecordIdentityRepository,
  type RecordPersistencePort,
  type RecordQueryOptions,
  type RecordVersionRepository,
  type SettingsRepository,
  type SourceRepository,
  type StorageEstimate,
  type StorageStatistics,
  type StorageStatus,
} from './contracts/repositories';
export type {
  CheckpointEntity,
  CollectionRunEntity,
  CollectionRunMetricsEntity,
  CollectionRunStatusEntity,
  CollectionRunTriggerEntity,
  DeliveryStateEntity,
  DeliveryStateStatusEntity,
  ExportBatchEntity,
  ExportFormatEntity,
  ExportModeEntity,
  OutboxEventEntity,
  RecordEntity,
  RecordIdentityEntity,
  RecordVersionEntity,
  SettingEntity,
  SourceEntity,
  SourceStateEntity,
  SocialQuarantineEntity,
} from './entities/entities';
export {
  DexieCheckpointRepository,
  toCheckpointEntity,
} from './repositories/checkpoint-repository';
export { DexieCollectionRunRepository } from './repositories/collection-run-repository';
export {
  DexieDeliveryStateRepository,
  type SinkDeliveryCounts,
} from './repositories/delivery-state-repository';
export { DexieExportBatchRepository } from './repositories/export-batch-repository';
export { DexieRecordIdentityRepository } from './repositories/identity-repository';
export {
  DexieOutboxRepository,
  toCollectionEvent,
  type OutboxQueryFilter,
} from './repositories/outbox-repository';
export { DexieFinancialRecordRepository } from './repositories/record-repository';
export { DexieSourceRepository } from './repositories/source-repository';
export {
  DexieSourceStateRepository,
  type AcquireLeaseInput,
  type AcquireLeaseResult,
} from './repositories/source-state-repository';
export { DexieSettingsRepository } from './repositories/settings-repository';
export { DexieRecordVersionRepository } from './repositories/version-repository';
export { DexieSocialQuarantineRepository } from './repositories/social-quarantine-repository';
export {
  RecordPersistenceService,
  type RecordPersistenceServiceDependencies,
} from './services/record-persistence-service';
