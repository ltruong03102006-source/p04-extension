import {
  RECORD_SCHEMA_VERSION,
  financialRecordSchema,
  type CollectionCheckpoint,
  type SourceItemReference,
} from '@/core/contracts';
import { createValidationError } from '@/core/errors';
import { createCollectionEvent } from '@/core/events';
import {
  computeContentHash,
  resolveRecordIdentity,
  type HashService,
  type ResolvedRecordIdentity,
} from '@/core/identity';
import {
  toRecordSnapshot,
  type BatchPersistenceResult,
  type EstimateStorageFn,
  type PersistRecordBatchOptions,
  type PersistRecordInput,
  type PersistenceResult,
  type PrefetchLookupOptions,
  type PrefetchLookupResult,
  type RecordPersistencePort,
  type StorageStatistics,
} from '../contracts/repositories';
import { DEFAULT_BATCH_CHUNK_SIZE } from '../database/database-config';
import type { FinancialCollectorDatabase } from '../database/database';
import type {
  OutboxEventEntity,
  RecordEntity,
  RecordIdentityEntity,
  RecordVersionEntity,
} from '../entities/entities';
import {
  PersistenceError,
  createPersistenceError,
  mapToPersistenceError,
} from '../errors/persistence-error';
import { toCheckpointEntity } from '../repositories/checkpoint-repository';
import { DexieFinancialRecordRepository } from '../repositories/record-repository';
import { DexieRecordIdentityRepository } from '../repositories/identity-repository';
import { DexieRecordVersionRepository } from '../repositories/version-repository';
import { DexieCheckpointRepository } from '../repositories/checkpoint-repository';

interface PreparedPersistRecord {
  readonly input: PersistRecordInput;
  readonly identity: ResolvedRecordIdentity;
  readonly contentHash: string;
}

const isIncomingStale = (
  current: RecordEntity,
  incoming: PersistRecordInput,
): boolean => {
  if (
    current.sourceUpdatedAt === null ||
    incoming.sourceUpdatedAt === null
  ) {
    return false;
  }
  return Date.parse(incoming.sourceUpdatedAt) < Date.parse(current.sourceUpdatedAt);
};

const pickLatestCollectedAt = (first: string, second: string): string =>
  Date.parse(second) > Date.parse(first) ? second : first;

const defaultEstimateStorage: EstimateStorageFn = async () => {
  const storage = globalThis.navigator?.storage;
  if (!storage || typeof storage.estimate !== 'function') {
    return {
      usageBytes: null,
      quotaBytes: null,
      supported: false,
    };
  }
  try {
    const estimate = await storage.estimate();
    return {
      usageBytes: typeof estimate.usage === 'number' ? estimate.usage : null,
      quotaBytes: typeof estimate.quota === 'number' ? estimate.quota : null,
      supported: true,
    };
  } catch {
    return {
      usageBytes: null,
      quotaBytes: null,
      supported: false,
    };
  }
};

export interface RecordPersistenceServiceDependencies {
  readonly db: FinancialCollectorDatabase;
  readonly hashService: HashService;
  readonly now?: () => string;
  readonly estimateStorage?: EstimateStorageFn;
  readonly onCommittedChange?: () => void;
}

export class RecordPersistenceService implements RecordPersistencePort {
  private readonly db: FinancialCollectorDatabase;
  private readonly hashService: HashService;
  private readonly now: () => string;
  private readonly estimateStorage: EstimateStorageFn;
  private readonly onCommittedChange: (() => void) | undefined;
  private readonly recordRepo: DexieFinancialRecordRepository;
  private readonly identityRepo: DexieRecordIdentityRepository;
  private readonly versionRepo: DexieRecordVersionRepository;
  private readonly checkpointRepo: DexieCheckpointRepository;

  constructor(deps: RecordPersistenceServiceDependencies) {
    this.db = deps.db;
    this.hashService = deps.hashService;
    this.now = deps.now ?? (() => new Date().toISOString());
    this.estimateStorage = deps.estimateStorage ?? defaultEstimateStorage;
    this.onCommittedChange = deps.onCommittedChange;
    this.recordRepo = new DexieFinancialRecordRepository(deps.db);
    this.identityRepo = new DexieRecordIdentityRepository(deps.db);
    this.versionRepo = new DexieRecordVersionRepository(deps.db);
    this.checkpointRepo = new DexieCheckpointRepository(deps.db, this.now);
  }

