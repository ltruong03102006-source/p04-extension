import { z } from 'zod';
import { relatedRecordRootSchema } from '@/core/contracts/record-relations';
import { auditOptionsSchema } from '@/audit/audit-contracts';
import {
  collectionStatusSchema,
  contentTypeSchema,
  financialRecordSchema,
  sourceIdSchema,
} from '@/core/contracts';
import { structuredErrorSchema, type StructuredError } from '@/core/errors';
import { isoUtcTimestampSchema } from '@/core/validation';
import { sourceDescriptorSchema } from '@/collectors/contracts';

export const mockScenarioParamSchema = z.enum([
  'initial',
  'duplicate',
  'additional',
  'updated',
]);

export type MockScenarioParam = z.infer<typeof mockScenarioParamSchema>;

export const getSystemStatusRequestSchema = z
  .object({
    type: z.literal('system.get_status'),
  })
  .strict();

export const listSourcesRequestSchema = z
  .object({
    type: z.literal('sources.list'),
  })
  .strict();

export const runMockCollectionRequestSchema = z
  .object({
    type: z.literal('collection.mock_run'),
    payload: z
      .object({
        limit: z.number().int().positive().max(100).optional(),
        scenario: mockScenarioParamSchema.optional(),
        persist: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const getStorageStatusRequestSchema = z
  .object({
    type: z.literal('storage.get_status'),
  })
  .strict();

export const getStorageStatisticsRequestSchema = z
  .object({
    type: z.literal('storage.get_statistics'),
  })
  .strict();

export const runExistingDataAuditRequestSchema = z.object({type:z.literal('audit.run'),payload:auditOptionsSchema.optional()}).strict();

export const listRecordsRequestSchema = z
  .object({
    type: z.literal('records.list'),
    payload: z
      .object({
        offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().positive().max(100).optional(),
        sourceId: sourceIdSchema.optional(),
        contentType: contentTypeSchema.optional(),
        order: z.enum(['collected_desc', 'published_desc']).optional(),
        verifiedOnly: z.boolean().optional(),
        excludeMock: z.boolean().optional(),
        relatedRoot: relatedRecordRootSchema.optional(),
        containerId: z.string().min(1).max(128).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const getRecordRequestSchema = z
  .object({
    type: z.literal('records.get'),
    payload: z
      .object({
        recordId: z.string().min(1),
      })
      .strict(),
  })
  .strict();

export const listRecordVersionsRequestSchema = z
  .object({
    type: z.literal('records.list_versions'),
    payload: z
      .object({
        recordId: z.string().min(1),
      })
      .strict(),
  })
  .strict();

export const startCollectionRequestSchema = z
  .object({
    type: z.literal('collection.start'),
  })
  .strict();

export const stopCollectionRequestSchema = z
  .object({
    type: z.literal('collection.stop'),
  })
  .strict();

export const pauseCollectionRequestSchema = z
  .object({
    type: z.literal('collection.pause'),
  })
  .strict();

export const resumeCollectionRequestSchema = z
  .object({
    type: z.literal('collection.resume'),
  })
  .strict();

export const runCollectionNowRequestSchema = z
  .object({
    type: z.literal('collection.run_now'),
    payload: z
      .object({
        sourceId: sourceIdSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const getCollectionStatusRequestSchema = z
  .object({
    type: z.literal('collection.get_status'),
  })
  .strict();

export const getCollectionRunsRequestSchema = z
  .object({
    type: z.literal('collection.get_runs'),
    payload: z
      .object({
        limit: z.number().int().positive().max(100).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const updateSourceConfigRequestSchema = z
  .object({
    type: z.literal('sources.update_config'),
    payload: z
      .object({
        sourceId: sourceIdSchema,
        enabled: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const exportFormatSchema = z.enum(['json', 'jsonl']);
export const exportModeSchema = z.enum(['incremental', 'snapshot', 'replay']);

export const getDeliveryOverviewRequestSchema = z
  .object({
    type: z.literal('delivery.get_overview'),
  })
  .strict();

export const exportNowRequestSchema = z
  .object({
    type: z.literal('delivery.export_now'),
    payload: z
      .object({
        format: exportFormatSchema,
        mode: exportModeSchema,
        sourceId: sourceIdSchema.optional(),
        contentType: contentTypeSchema.optional(),
        fromDate: isoUtcTimestampSchema.optional(),
        toDate: isoUtcTimestampSchema.optional(),
      })
      .strict(),
  })
  .strict();

export const retryFailedDeliveriesRequestSchema = z
  .object({
    type: z.literal('delivery.retry_failed'),
    payload: z
      .object({
        format: exportFormatSchema,
      })
      .strict(),
  })
  .strict();

export const backfillOutboxRequestSchema = z
  .object({
    type: z.literal('delivery.backfill_outbox'),
  })
  .strict();

export const fireAntAuthSchemeMsgSchema = z.enum(['Bearer', 'Custom']);

export const getFireAntAuthStatusRequestSchema = z
  .object({
    type: z.literal('fireant.auth.get_status'),
  })
  .strict();

export const connectFireAntAuthRequestSchema = z
  .object({
    type: z.literal('fireant.auth.connect'),
    payload: z
      .object({
        token: z.string().min(1),
        scheme: fireAntAuthSchemeMsgSchema.optional(),
        expiresAt: isoUtcTimestampSchema.nullable().optional(),
      })
      .strict(),
  })
  .strict();

export const disconnectFireAntAuthRequestSchema = z
  .object({
    type: z.literal('fireant.auth.disconnect'),
  })
  .strict();

export const runtimeMessageSchema = z.discriminatedUnion('type', [
  getSystemStatusRequestSchema,
  listSourcesRequestSchema,
  runMockCollectionRequestSchema,
  getStorageStatusRequestSchema,
  getStorageStatisticsRequestSchema,
  runExistingDataAuditRequestSchema,
  listRecordsRequestSchema,
  getRecordRequestSchema,
  listRecordVersionsRequestSchema,
  startCollectionRequestSchema,
  stopCollectionRequestSchema,
  pauseCollectionRequestSchema,
  resumeCollectionRequestSchema,
  runCollectionNowRequestSchema,
  getCollectionStatusRequestSchema,
  getCollectionRunsRequestSchema,
  updateSourceConfigRequestSchema,
  getDeliveryOverviewRequestSchema,
  exportNowRequestSchema,
  retryFailedDeliveriesRequestSchema,
  backfillOutboxRequestSchema,
  getFireAntAuthStatusRequestSchema,
  connectFireAntAuthRequestSchema,
  disconnectFireAntAuthRequestSchema,
]);

export type RuntimeMessage = z.infer<typeof runtimeMessageSchema>;
export type RuntimeMessageType = RuntimeMessage['type'];

export const systemStatusDataSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
    environment: z.literal('local'),
    collectionMode: z.literal('mock'),
    status: collectionStatusSchema,
    registeredSourceCount: z.number().int().nonnegative(),
    checkedAt: isoUtcTimestampSchema,
  })
  .strict();

export type SystemStatusData = z.infer<typeof systemStatusDataSchema>;

export const listSourcesDataSchema = z
  .object({
    sources: z.array(sourceDescriptorSchema),
  })
  .strict();

export type ListSourcesData = z.infer<typeof listSourcesDataSchema>;

export const persistenceSummaryDataSchema = z
  .object({
    total: z.number().int().nonnegative(),
    inserted: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    errors: z.array(structuredErrorSchema),
  })
  .strict();

export type PersistenceSummaryData = z.infer<
  typeof persistenceSummaryDataSchema
>;

export const mockCollectionDataSchema = z
  .object({
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    collectedAt: isoUtcTimestampSchema,
    isMock: z.literal(true),
    scenario: mockScenarioParamSchema.nullable(),
    count: z.number().int().nonnegative(),
    records: z.array(financialRecordSchema),
    persistence: persistenceSummaryDataSchema.nullable(),
  })
  .strict();

export type MockCollectionData = z.infer<typeof mockCollectionDataSchema>;

export const storageStatusDataSchema = z
  .object({
    ready: z.boolean(),
    databaseName: z.string().min(1),
    schemaVersion: z.number().int().positive(),
    storageAvailable: z.boolean(),
    error: structuredErrorSchema.nullable(),
  })
  .strict();

export type StorageStatusData = z.infer<typeof storageStatusDataSchema>;

export const storageStatisticsDataSchema = z
  .object({
    totalRecords: z.number().int().nonnegative(),
    totalIdentities: z.number().int().nonnegative(),
    totalVersions: z.number().int().nonnegative(),
    totalCheckpoints: z.number().int().nonnegative(),
    recordsBySource: z.record(z.string(), z.number().int().nonnegative()),
    verifiedRecordsBySource: z.record(z.string(), z.number().int().nonnegative()).default({}),
    heldSocialCount: z.number().int().nonnegative().default(0),
    quarantineCount: z.number().int().nonnegative().default(0),
    estimate: z
      .object({
        usageBytes: z.number().nonnegative().nullable(),
        quotaBytes: z.number().nonnegative().nullable(),
        supported: z.boolean(),
      })
      .strict(),
    checkedAt: isoUtcTimestampSchema,
  })
  .strict();

export type StorageStatisticsData = z.infer<typeof storageStatisticsDataSchema>;

export const listRecordsDataSchema = z
  .object({
    items: z.array(financialRecordSchema),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    hasMore: z.boolean(),
  })
  .strict();

export type ListRecordsData = z.infer<typeof listRecordsDataSchema>;

export const getRecordDataSchema = z
  .object({
    record: financialRecordSchema.nullable(),
  })
  .strict();

export type GetRecordData = z.infer<typeof getRecordDataSchema>;

export const recordVersionItemSchema = z
  .object({
    recordId: z.string().min(1),
    version: z.number().int().positive(),
    contentHash: z.string().min(1),
    recordedAt: isoUtcTimestampSchema,
    snapshot: financialRecordSchema,
  })
  .strict();

export type RecordVersionItem = z.infer<typeof recordVersionItemSchema>;

export const listRecordVersionsDataSchema = z
  .object({
    recordId: z.string().min(1),
    versions: z.array(recordVersionItemSchema),
  })
  .strict();

export type ListRecordVersionsData = z.infer<
  typeof listRecordVersionsDataSchema
>;

export const engineSourceStateSchema = z
  .object({
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    enabled: z.boolean(),
    status: z.string().min(1),
    nextRunAt: isoUtcTimestampSchema.nullable(),
    cooldownUntil: isoUtcTimestampSchema.nullable(),
    lastRunAt: isoUtcTimestampSchema.nullable(),
    lastSuccessfulRunAt: isoUtcTimestampSchema.nullable(),
    retryAttempt: z.number().int().nonnegative(),
    consecutiveFailures: z.number().int().nonnegative(),
    catchUpIncomplete: z.boolean(),
    lastError: structuredErrorSchema.nullable(),
  })
  .strict();

export const collectionEngineStatusDataSchema = z
  .object({
    desiredState: z.enum(['running', 'paused', 'stopped']),
    runtimeStatus: collectionStatusSchema,
    activeJobCount: z.number().int().nonnegative(),
    nextScheduledAt: isoUtcTimestampSchema.nullable(),
    sources: z.array(engineSourceStateSchema),
  })
  .strict();

export type CollectionEngineStatusData = z.infer<
  typeof collectionEngineStatusDataSchema
>;

export const collectionRunItemSchema = z
  .object({
    runId: z.string().min(1),
    sourceId: sourceIdSchema,
    scopeId: z.string().min(1),
    mode: z.enum(['initial', 'incremental', 'catch-up']),
    trigger: z.enum([
      'user_start',
      'user_resume',
      'manual_run',
      'scheduled_alarm',
      'browser_startup',
      'recovery',
      'social_event',
    ]),
    status: z.enum([
      'pending',
      'running',
      'completed',
      'failed',
      'cancelled',
      'interrupted',
    ]),
    attempt: z.number().int().positive(),
    startedAt: isoUtcTimestampSchema,
    completedAt: isoUtcTimestampSchema.nullable(),
    metrics: z
      .object({
        discoveredCount: z.number().int().nonnegative(),
        fetchedCount: z.number().int().nonnegative(),
        receivedCount: z.number().int().nonnegative().default(0),
        acceptedCount: z.number().int().nonnegative().default(0),
        rejectedCount: z.number().int().nonnegative().default(0),
        quarantinedCount: z.number().int().nonnegative().default(0),
        duplicateCount: z.number().int().nonnegative().default(0),
        insertedCount: z.number().int().nonnegative(),
        updatedCount: z.number().int().nonnegative(),
        unchangedCount: z.number().int().nonnegative(),
        prefetchSkippedCount: z.number().int().nonnegative(),
        invalidCount: z.number().int().nonnegative(),
        failedCount: z.number().int().nonnegative(),
        requestCount: z.number().int().nonnegative(),
        retryCount: z.number().int().nonnegative(),
        durationMs: z.number().int().nonnegative(),
        checkpointCommitted: z.boolean(),
        catchUpIncomplete: z.boolean(),
      })
      .strict(),
    error: structuredErrorSchema.nullable(),
  })
  .strict();

export type CollectionRunItem = z.infer<typeof collectionRunItemSchema>;

export const collectionRunsDataSchema = z
  .object({
    runs: z.array(collectionRunItemSchema),
  })
  .strict();

export type CollectionRunsData = z.infer<typeof collectionRunsDataSchema>;

export const exportBatchItemSchema = z
  .object({
    batchId: z.string().min(1),
    sinkId: z.string().min(1),
    format: exportFormatSchema,
    mode: exportModeSchema,
    status: z.enum(['pending', 'processing', 'delivered', 'failed']),
    recordCount: z.number().int().nonnegative(),
    downloadId: z.number().int().nullable(),
    filename: z.string().nullable(),
    error: structuredErrorSchema.nullable(),
    createdAt: isoUtcTimestampSchema,
    completedAt: isoUtcTimestampSchema.nullable(),
  })
  .strict();

export type ExportBatchItem = z.infer<typeof exportBatchItemSchema>;

export const deliveryOverviewDataSchema = z
  .object({
    sinkId: z.string().min(1),
    totalRecords: z.number().int().nonnegative(),
    totalEvents: z.number().int().nonnegative(),
    pendingCount: z.number().int().nonnegative(),
    processingCount: z.number().int().nonnegative(),
    deliveredCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    lastExportAt: isoUtcTimestampSchema.nullable(),
    recentBatches: z.array(exportBatchItemSchema),
  })
  .strict();

export type DeliveryOverviewData = z.infer<typeof deliveryOverviewDataSchema>;

export const exportOperationDataSchema = z
  .object({
    exportedCount: z.number().int().nonnegative(),
    batch: exportBatchItemSchema.nullable(),
    error: structuredErrorSchema.nullable(),
  })
  .strict();

export type ExportOperationData = z.infer<typeof exportOperationDataSchema>;

export const backfillOutboxDataSchema = z
  .object({
    scanned: z.number().int().nonnegative(),
    created: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  })
  .strict();

export type BackfillOutboxData = z.infer<typeof backfillOutboxDataSchema>;

export const fireAntAuthStatusDataSchema = z
  .object({
    status: z.enum([
      'disconnected',
      'connected',
      'authentication_required',
      'permission_required',
      'expired',
    ]),
    connected: z.boolean(),
    scheme: fireAntAuthSchemeMsgSchema.nullable(),
    expiresAt: isoUtcTimestampSchema.nullable(),
    supportsRefresh: z.literal(false),
    availableCapabilities: z.array(z.string().min(1)),
    lastVerifiedAt: isoUtcTimestampSchema.nullable(),
    lastError: structuredErrorSchema.nullable(),
  })
  .strict();

export type FireAntAuthStatusData = z.infer<typeof fireAntAuthStatusDataSchema>;

export const createSuccessResponseSchema = <T extends z.ZodType>(
  dataSchema: T,
) =>
  z
    .object({
      ok: z.literal(true),
      data: dataSchema,
    })
    .strict();

export const errorResponseSchema = z
  .object({
    ok: z.literal(false),
    error: structuredErrorSchema,
  })
  .strict();

export type MessageErrorResponse = z.infer<typeof errorResponseSchema>;

export type MessageResponse<T> =
  | { readonly ok: true; readonly data: T }
  | MessageErrorResponse;

export const createSuccessResponse = <T>(data: T): MessageResponse<T> => ({
  ok: true,
  data,
});

export const createErrorResponse = (
  error: StructuredError,
): MessageErrorResponse => ({
  ok: false,
  error,
});

export interface MessageSenderInfo {
  readonly id?: string | undefined;
  readonly url?: string | undefined;
  readonly tab?: { readonly id?: number | undefined; readonly url?: string | undefined } | undefined;
  readonly frameId?: number | undefined;
}

export const isTrustedExtensionSender = (
  sender: MessageSenderInfo,
  expectedExtensionId: string | undefined,
): boolean => {
  if (!expectedExtensionId) {
    return false;
  }
  if (sender.id !== expectedExtensionId) {
    return false;
  }
  if (sender.tab !== undefined) {
    if (!sender.url) {
      return false;
    }
    return sender.url.startsWith(`chrome-extension://${expectedExtensionId}/`);
  }
  return true;
};
