import { browser } from 'wxt/browser';
import { z } from 'zod';
import { createStructuredError, createValidationError } from '@/core/errors';
import type { ContentType } from '@/core/contracts';
import {
  collectionEngineStatusDataSchema,
  collectionRunsDataSchema,
  createErrorResponse,
  createSuccessResponseSchema,
  errorResponseSchema,
  getRecordDataSchema,
  listRecordVersionsDataSchema,
  listRecordsDataSchema,
  listSourcesDataSchema,
  mockCollectionDataSchema,
  storageStatisticsDataSchema,
  storageStatusDataSchema,
  systemStatusDataSchema,
  type CollectionEngineStatusData,
  type CollectionRunsData,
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

export const listPersistedRecords = (params?: {
  offset?: number;
  limit?: number;
  sourceId?: string;
  contentType?: ContentType;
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
