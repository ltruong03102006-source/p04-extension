import { browser } from 'wxt/browser';
import { z } from 'zod';
import { createStructuredError, createValidationError } from '@/core/errors';
import {
  createErrorResponse,
  createSuccessResponseSchema,
  errorResponseSchema,
  zaloStatusDataSchema,
  zaloDiscoveredGroupsSchema,
  type ZaloDiscoveredGroups,
  type MessageResponse,
  type ZaloRuntimeMessage,
  type ZaloStatusData,
} from '../messaging';

const sendZaloMessage = async <T>(
  message: ZaloRuntimeMessage,
  dataSchema: z.ZodType<T>,
): Promise<MessageResponse<T>> => {
  try {
    const rawResponse: unknown = await browser.runtime.sendMessage(message);
    const schema = z.union([
      createSuccessResponseSchema(dataSchema),
      errorResponseSchema,
    ]);
    const parsed = schema.safeParse(rawResponse);
    if (!parsed.success) {
      return createErrorResponse(
        createValidationError(
          'Received invalid Zalo response from background worker.',
          parsed.error,
        ),
      );
    }
    return parsed.data;
  } catch (error) {
    return createErrorResponse(
      createStructuredError({
        code: 'ZALO_RUNTIME_MESSAGING_FAILED',
        category: 'INTERNAL_ERROR',
        message:
          error instanceof Error
            ? error.message
            : 'Failed to communicate with background worker.',
        sourceId: 'zalo',
        retryable: true,
      }),
    );
  }
};

export const discoverZaloGroups = (): Promise<MessageResponse<ZaloDiscoveredGroups>> =>
  sendZaloMessage({type:'zalo.discover_groups'},zaloDiscoveredGroupsSchema);

export const getZaloStatus = (): Promise<MessageResponse<ZaloStatusData>> =>
  sendZaloMessage({ type: 'zalo.get_status' }, zaloStatusDataSchema);

export const setZaloEnabled = (
  enabled: boolean,
): Promise<MessageResponse<ZaloStatusData>> =>
  sendZaloMessage(
    { type: 'zalo.set_enabled', payload: { enabled } },
    zaloStatusDataSchema,
  );

export const upsertZaloTarget = (payload: {
  readonly containerId: string;
  readonly displayName: string;
  readonly enabled: boolean;
}): Promise<MessageResponse<ZaloStatusData>> =>
  sendZaloMessage(
    { type: 'zalo.upsert_target', payload },
    zaloStatusDataSchema,
  );

export const removeZaloTarget = (
  containerId: string,
): Promise<MessageResponse<ZaloStatusData>> =>
  sendZaloMessage(
    { type: 'zalo.remove_target', payload: { containerId } },
    zaloStatusDataSchema,
  );
