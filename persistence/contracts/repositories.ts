import { z } from 'zod';
import type { RelatedRecordRoot } from '@/core/contracts/record-relations';
import {
  type Author,
  type CollectionCheckpoint,
  type ContentType,
  type FinancialRecord,
  type SourceItemReference,
} from '@/core/contracts';
import { structuredErrorSchema, type StructuredError } from '@/core/errors';
import type { UrlNormalizationPolicy } from '@/core/identity';
import {
  isoUtcTimestampSchema,
  type JsonObject,
  type JsonValue,
} from '@/core/validation';
import type {
  RecordEntity,
  RecordIdentityEntity,
  RecordVersionEntity,
  SourceEntity,
} from '../entities/entities';

export interface PaginationOptions {
  readonly offset?: number;
  readonly limit?: number;
}

export interface PaginatedResult<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
}

export interface RecordQueryOptions extends PaginationOptions {
  readonly sourceId?: string;
  readonly type?: ContentType;
  readonly verifiedOnly?: boolean;
  readonly excludeMock?: boolean;
  readonly order?: 'collected_desc' | 'published_desc';
  readonly relatedRoot?: RelatedRecordRoot;
  readonly containerId?: string;
}

export interface FinancialRecordRepository {
  getById(id: string): Promise<RecordEntity | null>;
  getByIds(ids: readonly string[]): Promise<readonly RecordEntity[]>;
  exists(id: string): Promise<boolean>;
  query(options?: RecordQueryOptions): Promise<PaginatedResult<RecordEntity>>;
  count(sourceId?: string): Promise<number>;
  countBySource(): Promise<Record<string, number>>;
}

export interface RecordIdentityRepository {
  getByKey(identityKey: string): Promise<RecordIdentityEntity | null>;
  getByKeys(
    identityKeys: readonly string[],
  ): Promise<readonly RecordIdentityEntity[]>;
  listByRecordId(recordId: string): Promise<readonly RecordIdentityEntity[]>;
  count(): Promise<number>;
}

export interface RecordVersionRepository {
  getVersion(
    recordId: string,
    version: number,
  ): Promise<RecordVersionEntity | null>;
  listByRecordId(recordId: string): Promise<readonly RecordVersionEntity[]>;
  count(): Promise<number>;
}

export interface CheckpointRepository {
  get(sourceId: string, scopeId: string): Promise<CollectionCheckpoint | null>;
  list(): Promise<readonly CollectionCheckpoint[]>;
  save(checkpoint: CollectionCheckpoint): Promise<void>;
  reset(sourceId: string, scopeId: string): Promise<void>;
  count(): Promise<number>;
}

export interface SourceRepository {
  get(sourceId: string): Promise<SourceEntity | null>;
  list(): Promise<readonly SourceEntity[]>;
  upsert(input: {
    readonly sourceId: string;
    readonly enabled: boolean;
    readonly configuration: JsonObject;
  }): Promise<SourceEntity>;
  setEnabled(sourceId: string, enabled: boolean): Promise<SourceEntity>;
}

export interface SettingsRepository {
  get<T extends JsonValue>(
    key: string,
    validator: z.ZodType<T>,
  ): Promise<T | null>;
  getOrDefault<T extends JsonValue>(
    key: string,
    validator: z.ZodType<T>,
    defaultValue: T,
  ): Promise<T>;
  set(key: string, value: JsonValue): Promise<void>;
}

export const persistenceActionSchema = z.enum([
  'inserted',
  'unchanged',
  'updated',
]);

export type PersistenceAction = z.infer<typeof persistenceActionSchema>;

export const persistenceResultSchema = z
  .object({
    action: persistenceActionSchema,
    recordId: z.string().min(1),
    version: z.number().int().positive(),
    contentHash: z.string().min(1),
  })
  .strict();

export type PersistenceResult = z.infer<typeof persistenceResultSchema>;

export const batchPersistenceResultSchema = z
  .object({
    total: z.number().int().nonnegative(),
    inserted: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    results: z.array(persistenceResultSchema),
    errors: z.array(structuredErrorSchema),
  })
  .strict();

export type BatchPersistenceResult = z.infer<
  typeof batchPersistenceResultSchema
>;

export type ExistingRecordStatus =
  | 'unknown'
  | 'known'
  | 'potentially-updated'
  | 'identity-conflict';

