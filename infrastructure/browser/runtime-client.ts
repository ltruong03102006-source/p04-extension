import { browser } from 'wxt/browser';
import { z } from 'zod';
import { auditReportSchema, type AuditOptions, type AuditReport } from '@/audit/audit-contracts';
import { createStructuredError, createValidationError } from '@/core/errors';
import type { ContentType } from '@/core/contracts';
import {
  backfillOutboxDataSchema,
  collectionEngineStatusDataSchema,
  collectionRunsDataSchema,
  createErrorResponse,
  createSuccessResponseSchema,
  deliveryOverviewDataSchema,
  errorResponseSchema,
  exportOperationDataSchema,
  fireAntAuthStatusDataSchema,
  getRecordDataSchema,
  listRecordVersionsDataSchema,
  listRecordsDataSchema,
  listSourcesDataSchema,
  mockCollectionDataSchema,
  storageStatisticsDataSchema,
  storageStatusDataSchema,
  systemStatusDataSchema,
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
  type MockCollectionData,
  type MockScenarioParam,
  type RuntimeMessage,
  type StorageStatisticsData,
  type StorageStatusData,
  type SystemStatusData,
} from '../messaging';

const sendTypedMessage = async <T>(
  message: RuntimeMessage,
  dataSchema: z.ZodType<T>,
): Promise<MessageResponse<T>> => {
  try {
    const rawResponse: unknown = await browser.runtime.sendMessage(message);
    const responseSchema = z.union([
      createSuccessResponseSchema(dataSchema),
      errorResponseSchema,
    ]);
    const parsed = responseSchema.safeParse(rawResponse);
    if (!parsed.success) {
      return createErrorResponse(
        createValidationError(
          'Received invalid response from background worker.',
          parsed.error,
        ),
      );
    }
    return parsed.data;
  } catch (error) {
    const text =
      error instanceof Error
        ? error.message
        : 'Failed to communicate with background service worker.';
    return createErrorResponse(
      createStructuredError({
        code: 'RUNTIME_MESSAGING_FAILED',
        category: 'INTERNAL_ERROR',
        message: text,
        retryable: true,
      }),
    );
  }
};

export const getSystemStatus = (): Promise<MessageResponse<SystemStatusData>> =>
  sendTypedMessage({ type: 'system.get_status' }, systemStatusDataSchema);

export const listSources = (): Promise<MessageResponse<ListSourcesData>> =>
  sendTypedMessage({ type: 'sources.list' }, listSourcesDataSchema);

export const getStorageStatus = (): Promise<
  MessageResponse<StorageStatusData>
> => sendTypedMessage({ type: 'storage.get_status' }, storageStatusDataSchema);

export const getStorageStatistics = (): Promise<
  MessageResponse<StorageStatisticsData>
> =>
  sendTypedMessage(
    { type: 'storage.get_statistics' },
    storageStatisticsDataSchema,
  );

export const runExistingDataAudit = (options:AuditOptions={}):Promise<MessageResponse<AuditReport>>=>sendTypedMessage({type:'audit.run',payload:options},auditReportSchema);

export const listPersistedRecords = (params?: {
  offset?: number;
  limit?: number;
  sourceId?: string;
  contentType?: ContentType;
  order?: 'collected_desc' | 'published_desc';
  relatedRoot?: import('@/core/contracts/record-relations').RelatedRecordRoot;
  containerId?: string;
  verifiedOnly?: boolean;
  excludeMock?: boolean;
}): Promise<MessageResponse<ListRecordsData>> =>
  sendTypedMessage(
    params ? { type: 'records.list', payload: params } : { type: 'records.list' },
    listRecordsDataSchema,
  );

export const getPersistedRecord = (
  recordId: string,
): Promise<MessageResponse<GetRecordData>> =>
  sendTypedMessage(
    { type: 'records.get', payload: { recordId } },
    getRecordDataSchema,
  );

export const listRecordVersions = (
  recordId: string,
): Promise<MessageResponse<ListRecordVersionsData>> =>
  sendTypedMessage(
    { type: 'records.list_versions', payload: { recordId } },
    listRecordVersionsDataSchema,
  );

export const startCollection = (): Promise<
  MessageResponse<CollectionEngineStatusData>
> =>
  sendTypedMessage(
    { type: 'collection.start' },
    collectionEngineStatusDataSchema,
  );

export const stopCollection = (): Promise<
  MessageResponse<CollectionEngineStatusData>
> =>
  sendTypedMessage(
    { type: 'collection.stop' },
    collectionEngineStatusDataSchema,
  );

export const pauseCollection = (): Promise<
  MessageResponse<CollectionEngineStatusData>
> =>
  sendTypedMessage(
    { type: 'collection.pause' },
    collectionEngineStatusDataSchema,
  );

export const resumeCollection = (): Promise<
  MessageResponse<CollectionEngineStatusData>
> =>
  sendTypedMessage(
    { type: 'collection.resume' },
    collectionEngineStatusDataSchema,
  );