  private async prepareRecord(
    input: PersistRecordInput,
  ): Promise<PreparedPersistRecord> {
    const identity = await resolveRecordIdentity(
      {
        sourceId: input.sourceId,
        contentType: input.type,
        identityScope: input.identityScope,
        externalId: input.externalId,
        canonicalUrl: input.canonicalUrl,
        ...(input.sourceStableKey !== undefined
          ? { sourceStableKey: input.sourceStableKey }
          : {}),
        ...(input.urlPolicy !== undefined
          ? { urlPolicy: input.urlPolicy }
          : {}),
      },
      this.hashService,
    );

    const contentHash = await computeContentHash(
      {
        type: input.type,
        title: input.title,
        content: input.content,
        author: input.author,
        publishedAt: input.publishedAt,
        parentId: input.parentId,
        ...(input.stableContentMetadata !== undefined
          ? { stableContentMetadata: input.stableContentMetadata }
          : {}),
      },
      this.hashService,
    );

    const previewRecord = financialRecordSchema.safeParse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: identity.primaryRecordId,
      sourceId: input.sourceId,
      externalId: input.externalId,
      type: input.type,
      title: input.title,
      content: input.content,
      canonicalUrl: input.canonicalUrl,
      author: input.author,
      parentId: input.parentId,
      publishedAt: input.publishedAt,
      sourceUpdatedAt: input.sourceUpdatedAt,
      firstCollectedAt: input.collectedAt,
      lastCollectedAt: input.collectedAt,
      contentHash,
      version: 1,
      metadata: input.metadata,
    });

    if (!previewRecord.success) {
      throw new PersistenceError(
        createValidationError(
          'Invalid financial record payload.',
          previewRecord.error,
          input.sourceId,
        ),
      );
    }

    return {
      input,
      identity,
      contentHash,
    };
  }

  private async applyPreparedInTransaction(
    prepared: PreparedPersistRecord,
  ): Promise<PersistenceResult> {
    const { input, identity, contentHash } = prepared;
    const identityKeys = identity.aliases.map((alias) => alias.identityKey);
    const existingIdentities =
      await this.db.recordIdentities.bulkGet(identityKeys);

    const matchedRecordIds = new Set<string>();
    const existingKeySet = new Set<string>();
    for (const row of existingIdentities) {
      if (row) {
        matchedRecordIds.add(row.recordId);
        existingKeySet.add(row.identityKey);
      }
    }

    if (matchedRecordIds.size > 1) {
      throw createPersistenceError(
        'IDENTITY_CONFLICT',
        'IDENTITY_ERROR',
        'Multiple distinct records matched incoming identity aliases.',
        { sourceId: input.sourceId },
      );
    }

    const existingRecordId = matchedRecordIds.values().next().value;

    const registerMissingAliases = async (recordId: string): Promise<void> => {
      const missing: RecordIdentityEntity[] = [];
      for (const alias of identity.aliases) {
        if (!existingKeySet.has(alias.identityKey)) {
          missing.push({
            identityKey: alias.identityKey,
            recordId,
            sourceId: alias.sourceId,
            contentType: alias.contentType,
            identityScope: alias.identityScope,
            identityKind: alias.identityKind,
            identityValue: alias.identityValue,
            createdAt: input.collectedAt,
          });
        }
      }
      if (missing.length > 0) {
        await this.db.recordIdentities.bulkAdd(missing);
      }
    };

    if (existingRecordId === undefined) {
      const entity: RecordEntity = {
        schemaVersion: RECORD_SCHEMA_VERSION,
        id: identity.primaryRecordId,
        sourceId: input.sourceId,
        externalId: input.externalId,
        identityScope: input.identityScope,
        type: input.type,
        title: input.title,
        content: input.content,
        canonicalUrl: input.canonicalUrl,
        author: input.author,
        parentId: input.parentId,
        publishedAt: input.publishedAt,
        sourceUpdatedAt: input.sourceUpdatedAt,
        firstCollectedAt: input.collectedAt,
        lastCollectedAt: input.collectedAt,
        contentHash,
        version: 1,
        metadata: input.metadata,
      };
      const snapshot = toRecordSnapshot(entity);
      const versionSnapshot: RecordVersionEntity = {
        recordId: entity.id,
        version: 1,
        contentHash,
        snapshot,
        recordedAt: input.collectedAt,
      };
      const event = createCollectionEvent({
        eventType: 'record.created',
        recordId: entity.id,
        recordVersion: 1,
        occurredAt: input.collectedAt,
        payload: snapshot,
      });
      const outboxEntity: OutboxEventEntity = {
        eventId: event.eventId,
        schemaVersion: event.schemaVersion,
        eventType: event.eventType,
        recordId: event.recordId,
        recordVersion: event.recordVersion,
        sourceId: entity.sourceId,
        contentType: entity.type,
        occurredAt: event.occurredAt,
        payload: event.payload,
      };
      await this.db.records.add(entity);
      await registerMissingAliases(entity.id);
      await this.db.recordVersions.add(versionSnapshot);
      await this.db.outbox.add(outboxEntity);

      return {
        action: 'inserted',
        recordId: entity.id,
        version: 1,
        contentHash,
      };
    }

    const current = await this.db.records.get(existingRecordId);
    if (!current) {
      throw createPersistenceError(
        'RECORD_NOT_FOUND',
        'STORAGE_ERROR',
        `Identity references missing record "${existingRecordId}".`,
        { sourceId: input.sourceId },
      );
    }

    await registerMissingAliases(current.id);

    if (isIncomingStale(current, input)) {
      return {
        action: 'unchanged',
        recordId: current.id,
        version: current.version,
        contentHash: current.contentHash,
      };
    }

    const nextLastCollectedAt = pickLatestCollectedAt(
      current.lastCollectedAt,
      input.collectedAt,
    );

    if (current.contentHash === contentHash) {
      if (nextLastCollectedAt !== current.lastCollectedAt) {
        await this.db.records.update(current.id, {
          lastCollectedAt: nextLastCollectedAt,
        });
      }
      return {
        action: 'unchanged',
        recordId: current.id,
        version: current.version,
        contentHash: current.contentHash,
      };
    }

    const nextVersion = current.version + 1;
    const updatedEntity: RecordEntity = {
      ...current,
      externalId: input.externalId ?? current.externalId,
      title: input.title,
      content: input.content,
      canonicalUrl: input.canonicalUrl ?? current.canonicalUrl,
      author: input.author,
      parentId: input.parentId,
      publishedAt: input.publishedAt,
      sourceUpdatedAt: input.sourceUpdatedAt ?? current.sourceUpdatedAt,
      lastCollectedAt: nextLastCollectedAt,
      contentHash,
      version: nextVersion,
      metadata: input.metadata,
    };

    const updatedSnapshot = toRecordSnapshot(updatedEntity);
    const nextSnapshot: RecordVersionEntity = {
      recordId: updatedEntity.id,
      version: nextVersion,
      contentHash,
      snapshot: updatedSnapshot,
      recordedAt: input.collectedAt,
    };
    const updateEvent = createCollectionEvent({
      eventType: 'record.updated',
      recordId: updatedEntity.id,
      recordVersion: nextVersion,
      occurredAt: input.collectedAt,
      payload: updatedSnapshot,
    });
    const updateOutboxEntity: OutboxEventEntity = {
      eventId: updateEvent.eventId,
      schemaVersion: updateEvent.schemaVersion,
      eventType: updateEvent.eventType,
      recordId: updateEvent.recordId,
      recordVersion: updateEvent.recordVersion,
      sourceId: updatedEntity.sourceId,
      contentType: updatedEntity.type,
      occurredAt: updateEvent.occurredAt,
      payload: updateEvent.payload,
    };

    await this.db.records.put(updatedEntity);
    await this.db.recordVersions.add(nextSnapshot);
    await this.db.outbox.add(updateOutboxEntity);

    return {
      action: 'updated',
      recordId: updatedEntity.id,
      version: nextVersion,
      contentHash,
    };
  }

  private reportCommittedChange(changed: boolean): void {
    if (!changed || !this.onCommittedChange) return;
    try { this.onCommittedChange(); } catch { return; }
  }

  async persist(input: PersistRecordInput): Promise<PersistenceResult> {
    try {
      const prepared = await this.prepareRecord(input);
      const committed = await this.db.transaction(
        'rw',
        [
          this.db.records,
          this.db.recordIdentities,
          this.db.recordVersions,
          this.db.outbox,
          this.db.settings,
        ],
        async () => {
          if (
            input.authorizationCheck &&
            !(await input.authorizationCheck())
          ) {
            throw createPersistenceError(
              'AUTHORIZATION_REVOKED',
              'PERMISSION_DENIED',
              'Social collection authorization was revoked before commit.',
              { sourceId: input.sourceId, retryable: false },
            );
          }
          return this.applyPreparedInTransaction(prepared);
        },
      );
      this.reportCommittedChange(committed.action !== 'unchanged');
      return committed;
    } catch (error) {
      throw mapToPersistenceError(
        error,
        'DATABASE_TRANSACTION_FAILED',
        'Failed to persist record.',
        input.sourceId,
      );
    }
  }

  async persistBatch(
    inputs: readonly PersistRecordInput[],
    options: PersistRecordBatchOptions = {},
  ): Promise<BatchPersistenceResult> {
    const chunkSize = Math.max(1, options.chunkSize ?? DEFAULT_BATCH_CHUNK_SIZE);
    const atomic = options.atomic ?? false;

    const preparedItems: PreparedPersistRecord[] = [];
    const errors: PersistenceError['details'][] = [];

    for (const input of inputs) {
      try {
        preparedItems.push(await this.prepareRecord(input));
      } catch (error) {
        const mapped = mapToPersistenceError(
          error,
          'INVALID_RECORD',
          'Failed to prepare record for persistence.',
          input.sourceId,
        );
        if (atomic) {
          throw mapped;
        }
        errors.push(mapped.details);
      }
    }

    const results: PersistenceResult[] = [];
    let inserted = 0;
    let unchanged = 0;
    let updated = 0;

    const recordCounts = (result: PersistenceResult): void => {
      results.push(result);
      if (result.action === 'inserted') {
        inserted += 1;
      } else if (result.action === 'unchanged') {
        unchanged += 1;
      } else {
        updated += 1;
      }
    };

    if (atomic) {
      try {
        const atomicResults = await this.db.transaction(
          'rw',
          [
            this.db.records,
            this.db.recordIdentities,
            this.db.recordVersions,
            this.db.outbox,
          ],
          async () => {
            const committed: PersistenceResult[] = [];
            for (const prepared of preparedItems) {
              committed.push(await this.applyPreparedInTransaction(prepared));
            }
            return committed;
          },
        );
        for (const result of atomicResults) {
          recordCounts(result);
        }
      } catch (error) {
        throw mapToPersistenceError(
          error,
          'DATABASE_TRANSACTION_FAILED',
          'Atomic batch persistence failed.',
        );
      }
    } else {
      for (let index = 0; index < preparedItems.length; index += chunkSize) {
        const chunk = preparedItems.slice(index, index + chunkSize);
        try {
          const chunkResults = await this.db.transaction(
            'rw',
            [
              this.db.records,
              this.db.recordIdentities,
              this.db.recordVersions,
              this.db.outbox,
            ],
            async () => {
              const committed: PersistenceResult[] = [];
              for (const prepared of chunk) {
                committed.push(await this.applyPreparedInTransaction(prepared));
              }
              return committed;
            },
          );
          for (const result of chunkResults) {
            recordCounts(result);
          }
        } catch (error) {
          const mapped = mapToPersistenceError(
            error,
            'DATABASE_TRANSACTION_FAILED',
            'Batch chunk transaction failed.',
          );
          for (let count = 0; count < chunk.length; count += 1) {
            errors.push(mapped.details);
          }
        }
      }
    }

    this.reportCommittedChange(inserted + updated > 0);
    return {
      total: inputs.length,
      inserted,
      unchanged,
      updated,
      failed: errors.length,
      results,
      errors,
    };
  }

  async persistWithCheckpoint(
    inputs: readonly PersistRecordInput[],
    checkpoint: CollectionCheckpoint,
    ownershipGuard?: {
      readonly ownerId: string;
      readonly generation: number;
    },
  ): Promise<BatchPersistenceResult> {
    try {
      const preparedItems: PreparedPersistRecord[] = [];
      for (const input of inputs) {
        preparedItems.push(await this.prepareRecord(input));
      }
      const checkpointEntity = toCheckpointEntity(checkpoint, this.now());

      const committed = await this.db.transaction(
        'rw',
        [
          this.db.records,
          this.db.recordIdentities,
          this.db.recordVersions,
          this.db.outbox,
          this.db.checkpoints,
          this.db.sourceStates,
        ],
        async () => {
          if (ownershipGuard) {
            const state = await this.db.sourceStates.get([
              checkpoint.sourceId,
              checkpoint.scopeId,
            ]);
            if (
              !state ||
              state.leaseOwnerId !== ownershipGuard.ownerId ||
              state.leaseGeneration !== ownershipGuard.generation
            ) {
              throw createPersistenceError(
                'STALE_LEASE_OWNERSHIP',
                'STORAGE_ERROR',
                'Job lost execution ownership before committing checkpoint.',
                { sourceId: checkpoint.sourceId },
              );
            }
          }
          const results: PersistenceResult[] = [];
          for (const prepared of preparedItems) {
            results.push(await this.applyPreparedInTransaction(prepared));
          }
          await this.db.checkpoints.put(checkpointEntity);
          return results;
        },
      );

      let inserted = 0;
      let unchanged = 0;
      let updated = 0;
      for (const result of committed) {
        if (result.action === 'inserted') {
          inserted += 1;
        } else if (result.action === 'unchanged') {
          unchanged += 1;
        } else {
          updated += 1;
        }
      }

      this.reportCommittedChange(inserted + updated > 0);
      return {
        total: inputs.length,
        inserted,
        unchanged,
        updated,
        failed: 0,
        results: committed,
        errors: [],
      };
    } catch (error) {
      throw mapToPersistenceError(
        error,
        'DATABASE_TRANSACTION_FAILED',
        'Failed to persist records with checkpoint.',
        checkpoint.sourceId,
      );
    }
  }

  async lookupPrefetchStatus(
    reference: SourceItemReference,
    options: PrefetchLookupOptions = {},
  ): Promise<PrefetchLookupResult> {
    const identity = await resolveRecordIdentity(
      {
        sourceId: reference.sourceId,
        contentType: reference.type,
        identityScope: options.identityScope ?? null,
        externalId: reference.externalId,
        canonicalUrl: reference.canonicalUrl,
        ...(options.urlPolicy !== undefined
          ? { urlPolicy: options.urlPolicy }
          : {}),
      },
      this.hashService,
    );

    const aliasRows = await this.identityRepo.getByKeys(
      identity.aliases.map((alias) => alias.identityKey),
    );
    const recordIds = new Set(aliasRows.map((row) => row.recordId));

    if (recordIds.size === 0) {
      return {
        status: 'unknown',
        recordId: null,
        currentVersion: null,
      };
    }

    if (recordIds.size > 1) {
      return {
        status: 'identity-conflict',
        recordId: null,
        currentVersion: null,
      };
    }

    const recordId = recordIds.values().next().value;
    if (!recordId) {
      return {
        status: 'unknown',
        recordId: null,
        currentVersion: null,
      };
    }

    const record = await this.recordRepo.getById(recordId);
    if (!record) {
      return {
        status: 'unknown',
        recordId: null,
        currentVersion: null,
      };
    }

    const hasNewerTimestamp =
      reference.sourceUpdatedAt !== null &&
      (record.sourceUpdatedAt === null ||
        Date.parse(reference.sourceUpdatedAt) >
          Date.parse(record.sourceUpdatedAt));

    return {
      status: hasNewerTimestamp ? 'potentially-updated' : 'known',
      recordId: record.id,
      currentVersion: record.version,
      ...(options.includeCurrentRecord ? {currentRecord:toRecordSnapshot(record)} : {}),
    };
  }

  async getStatistics(): Promise<StorageStatistics> {
    const [
      totalRecords,
      totalIdentities,
      totalVersions,
      totalCheckpoints,
      recordsBySource,
      verifiedRecordsBySource,
      quarantineCount,
      estimate,
    ] = await Promise.all([
      this.recordRepo.count(),
      this.identityRepo.count(),
      this.versionRepo.count(),
      this.checkpointRepo.count(),
      this.recordRepo.countBySource(),
      this.recordRepo.countBySource(true),
      this.db.socialQuarantine.count(),
      this.estimateStorage(),
    ]);

    return {
      totalRecords,
      totalIdentities,
      totalVersions,
      totalCheckpoints,
      recordsBySource,
      verifiedRecordsBySource,
      heldSocialCount: Math.max(0, totalRecords - Object.values(verifiedRecordsBySource).reduce((sum, count) => sum + count, 0)),
      quarantineCount,
      estimate,
      checkedAt: this.now(),
    };
  }
}
