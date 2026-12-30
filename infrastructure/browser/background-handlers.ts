import { financialRecordSchema } from '@/core/contracts';
import type { AuditOptions, AuditReport } from '@/audit/audit-contracts';
import { createStructuredError, createValidationError } from '@/core/errors';
import type { FireAntAuthProvider } from '@/collectors/adapters/fireant';
import { buildMockScenarioRecords } from '@/collectors/adapters/mock';
import type { CollectionLifecycleManager } from '@/collectors/orchestrator';
import { SourceRegistry, SourceRegistryError } from '@/collectors/registry';
import type { DeliveryDispatcher } from '@/delivery/dispatcher';
import {
  DATABASE_NAME,
  DATABASE_SCHEMA_VERSION,
  PersistenceError,
  mapToPersistenceError,
  toRecordSnapshot,
  type DexieOutboxRepository,
  type FinancialRecordRepository,
  type PersistRecordInput,
  type RecordPersistencePort,
  type RecordVersionRepository,
} from '@/persistence';
import {
  APP_COLLECTION_MODE,
  APP_ENVIRONMENT,
  APP_NAME,
  APP_VERSION,
  MOCK_DEFAULT_SCOPE_ID,
  MOCK_SOURCE_ID,
} from '@/shared/constants/app';
import {
  createErrorResponse,
  createSuccessResponse,
  isTrustedExtensionSender,
  runtimeMessageSchema,
  type BackfillOutboxData,
  type CollectionEngineStatusData,
  type CollectionRunsData,
  type DeliveryOverviewData,
  type ExportOperationData,
  type FireAntAuthStatusData,
  type GetRecordData,
  type ListRecordVersionsData,
  type ListRecordsData,
  type ListSourcesData,
  type MessageResponse,
  type MessageSenderInfo,
  type MockCollectionData,
  type StorageStatisticsData,
  type StorageStatusData,
  type SystemStatusData,
} from '../messaging';

export type AnyMessageResponse = MessageResponse<
  | SystemStatusData
  | ListSourcesData
  | MockCollectionData
  | StorageStatusData
  | StorageStatisticsData
  | ListRecordsData
  | GetRecordData
  | ListRecordVersionsData
  | CollectionEngineStatusData
  | CollectionRunsData
  | DeliveryOverviewData
  | ExportOperationData
  | BackfillOutboxData
  | FireAntAuthStatusData
  | AuditReport
>;

export interface DeliveryHandlerDependencies {
  readonly dispatcher: DeliveryDispatcher;
  readonly outboxRepository: DexieOutboxRepository;
}

export interface PersistenceHandlerDependencies {
  readonly databaseName?: string;
  readonly schemaVersion?: number;
  readonly ensureReady: () => Promise<void>;
  readonly service: RecordPersistencePort;
  readonly recordRepository: FinancialRecordRepository;
  readonly versionRepository: RecordVersionRepository;
}

export interface MessageRouterDependencies {
  readonly registry: SourceRegistry;
  readonly extensionId: string | undefined;
  readonly persistence?: PersistenceHandlerDependencies;
  readonly lifecycle?: CollectionLifecycleManager;
  readonly delivery?: DeliveryHandlerDependencies;
  readonly fireAntAuth?: FireAntAuthProvider;
  readonly audit?: {run(options?:AuditOptions):Promise<AuditReport>};
  readonly now?: () => string;
}