export interface PrefetchLookupResult {
  readonly status: ExistingRecordStatus;
  readonly recordId: string | null;
  readonly currentVersion: number | null;
  readonly currentRecord?: FinancialRecord;
}

export const storageEstimateSchema = z
  .object({
    usageBytes: z.number().nonnegative().nullable(),
    quotaBytes: z.number().nonnegative().nullable(),
    supported: z.boolean(),
  })
  .strict();

export type StorageEstimate = z.infer<typeof storageEstimateSchema>;

export const storageStatusSchema = z
  .object({
    ready: z.boolean(),
    databaseName: z.string().min(1),
    schemaVersion: z.number().int().positive(),
    storageAvailable: z.boolean(),
    error: structuredErrorSchema.nullable(),
  })
  .strict();

export type StorageStatus = z.infer<typeof storageStatusSchema>;

export const storageStatisticsSchema = z
  .object({
    totalRecords: z.number().int().nonnegative(),
    totalIdentities: z.number().int().nonnegative(),
    totalVersions: z.number().int().nonnegative(),
    totalCheckpoints: z.number().int().nonnegative(),
    recordsBySource: z.record(z.string(), z.number().int().nonnegative()),
    verifiedRecordsBySource: z.record(z.string(), z.number().int().nonnegative()).default({}),
    heldSocialCount: z.number().int().nonnegative().default(0),
    quarantineCount: z.number().int().nonnegative().default(0),
    estimate: storageEstimateSchema,
    checkedAt: isoUtcTimestampSchema,
  })
  .strict();

export type StorageStatistics = z.infer<typeof storageStatisticsSchema>;

export interface PersistRecordInput {
  readonly sourceId: string;
  readonly externalId: string | null;
  readonly identityScope: string | null;
  readonly sourceStableKey?: string | null;
  readonly type: ContentType;
  readonly title: string | null;
  readonly content: string | null;
  readonly canonicalUrl: string | null;
  readonly author: Author | null;
  readonly parentId: string | null;
  readonly publishedAt: string | null;
  readonly sourceUpdatedAt: string | null;
  readonly collectedAt: string;
  readonly metadata: JsonObject;
  readonly stableContentMetadata?: JsonObject;
  readonly urlPolicy?: UrlNormalizationPolicy;
  readonly authorizationCheck?: () => Promise<boolean>;
}

export interface PersistRecordBatchOptions {
  readonly chunkSize?: number;
  readonly atomic?: boolean;
}

export interface PrefetchLookupOptions {
  readonly identityScope?: string | null;
  readonly includeCurrentRecord?: boolean;
  readonly urlPolicy?: UrlNormalizationPolicy;
}

export type EstimateStorageFn = () => Promise<StorageEstimate>;

export interface RecordPersistencePort {
  persist(input: PersistRecordInput): Promise<PersistenceResult>;
  persistBatch(
    inputs: readonly PersistRecordInput[],
    options?: PersistRecordBatchOptions,
  ): Promise<BatchPersistenceResult>;
  persistWithCheckpoint(
    inputs: readonly PersistRecordInput[],
    checkpoint: CollectionCheckpoint,
    ownershipGuard?: {
      readonly ownerId: string;
      readonly generation: number;
    },
  ): Promise<BatchPersistenceResult>;
  lookupPrefetchStatus(
    reference: SourceItemReference,
    options?: PrefetchLookupOptions,
  ): Promise<PrefetchLookupResult>;
  getStatistics(): Promise<StorageStatistics>;
}

export const toRecordSnapshot = (entity: RecordEntity): FinancialRecord => ({
  schemaVersion: entity.schemaVersion,
  id: entity.id,
  sourceId: entity.sourceId,
  externalId: entity.externalId,
  type: entity.type,
  title: entity.title,
  content: entity.content,
  canonicalUrl: entity.canonicalUrl,
  author: entity.author,
  parentId: entity.parentId,
  publishedAt: entity.publishedAt,
  sourceUpdatedAt: entity.sourceUpdatedAt,
  firstCollectedAt: entity.firstCollectedAt,
  lastCollectedAt: entity.lastCollectedAt,
  contentHash: entity.contentHash,
  version: entity.version,
  metadata: entity.metadata,
});

export type { StructuredError };
