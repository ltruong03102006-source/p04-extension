import { browser } from 'wxt/browser';
import { z } from 'zod';
import { createStructuredError, createValidationError } from '@/core/errors';
import {
  createErrorResponse,
  createSuccessResponseSchema,
  errorResponseSchema,
  facebookStatusDataSchema,
  type FacebookRuntimeMessage,
  type FacebookStatusData,
  type MessageResponse,
} from '../messaging';

const sendFacebookMessage = async <T>(
  message: FacebookRuntimeMessage,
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
          'Received invalid Facebook response from background worker.',
          parsed.error,
        ),
      );
    }
    return parsed.data;
  } catch (error) {
    return createErrorResponse(
      createStructuredError({
        code: 'FACEBOOK_RUNTIME_MESSAGING_FAILED',
        category: 'INTERNAL_ERROR',
        message:
          error instanceof Error
            ? error.message
            : 'Failed to communicate with background worker.',
        sourceId: 'facebook',
        retryable: true,
      }),
    );
  }
};

export const getFacebookStatus = (): Promise<
  MessageResponse<FacebookStatusData>
> =>
  sendFacebookMessage({ type: 'facebook.get_status' }, facebookStatusDataSchema);

export const setFacebookEnabled = (
  enabled: boolean,
): Promise<MessageResponse<FacebookStatusData>> =>
  sendFacebookMessage(
    { type: 'facebook.set_enabled', payload: { enabled } },
    facebookStatusDataSchema,
  );

export const upsertFacebookTarget = (payload: {
  readonly containerId: string;
  readonly containerType: 'page' | 'group';
  readonly displayName: string;
  readonly enabled: boolean;
}): Promise<MessageResponse<FacebookStatusData>> =>
  sendFacebookMessage(
    { type: 'facebook.upsert_target', payload },
    facebookStatusDataSchema,
  );

export const removeFacebookTarget = (
  containerId: string,
): Promise<MessageResponse<FacebookStatusData>> =>
  sendFacebookMessage(
    { type: 'facebook.remove_target', payload: { containerId } },
    facebookStatusDataSchema,
  );
