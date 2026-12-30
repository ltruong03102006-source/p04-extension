import { z } from 'zod';
import { createStructuredError } from '@/core/errors';

export const TELEGRAM_API_BASE_URL = 'https://api.telegram.org';
export const TELEGRAM_SOURCE_ID = 'telegram';

export const telegramChatSchema = z
  .object({
    id: z.number().int(),
    type: z.enum(['private', 'group', 'supergroup', 'channel']),
    title: z.string().optional(),
    username: z.string().optional(),
  })
  .passthrough();

export const telegramReplyRefSchema = z
  .object({
    message_id: z.number().int(),
  })
  .passthrough();

export const telegramMessageSchema = z
  .object({
    message_id: z.number().int(),
    date: z.number().int(),
    edit_date: z.number().int().optional(),
    chat: telegramChatSchema,
    text: z.string().optional(),
    caption: z.string().optional(),
    message_thread_id: z.number().int().optional(),
    reply_to_message: telegramReplyRefSchema.optional(),
    forward_origin: z
      .object({
        type: z.string(),
      })
      .passthrough()
      .optional(),
    photo: z.array(z.unknown()).optional(),
    video: z.unknown().optional(),
    document: z.unknown().optional(),
  })
  .passthrough();

export const telegramUpdateSchema = z
  .object({
    update_id: z.number().int(),
    message: telegramMessageSchema.optional(),
    edited_message: telegramMessageSchema.optional(),
    channel_post: telegramMessageSchema.optional(),
    edited_channel_post: telegramMessageSchema.optional(),
  })
  .passthrough();

export type TelegramChat = z.infer<typeof telegramChatSchema>;
export type TelegramMessage = z.infer<typeof telegramMessageSchema>;
export type TelegramUpdate = z.infer<typeof telegramUpdateSchema>;

export const telegramBotInfoSchema = z
  .object({
    id: z.number().int(),
    is_bot: z.boolean(),
    first_name: z.string(),
    username: z.string().optional(),
    can_read_all_group_messages: z.boolean().optional(),
  })
  .passthrough();

export type TelegramBotInfo = z.infer<typeof telegramBotInfoSchema>;

const telegramEnvelopeSchema = z
  .object({
    ok: z.boolean(),
    description: z.string().optional(),
    error_code: z.number().int().optional(),
    parameters: z
      .object({
        retry_after: z.number().nonnegative().optional(),
      })
      .passthrough()
      .optional(),
    result: z.unknown().optional(),
  })
  .passthrough();

export const redactTelegramSecret = (text: string, token: string | null): string => {
  if (!token || token.trim().length === 0) {
    return text.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]');
  }
  return text
    .split(token)
    .join('[REDACTED]')
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]');
};

export interface TelegramTokenProvider {
  getToken(): Promise<string | null>;
}

export interface TelegramBotClientOptions {
  readonly tokenProvider: TelegramTokenProvider;
  readonly fetchImpl?: typeof fetch;
  readonly requestTimeoutMs?: number;
}

export class TelegramBotClient {
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;

  constructor(private readonly options: TelegramBotClientOptions) {
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  }

