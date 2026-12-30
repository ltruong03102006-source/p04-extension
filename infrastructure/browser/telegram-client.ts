import { browser } from 'wxt/browser';
import { z } from 'zod';
import { createStructuredError, createValidationError } from '@/core/errors';
import {
  createErrorResponse,
  createSuccessResponseSchema,
  errorResponseSchema,
  telegramRunResultDataSchema,
  telegramStatusDataSchema,
  telegramTestConnectionDataSchema,
  type MessageResponse,
  type TelegramMethodPreference,
  type TelegramRunResultData,
  type TelegramRuntimeMessage,
  type TelegramStatusData,
  type TelegramTestConnectionData,
} from '../messaging';

const sendTelegramMessage = async <T>(
  message: TelegramRuntimeMessage,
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
          'Received invalid Telegram response from background worker.',
          parsed.error,
        ),
      );
    }
    return parsed.data;
  } catch (error) {
    return createErrorResponse(
      createStructuredError({
        code: 'TELEGRAM_RUNTIME_MESSAGING_FAILED',
        category: 'INTERNAL_ERROR',
        message:
          error instanceof Error
            ? error.message
            : 'Failed to communicate with background worker.',
        sourceId: 'telegram',
        retryable: true,
      }),
    );
  }
};

export const getTelegramStatus = (): Promise<
  MessageResponse<TelegramStatusData>
> => sendTelegramMessage({ type: 'telegram.get_status' }, telegramStatusDataSchema);

export const setTelegramEnabled = (
  enabled: boolean,
): Promise<MessageResponse<TelegramStatusData>> =>
  sendTelegramMessage(
    { type: 'telegram.set_enabled', payload: { enabled } },
    telegramStatusDataSchema,
  );

export const setTelegramMethod = (
  methodPreference: TelegramMethodPreference,
): Promise<MessageResponse<TelegramStatusData>> =>
  sendTelegramMessage(
    { type: 'telegram.set_method', payload: { methodPreference } },
    telegramStatusDataSchema,
  );

export const saveTelegramToken = (
  token: string,
): Promise<MessageResponse<TelegramStatusData>> =>
  sendTelegramMessage(
    { type: 'telegram.save_token', payload: { token } },
    telegramStatusDataSchema,
  );

export const removeTelegramToken = (): Promise<
  MessageResponse<TelegramStatusData>
> =>
  sendTelegramMessage(
    { type: 'telegram.remove_token' },
    telegramStatusDataSchema,
  );

export const testTelegramConnection = (): Promise<
  MessageResponse<TelegramTestConnectionData>
> =>
  sendTelegramMessage(
    { type: 'telegram.test_connection' },
    telegramTestConnectionDataSchema,
  );

export const upsertTelegramTarget = (payload: {
  readonly containerId: string;
  readonly containerType: 'group' | 'channel' | 'thread';
  readonly parentContainerId?: string;
  readonly parentExternalId?: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly preferredMethod: 'official-api' | 'dom' | 'public-preview';
}): Promise<MessageResponse<TelegramStatusData>> =>
  sendTelegramMessage(
    { type: 'telegram.upsert_target', payload },
    telegramStatusDataSchema,
  );

export const removeTelegramTarget = (
  containerId: string,
): Promise<MessageResponse<TelegramStatusData>> =>
  sendTelegramMessage(
    { type: 'telegram.remove_target', payload: { containerId } },
    telegramStatusDataSchema,
  );

export const setTelegramAutoComments = (containerId:string,enabled:boolean):Promise<MessageResponse<TelegramStatusData>> =>
  sendTelegramMessage({type:'telegram.set_auto_comments',payload:{containerId,enabled}},telegramStatusDataSchema);

export const runTelegramNow = (): Promise<
  MessageResponse<TelegramRunResultData>
> =>
  sendTelegramMessage(
    { type: 'telegram.run_now' },
    telegramRunResultDataSchema,
  );