export const runCollectionNow = (
  sourceId?: string,
): Promise<MessageResponse<CollectionEngineStatusData>> =>
  sendTypedMessage(
    sourceId !== undefined
      ? { type: 'collection.run_now', payload: { sourceId } }
      : { type: 'collection.run_now' },
    collectionEngineStatusDataSchema,
  );

export const getCollectionStatus = (): Promise<
  MessageResponse<CollectionEngineStatusData>
> =>
  sendTypedMessage(
    { type: 'collection.get_status' },
    collectionEngineStatusDataSchema,
  );

export const listCollectionRuns = (
  limit?: number,
): Promise<MessageResponse<CollectionRunsData>> =>
  sendTypedMessage(
    limit !== undefined
      ? { type: 'collection.get_runs', payload: { limit } }
      : { type: 'collection.get_runs' },
    collectionRunsDataSchema,
  );

export const updateSourceEnabled = (
  sourceId: string,
  enabled: boolean,
): Promise<MessageResponse<CollectionEngineStatusData>> =>
  sendTypedMessage(
    { type: 'sources.update_config', payload: { sourceId, enabled } },
    collectionEngineStatusDataSchema,
  );

export const getDeliveryOverview = (): Promise<
  MessageResponse<DeliveryOverviewData>
> =>
  sendTypedMessage(
    { type: 'delivery.get_overview' },
    deliveryOverviewDataSchema,
  );

export const exportNow = (params: {
  readonly format: 'json' | 'jsonl';
  readonly mode: 'incremental' | 'snapshot' | 'replay';
  readonly sourceId?: string;
  readonly contentType?: ContentType;
  readonly fromDate?: string;
  readonly toDate?: string;
}): Promise<MessageResponse<ExportOperationData>> =>
  sendTypedMessage(
    {
      type: 'delivery.export_now',
      payload: {
        format: params.format,
        mode: params.mode,
        ...(params.sourceId !== undefined ? { sourceId: params.sourceId } : {}),
        ...(params.contentType !== undefined
          ? { contentType: params.contentType }
          : {}),
        ...(params.fromDate !== undefined ? { fromDate: params.fromDate } : {}),
        ...(params.toDate !== undefined ? { toDate: params.toDate } : {}),
      },
    },
    exportOperationDataSchema,
  );

export const retryFailedDeliveries = (
  format: 'json' | 'jsonl',
): Promise<MessageResponse<ExportOperationData>> =>
  sendTypedMessage(
    { type: 'delivery.retry_failed', payload: { format } },
    exportOperationDataSchema,
  );

export const backfillOutboxEvents = (): Promise<
  MessageResponse<BackfillOutboxData>
> =>
  sendTypedMessage(
    { type: 'delivery.backfill_outbox' },
    backfillOutboxDataSchema,
  );

export const getFireAntAuthStatus = (): Promise<
  MessageResponse<FireAntAuthStatusData>
> =>
  sendTypedMessage(
    { type: 'fireant.auth.get_status' },
    fireAntAuthStatusDataSchema,
  );

export const connectFireAntAuth = (params: {
  readonly token: string;
  readonly scheme?: 'Bearer' | 'Custom';
  readonly expiresAt?: string | null;
}): Promise<MessageResponse<FireAntAuthStatusData>> =>
  sendTypedMessage(
    {
      type: 'fireant.auth.connect',
      payload: {
        token: params.token,
        ...(params.scheme !== undefined ? { scheme: params.scheme } : {}),
        ...(params.expiresAt !== undefined
          ? { expiresAt: params.expiresAt }
          : {}),
      },
    },
    fireAntAuthStatusDataSchema,
  );

export const disconnectFireAntAuth = (): Promise<
  MessageResponse<FireAntAuthStatusData>
> =>
  sendTypedMessage(
    { type: 'fireant.auth.disconnect' },
    fireAntAuthStatusDataSchema,
  );

export interface RunMockCollectionOptions {
  readonly limit?: number;
  readonly scenario?: MockScenarioParam;
  readonly persist?: boolean;
}

export const runMockCollection = (
  options?: number | RunMockCollectionOptions,
): Promise<MessageResponse<MockCollectionData>> => {
  if (typeof options === 'number') {
    return sendTypedMessage(
      { type: 'collection.mock_run', payload: { limit: options } },
      mockCollectionDataSchema,
    );
  }
  if (!options) {
    return sendTypedMessage(
      { type: 'collection.mock_run' },
      mockCollectionDataSchema,
    );
  }
  return sendTypedMessage(
    {
      type: 'collection.mock_run',
      payload: {
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        ...(options.scenario !== undefined
          ? { scenario: options.scenario }
          : {}),
        ...(options.persist !== undefined ? { persist: options.persist } : {}),
      },
    },
    mockCollectionDataSchema,
  );
};

export const openSidePanel = async (): Promise<void> => {
  const currentWindow = await browser.windows.getCurrent();
  if (typeof currentWindow.id !== 'number') {
    throw new Error('Unable to determine current browser window.');
  }
  await browser.sidePanel.open({ windowId: currentWindow.id });
};