  private async request<T>(
    method: 'getMe' | 'getUpdates' | 'getChat',
    params: Record<string, string | number>,
    resultSchema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const rawToken = await this.options.tokenProvider.getToken();
    const token = rawToken?.trim() ?? '';
    if (token.length === 0) {
      throw createStructuredError({
        code: 'TELEGRAM_NOT_CONFIGURED',
        category: 'PERMISSION_DENIED',
        message: 'Telegram Bot Token is not configured.',
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: false,
      });
    }

    const url = new URL(`${TELEGRAM_API_BASE_URL}/bot${token}/${method}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }

    const timeoutController = new AbortController();
    const onParentAbort = (): void => {
      timeoutController.abort(signal?.reason);
    };
    if (signal?.aborted) {
      throw new DOMException('Telegram request cancelled.', 'AbortError');
    }
    signal?.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => {
      timeoutController.abort(
        new DOMException('Telegram API request timed out.', 'AbortError'),
      );
    }, this.requestTimeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        redirect: 'error',
        signal: timeoutController.signal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        if (signal?.aborted) {
          throw error;
        }
        throw createStructuredError({
          code: 'TELEGRAM_TIMEOUT',
          category: 'NETWORK_ERROR',
          message: `Telegram API ${method} timed out.`,
          sourceId: TELEGRAM_SOURCE_ID,
          retryable: true,
        });
      }
      const message =
        error instanceof Error
          ? redactTelegramSecret(error.message, token)
          : 'Telegram API network failure.';
      throw createStructuredError({
        code: 'TELEGRAM_NETWORK_ERROR',
        category: 'NETWORK_ERROR',
        message,
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      rawJson = null;
    }

    const envelopeParsed = telegramEnvelopeSchema.safeParse(rawJson);
    const description = envelopeParsed.success
      ? redactTelegramSecret(envelopeParsed.data.description ?? '', token)
      : '';

    if (response.status === 401) {
      throw createStructuredError({
        code: 'TELEGRAM_INVALID_TOKEN',
        category: 'PERMISSION_DENIED',
        message: description || 'Telegram Bot Token was rejected (HTTP 401).',
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: false,
      });
    }
    if (response.status === 403) {
      throw createStructuredError({
        code: 'TELEGRAM_ACCESS_RESTRICTED',
        category: 'PERMISSION_DENIED',
        message:
          description || 'Telegram bot lacks access to requested target (HTTP 403).',
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: false,
      });
    }
    if (response.status === 409) {
      throw createStructuredError({
        code: 'TELEGRAM_WEBHOOK_CONFLICT',
        category: 'SOURCE_UNAVAILABLE',
        message:
          description ||
          'Telegram getUpdates conflict (HTTP 409): webhook or another consumer is active.',
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: false,
      });
    }
    if (response.status === 429) {
      const retryAfterSeconds = envelopeParsed.success
        ? (envelopeParsed.data.parameters?.retry_after ?? 60)
        : 60;
      throw createStructuredError({
        code: 'TELEGRAM_RATE_LIMITED',
        category: 'RATE_LIMITED',
        message: description || 'Telegram API rate limited (HTTP 429).',
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: true,
        context: {
          retryAfterMs: Math.ceil(retryAfterSeconds * 1000),
        },
      });
    }
    if (!response.ok) {
      const retryable = response.status >= 500 || response.status === 408;
      throw createStructuredError({
        code: `TELEGRAM_HTTP_${response.status}`,
        category: retryable ? 'SOURCE_UNAVAILABLE' : 'INVALID_PAYLOAD',
        message:
          description || `Telegram API ${method} failed with HTTP ${response.status}.`,
        sourceId: TELEGRAM_SOURCE_ID,
        retryable,
      });
    }

    if (!envelopeParsed.success || !envelopeParsed.data.ok) {
      throw createStructuredError({
        code: 'TELEGRAM_INVALID_RESPONSE',
        category: 'INVALID_PAYLOAD',
        message:
          description || `Telegram API ${method} returned invalid envelope.`,
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: false,
      });
    }

    const parsedResult = resultSchema.safeParse(envelopeParsed.data.result);
    if (!parsedResult.success) {
      throw createStructuredError({
        code: 'TELEGRAM_INVALID_RESULT',
        category: 'INVALID_PAYLOAD',
        message: `Telegram API ${method} result did not match expected schema.`,
        sourceId: TELEGRAM_SOURCE_ID,
        retryable: false,
      });
    }

    return parsedResult.data;
  }

  getMe(signal?: AbortSignal): Promise<TelegramBotInfo> {
    return this.request('getMe', {}, telegramBotInfoSchema, signal);
  }

  getUpdates(
    options: {
      readonly offset?: number | null;
      readonly limit?: number;
      readonly timeoutSeconds?: number;
    } = {},
    signal?: AbortSignal,
  ): Promise<readonly TelegramUpdate[]> {
    const params: Record<string, string | number> = {
      limit: Math.min(100, Math.max(1, options.limit ?? 25)),
      timeout: Math.max(0, Math.min(10, options.timeoutSeconds ?? 0)),
    };
    if (options.offset !== null && options.offset !== undefined) {
      params['offset'] = options.offset;
    }
    return this.request(
      'getUpdates',
      params,
      z.array(telegramUpdateSchema),
      signal,
    );
  }

  getChat(chatId: number | string, signal?: AbortSignal): Promise<TelegramChat> {
    return this.request('getChat', { chat_id: chatId }, telegramChatSchema, signal);
  }
}