export const createMessageRouter = (deps: MessageRouterDependencies) => {
  const getNow = deps.now ?? (() => new Date().toISOString());

  const requirePersistence = async (): Promise<PersistenceHandlerDependencies> => {
    if (!deps.persistence) {
      throw new PersistenceError(
        createStructuredError({
          code: 'DATABASE_INITIALIZATION_FAILED',
          category: 'STORAGE_ERROR',
          message: 'Persistent storage is not configured.',
          retryable: false,
        }),
      );
    }
    await deps.persistence.ensureReady();
    return deps.persistence;
  };

  const requireLifecycle = async (): Promise<CollectionLifecycleManager> => {
    await requirePersistence();
    if (!deps.lifecycle) {
      throw new PersistenceError(
        createStructuredError({
          code: 'LIFECYCLE_NOT_CONFIGURED',
          category: 'INTERNAL_ERROR',
          message: 'Collection lifecycle manager is not configured.',
          retryable: false,
        }),
      );
    }
    return deps.lifecycle;
  };

  const requireDelivery = async (): Promise<DeliveryHandlerDependencies> => {
    await requirePersistence();
    if (!deps.delivery) {
      throw new PersistenceError(
        createStructuredError({
          code: 'DELIVERY_NOT_CONFIGURED',
          category: 'INTERNAL_ERROR',
          message: 'Delivery dispatcher is not configured.',
          retryable: false,
        }),
      );
    }
    return deps.delivery;
  };

  return async (
    rawMessage: unknown,
    sender: MessageSenderInfo,
  ): Promise<AnyMessageResponse> => {
    if (!isTrustedExtensionSender(sender, deps.extensionId)) {
      return createErrorResponse(
        createStructuredError({
          code: 'UNAUTHORIZED_SENDER',
          category: 'PERMISSION_DENIED',
          message: 'Untrusted message sender rejected.',
          retryable: false,
        }),
      );
    }

    const parsedMessage = runtimeMessageSchema.safeParse(rawMessage);
    if (!parsedMessage.success) {
      return createErrorResponse(
        createValidationError('Invalid runtime message.', parsedMessage.error),
      );
    }

    const message = parsedMessage.data;

    try {
      switch (message.type) {
        case 'system.get_status': {
          const data: SystemStatusData = {
            name: APP_NAME,
            version: APP_VERSION,
            environment: APP_ENVIRONMENT,
            collectionMode: APP_COLLECTION_MODE,
            status: 'idle',
            registeredSourceCount: deps.registry.list().length,
            checkedAt: getNow(),
          };
          return createSuccessResponse(data);
        }

        case 'sources.list': {
          const sources = await deps.registry.listDescriptors();
          const data: ListSourcesData = { sources: [...sources] };
          return createSuccessResponse(data);
        }

        case 'storage.get_status': {
          const storageAvailable =
            typeof globalThis.indexedDB !== 'undefined';
          const databaseName = deps.persistence?.databaseName ?? DATABASE_NAME;
          const schemaVersion =
            deps.persistence?.schemaVersion ?? DATABASE_SCHEMA_VERSION;
          if (!deps.persistence) {
            const data: StorageStatusData = {
              ready: false,
              databaseName,
              schemaVersion,
              storageAvailable,
              error: createStructuredError({
                code: 'DATABASE_INITIALIZATION_FAILED',
                category: 'STORAGE_ERROR',
                message: 'Persistent storage is not configured.',
                retryable: false,
              }),
            };
            return createSuccessResponse(data);
          }
          try {
            await deps.persistence.ensureReady();
            const data: StorageStatusData = {
              ready: true,
              databaseName,
              schemaVersion,
              storageAvailable,
              error: null,
            };
            return createSuccessResponse(data);
          } catch (error) {
            const mapped = mapToPersistenceError(
              error,
              'DATABASE_INITIALIZATION_FAILED',
              'Failed to initialize IndexedDB database.',
            );
            const data: StorageStatusData = {
              ready: false,
              databaseName,
              schemaVersion,
              storageAvailable,
              error: mapped.details,
            };
            return createSuccessResponse(data);
          }
        }

        case 'storage.get_statistics': {
          const persistence = await requirePersistence();
          const stats = await persistence.service.getStatistics();
          const data: StorageStatisticsData = {
            totalRecords: stats.totalRecords,
            totalIdentities: stats.totalIdentities,
            totalVersions: stats.totalVersions,
            totalCheckpoints: stats.totalCheckpoints,
            recordsBySource: stats.recordsBySource,
            verifiedRecordsBySource: stats.verifiedRecordsBySource,
            heldSocialCount: stats.heldSocialCount,
            quarantineCount: stats.quarantineCount,
            estimate: stats.estimate,
            checkedAt: stats.checkedAt,
          };
          return createSuccessResponse(data);
        }

        case 'audit.run': {
          await requirePersistence();
          if(!deps.audit)return createErrorResponse(createStructuredError({code:'AUDIT_NOT_CONFIGURED',category:'INTERNAL_ERROR',message:'Read-only audit is not configured.',retryable:false}));
          return createSuccessResponse(await deps.audit.run(message.payload));
        }

        case 'records.list': {
          const persistence = await requirePersistence();
          const page = await persistence.recordRepository.query({
            ...(message.payload?.offset !== undefined
              ? { offset: message.payload.offset }
              : {}),
            ...(message.payload?.limit !== undefined
              ? { limit: message.payload.limit }
              : {}),
            ...(message.payload?.sourceId !== undefined
              ? { sourceId: message.payload.sourceId }
              : {}),
            ...(message.payload?.contentType !== undefined
              ? { type: message.payload.contentType }
              : {}),
            ...(message.payload?.order !== undefined
              ? { order: message.payload.order }
              : {}),
            ...(message.payload?.verifiedOnly !== undefined
              ? { verifiedOnly: message.payload.verifiedOnly }
              : {}),
            ...(message.payload?.excludeMock !== undefined
              ? { excludeMock: message.payload.excludeMock }
              : {}),
            ...(message.payload?.relatedRoot !== undefined
              ? { relatedRoot: message.payload.relatedRoot }
              : {}),
            ...(message.payload?.containerId !== undefined
              ? { containerId: message.payload.containerId }
              : {}),
          });
          const data: ListRecordsData = {
            items: page.items.map(toRecordSnapshot),
            total: page.total,
            offset: page.offset,
            limit: page.limit,
            hasMore: page.hasMore,
          };
          return createSuccessResponse(data);
        }

        case 'records.get': {
          const persistence = await requirePersistence();
          const entity = await persistence.recordRepository.getById(
            message.payload.recordId,
          );
          const data: GetRecordData = {
            record: entity ? toRecordSnapshot(entity) : null,
          };
          return createSuccessResponse(data);
        }

        case 'records.list_versions': {
          const persistence = await requirePersistence();
          const versions = await persistence.versionRepository.listByRecordId(
            message.payload.recordId,
          );
          const data: ListRecordVersionsData = {
            recordId: message.payload.recordId,
            versions: versions.map((item) => ({
              recordId: item.recordId,
              version: item.version,
              contentHash: item.contentHash,
              recordedAt: item.recordedAt,
              snapshot: item.snapshot,
            })),
          };
          return createSuccessResponse(data);
        }

        case 'collection.start': {
          const lifecycle = await requireLifecycle();
          const result = await lifecycle.start();
          const data: CollectionEngineStatusData = {
            ...result.status,
            sources: [...result.status.sources],
          };
          return createSuccessResponse(data);
        }

        case 'collection.stop': {
          const lifecycle = await requireLifecycle();
          const result = await lifecycle.stop();
          const data: CollectionEngineStatusData = {
            ...result.status,
            sources: [...result.status.sources],
          };
          return createSuccessResponse(data);
        }

        case 'collection.pause': {
          const lifecycle = await requireLifecycle();
          const result = await lifecycle.pause();
          const data: CollectionEngineStatusData = {
            ...result.status,
            sources: [...result.status.sources],
          };
          return createSuccessResponse(data);
        }

        case 'collection.resume': {
          const lifecycle = await requireLifecycle();
          const result = await lifecycle.resume();
          const data: CollectionEngineStatusData = {
            ...result.status,
            sources: [...result.status.sources],
          };
          return createSuccessResponse(data);
        }

        case 'collection.run_now': {
          const lifecycle = await requireLifecycle();
          const result = await lifecycle.runNow(message.payload?.sourceId);
          const data: CollectionEngineStatusData = {
            ...result.status,
            sources: [...result.status.sources],
          };
          return createSuccessResponse(data);
        }

        case 'collection.get_status': {
          const lifecycle = await requireLifecycle();
          const status = await lifecycle.getStatus();
          const data: CollectionEngineStatusData = {
            ...status,
            sources: [...status.sources],
          };
          return createSuccessResponse(data);
        }

        case 'collection.get_runs': {
          const lifecycle = await requireLifecycle();
          const runs = await lifecycle.listRecentRuns(message.payload?.limit);
          const data: CollectionRunsData = {
            runs: [...runs],
          };
          return createSuccessResponse(data);
        }

        case 'sources.update_config': {
          const lifecycle = await requireLifecycle();
          const status = await lifecycle.setSourceEnabled(
            message.payload.sourceId,
            message.payload.enabled,
          );
          const data: CollectionEngineStatusData = {
            ...status,
            sources: [...status.sources],
          };
          return createSuccessResponse(data);
        }

        case 'delivery.get_overview': {
          const delivery = await requireDelivery();
          const overview = await delivery.dispatcher.getOverview();
          const data: DeliveryOverviewData = {
            sinkId: overview.sinkId,
            totalRecords: overview.totalRecords,
            totalEvents: overview.totalEvents,
            pendingCount: overview.pendingCount,
            processingCount: overview.processingCount,
            deliveredCount: overview.deliveredCount,
            failedCount: overview.failedCount,
            lastExportAt: overview.lastExportAt,
            recentBatches: overview.recentBatches.map((batch) => ({
              batchId: batch.batchId,
              sinkId: batch.sinkId,
              format: batch.format,
              mode: batch.mode,
              status: batch.status,
              recordCount: batch.recordCount,
              downloadId: batch.downloadId,
              filename: batch.filename,
              error: batch.error,
              createdAt: batch.createdAt,
              completedAt: batch.completedAt,
            })),
          };
          return createSuccessResponse(data);
        }

        case 'delivery.export_now': {
          const delivery = await requireDelivery();
          const filter = {
            ...(message.payload.sourceId !== undefined
              ? { sourceId: message.payload.sourceId }
              : {}),
            ...(message.payload.contentType !== undefined
              ? { contentType: message.payload.contentType }
              : {}),
            ...(message.payload.fromDate !== undefined
              ? { fromDate: message.payload.fromDate }
              : {}),
            ...(message.payload.toDate !== undefined
              ? { toDate: message.payload.toDate }
              : {}),
          };
          const outcome =
            message.payload.mode === 'snapshot'
              ? await delivery.dispatcher.exportSnapshot({
                  format: message.payload.format,
                  filter,
                })
              : message.payload.mode === 'replay'
                ? await delivery.dispatcher.replayEvents({
                    format: message.payload.format,
                    filter,
                  })
                : await delivery.dispatcher.exportIncremental({
                    format: message.payload.format,
                    filter,
                  });

          const data: ExportOperationData = {
            exportedCount: outcome.exportedCount,
            batch: outcome.batch
              ? {
                  batchId: outcome.batch.batchId,
                  sinkId: outcome.batch.sinkId,
                  format: outcome.batch.format,
                  mode: outcome.batch.mode,
                  status: outcome.batch.status,
                  recordCount: outcome.batch.recordCount,
                  downloadId: outcome.batch.downloadId,
                  filename: outcome.batch.filename,
                  error: outcome.batch.error,
                  createdAt: outcome.batch.createdAt,
                  completedAt: outcome.batch.completedAt,
                }
              : null,
            error: outcome.error,
          };
          return createSuccessResponse(data);
        }

        case 'delivery.retry_failed': {
          const delivery = await requireDelivery();
          const outcome = await delivery.dispatcher.exportIncremental({
            format: message.payload.format,
            onlyFailed: true,
          });
          const data: ExportOperationData = {
            exportedCount: outcome.exportedCount,
            batch: outcome.batch
              ? {
                  batchId: outcome.batch.batchId,
                  sinkId: outcome.batch.sinkId,
                  format: outcome.batch.format,
                  mode: outcome.batch.mode,
                  status: outcome.batch.status,
                  recordCount: outcome.batch.recordCount,
                  downloadId: outcome.batch.downloadId,
                  filename: outcome.batch.filename,
                  error: outcome.batch.error,
                  createdAt: outcome.batch.createdAt,
                  completedAt: outcome.batch.completedAt,
                }
              : null,
            error: outcome.error,
          };
          return createSuccessResponse(data);
        }

        case 'delivery.backfill_outbox': {
          const delivery = await requireDelivery();
          const result = await delivery.outboxRepository.backfillFromVersions();
          const data: BackfillOutboxData = result;
          return createSuccessResponse(data);
        }

        case 'fireant.auth.get_status': {
          if (!deps.fireAntAuth) {
            return createErrorResponse(
              createStructuredError({
                code: 'FIREANT_AUTH_NOT_CONFIGURED',
                category: 'INTERNAL_ERROR',
                message: 'FireAnt authentication provider is not configured.',
                sourceId: 'fireant',
                retryable: false,
              }),
            );
          }
          const snapshot = await deps.fireAntAuth.getStatusSnapshot();
          const data: FireAntAuthStatusData = {
            ...snapshot,
            availableCapabilities: [...snapshot.availableCapabilities],
          };
          return createSuccessResponse(data);
        }

        case 'fireant.auth.connect': {
          if (!deps.fireAntAuth) {
            return createErrorResponse(
              createStructuredError({
                code: 'FIREANT_AUTH_NOT_CONFIGURED',
                category: 'INTERNAL_ERROR',
                message: 'FireAnt authentication provider is not configured.',
                sourceId: 'fireant',
                retryable: false,
              }),
            );
          }
          const snapshot = await deps.fireAntAuth.configure({
            token: message.payload.token,
            ...(message.payload.scheme !== undefined
              ? { scheme: message.payload.scheme }
              : {}),
            ...(message.payload.expiresAt !== undefined
              ? { expiresAt: message.payload.expiresAt }
              : {}),
          });
          if (snapshot.connected && deps.lifecycle) {
            const status = await deps.lifecycle.getStatus();
            if (status.desiredState === 'running') {
              void deps.lifecycle.runNow('fireant');
            }
          }
          const data: FireAntAuthStatusData = {
            ...snapshot,
            availableCapabilities: [...snapshot.availableCapabilities],
          };
          return createSuccessResponse(data);
        }

        case 'fireant.auth.disconnect': {
          if (!deps.fireAntAuth) {
            return createErrorResponse(
              createStructuredError({
                code: 'FIREANT_AUTH_NOT_CONFIGURED',
                category: 'INTERNAL_ERROR',
                message: 'FireAnt authentication provider is not configured.',
                sourceId: 'fireant',
                retryable: false,
              }),
            );
          }
          const snapshot = await deps.fireAntAuth.disconnect();
          const data: FireAntAuthStatusData = {
            ...snapshot,
            availableCapabilities: [...snapshot.availableCapabilities],
          };
          return createSuccessResponse(data);
        }

        case 'collection.mock_run': {
          const scenario = message.payload?.scenario ?? null;
          const shouldPersist = message.payload?.persist ?? false;
          const collectedAt = getNow();

          if (scenario !== null) {
            const scenarioInputs = buildMockScenarioRecords(
              scenario,
              collectedAt,
            );
            if (shouldPersist) {
              const persistence = await requirePersistence();
              const batchResult = await persistence.service.persistBatch(
                scenarioInputs,
                { atomic: true },
              );
              const persistedIds = batchResult.results.map(
                (item) => item.recordId,
              );
              const uniqueIds = Array.from(new Set(persistedIds));
              const entities =
                await persistence.recordRepository.getByIds(uniqueIds);
              const records = entities.map(toRecordSnapshot);
              const data: MockCollectionData = {
                sourceId: MOCK_SOURCE_ID,
                scopeId: MOCK_DEFAULT_SCOPE_ID,
                collectedAt,
                isMock: true,
                scenario,
                count: records.length,
                records,
                persistence: {
                  total: batchResult.total,
                  inserted: batchResult.inserted,
                  unchanged: batchResult.unchanged,
                  updated: batchResult.updated,
                  failed: batchResult.failed,
                  errors: batchResult.errors,
                },
              };
              return createSuccessResponse(data);
            }

            const adapter = deps.registry.resolve(MOCK_SOURCE_ID);
            const fallbackRecords = scenarioInputs.map((item, index) =>
              financialRecordSchema.parse({
                schemaVersion: 1,
                id: `${adapter.id}:${item.type}:scenario:${item.externalId ?? String(index)}`,
                sourceId: item.sourceId,
                externalId: item.externalId,
                type: item.type,
                title: item.title,
                content: item.content,
                canonicalUrl: item.canonicalUrl,
                author: item.author,
                parentId: item.parentId,
                publishedAt: item.publishedAt,
                sourceUpdatedAt: item.sourceUpdatedAt,
                firstCollectedAt: item.collectedAt,
                lastCollectedAt: item.collectedAt,
                contentHash: `mock-preview-${scenario}-${index}`,
                version: scenario === 'updated' && index === 0 ? 2 : 1,
                metadata: item.metadata,
              }),
            );
            const data: MockCollectionData = {
              sourceId: adapter.id,
              scopeId: MOCK_DEFAULT_SCOPE_ID,
              collectedAt,
              isMock: true,
              scenario,
              count: fallbackRecords.length,
              records: fallbackRecords,
              persistence: null,
            };
            return createSuccessResponse(data);
          }

          const adapter = deps.registry.resolve(MOCK_SOURCE_ID);
          const controller = new AbortController();
          const page = await adapter.collect({
            scopeId: MOCK_DEFAULT_SCOPE_ID,
            checkpoint: null,
            cursor: null,
            limit: message.payload?.limit ?? null,
            mode: 'initial',
            signal: controller.signal,
          });
          const records = page.rawRecords.map((rawRecord) =>
            financialRecordSchema.parse(adapter.normalize(rawRecord)),
          );

          if (shouldPersist) {
            const persistence = await requirePersistence();
            const inputs: PersistRecordInput[] = records.map((record) => ({
              sourceId: record.sourceId,
              externalId: record.externalId,
              identityScope: null,
              type: record.type,
              title: record.title,
              content: record.content,
              canonicalUrl: record.canonicalUrl,
              author: record.author,
              parentId: record.parentId,
              publishedAt: record.publishedAt,
              sourceUpdatedAt: record.sourceUpdatedAt,
              collectedAt,
              metadata: record.metadata,
            }));
            const batchResult = await persistence.service.persistBatch(inputs);
            const data: MockCollectionData = {
              sourceId: adapter.id,
              scopeId: MOCK_DEFAULT_SCOPE_ID,
              collectedAt,
              isMock: true,
              scenario: null,
              count: records.length,
              records,
              persistence: {
                total: batchResult.total,
                inserted: batchResult.inserted,
                unchanged: batchResult.unchanged,
                updated: batchResult.updated,
                failed: batchResult.failed,
                errors: batchResult.errors,
              },
            };
            return createSuccessResponse(data);
          }

          const data: MockCollectionData = {
            sourceId: adapter.id,
            scopeId: MOCK_DEFAULT_SCOPE_ID,
            collectedAt,
            isMock: true,
            scenario: null,
            count: records.length,
            records,
            persistence: null,
          };
          return createSuccessResponse(data);
        }
      }
    } catch (error) {
      if (error instanceof SourceRegistryError) {
        return createErrorResponse(error.details);
      }
      if (error instanceof PersistenceError) {
        return createErrorResponse(error.details);
      }
      if (error instanceof DOMException && error.name === 'AbortError') {
        return createErrorResponse(
          createStructuredError({
            code: 'COLLECTION_CANCELLED',
            category: 'CANCELLED',
            message: 'Collection was cancelled.',
            retryable: false,
          }),
        );
      }
      const messageText =
        error instanceof Error
          ? error.message
          : 'Unexpected internal error while handling runtime message.';
      return createErrorResponse(
        createStructuredError({
          code: 'INTERNAL_HANDLER_ERROR',
          category: 'INTERNAL_ERROR',
          message: messageText,
          retryable: false,
        }),
      );
    }
  };
};
