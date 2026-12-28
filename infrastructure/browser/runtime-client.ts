import { browser } from 'wxt/browser';
import { z } from 'zod';
import { createStructuredError, createValidationError } from '@/core/errors';
import {
  createErrorResponse,
  createSuccessResponseSchema,
  errorResponseSchema,
  listSourcesDataSchema,
  mockCollectionDataSchema,
  systemStatusDataSchema,
  type ListSourcesData,
  type MessageResponse,
  type MockCollectionData,
  type RuntimeMessage,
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

export const runMockCollection = (
  limit?: number,
): Promise<MessageResponse<MockCollectionData>> =>
  sendTypedMessage(
    limit === undefined
      ? { type: 'collection.mock_run' }
      : { type: 'collection.mock_run', payload: { limit } },
    mockCollectionDataSchema,
  );

export const openSidePanel = async (): Promise<void> => {
  const currentWindow = await browser.windows.getCurrent();
  if (typeof currentWindow.id !== 'number') {
    throw new Error('Unable to determine current browser window.');
  }
  await browser.sidePanel.open({ windowId: currentWindow.id });
};
