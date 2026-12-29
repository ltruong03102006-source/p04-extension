import { z } from 'zod';
import {
  RECORD_SCHEMA_VERSION,
  financialRecordSchema,
  type FinancialRecord,
  type RawSourceRecord,
} from '@/core/contracts';
import { createValidationError } from '@/core/errors';
import { isoUtcTimestampSchema, safeHttpUrlSchema } from '@/core/validation';
import type {
  CollectionContext,
  CollectionPageResult,
  SourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '../../contracts';
import { TELEGRAM_SOURCE_ID } from './telegram-bot-client';
import {
  TELEGRAM_PUBLIC_BASE_URL,
  TELEGRAM_PUBLIC_CHANNELS,
  parseTelegramPublicChannelHtml,
} from './telegram-public-parser';

export const telegramPublicPayloadSchema = z
  .object({
    externalId: z.string().min(1),
    postId: z.string().min(1),
    channelUsername: z.string().min(1),
    channelTitle: z.string().min(1).nullable(),
    content: z.string().nullable(),
    publishedAt: isoUtcTimestampSchema.nullable(),
    viewCount: z.number().int().nonnegative().nullable(),
    imageUrls: z.array(safeHttpUrlSchema),
    canonicalUrl: safeHttpUrlSchema,
  })
  .strict();

export type TelegramPublicPayload = z.infer<typeof telegramPublicPayloadSchema>;

export interface TelegramPublicSourceAdapterOptions {
  readonly channels?: readonly string[];
  readonly perChannelLimit?: number;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => string;
}

export class TelegramPublicSourceAdapter implements SourceAdapter {
  readonly id = TELEGRAM_SOURCE_ID;
  readonly name = 'Telegram Public Channels';
  readonly capabilities: SourceCapabilities = {
    strategies: ['http'],
    contentTypes: ['post'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: false,
    supportsPagination: false,
    supportsDiscovery: false,
    supportsDetailFetch: false,
    access: {
      backgroundCollection: true,
      requiresAuth: false,
      accessStatus: 'supported',
      unsupportedReasons: {},
    },
  };

  private readonly channels: readonly string[];
  private readonly perChannelLimit: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;

  constructor(options: TelegramPublicSourceAdapterOptions = {}) {
    this.channels = options.channels ?? TELEGRAM_PUBLIC_CHANNELS;
    this.perChannelLimit = Math.max(1, Math.min(20, options.perChannelLimit ?? 3));
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: this.now(),
      message: `Theo dõi ${this.channels.length} kênh Telegram công khai.`,
    };
  }

  async collect(context: CollectionContext): Promise<CollectionPageResult> {
    const collectedAt = this.now();
    const collected: RawSourceRecord[] = [];
    let lastError: unknown = null;

    for (const channel of this.channels) {
      if (context.signal.aborted) {
        break;
      }
      const url = `${TELEGRAM_PUBLIC_BASE_URL}/s/${encodeURIComponent(channel)}`;
      try {
        const response = await this.fetchImpl(url, { signal: context.signal });
        if (!response.ok) {
          lastError = new Error(
            `Telegram public preview returned HTTP ${response.status} for ${channel}.`,
          );
          continue;
        }
        const html = await response.text();
        const posts = parseTelegramPublicChannelHtml(html, channel);
        const latest = [...posts]
          .sort((left, right) => {
            const leftMs = left.publishedAt ? Date.parse(left.publishedAt) : 0;
            const rightMs = right.publishedAt
              ? Date.parse(right.publishedAt)
              : 0;
            return rightMs - leftMs;
          })
          .slice(0, this.perChannelLimit);

        for (const post of latest) {
          const payload = telegramPublicPayloadSchema.parse(post);
          collected.push({
            sourceId: this.id,
            scopeId: context.scopeId,
            collectedAt,
            collectionMode: context.mode,
            reference: {
              sourceId: this.id,
              scopeId: context.scopeId,
              externalId: payload.externalId,
              type: 'post',
              canonicalUrl: payload.canonicalUrl,
              publishedAt: payload.publishedAt,
              sourceUpdatedAt: null,
              revision: payload.publishedAt,
            },
            rawPayload: payload,
          });
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw error;
        }
        lastError = error;
      }
    }

    if (collected.length === 0 && lastError !== null) {
      throw lastError;
    }

    collected.sort((left, right) => {
      const leftMs = left.reference.publishedAt
        ? Date.parse(left.reference.publishedAt)
        : 0;
      const rightMs = right.reference.publishedAt
        ? Date.parse(right.reference.publishedAt)
        : 0;
      return rightMs - leftMs;
    });

    const limit =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : collected.length;

    return {
      rawRecords: collected.slice(0, limit),
      nextCursor: null,
      hasMore: false,
    };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    const parsed = telegramPublicPayloadSchema.safeParse(rawRecord.rawPayload);
    if (!parsed.success) {
      throw createValidationError(
        'Invalid Telegram public channel payload.',
        parsed.error,
        this.id,
      );
    }
    const payload = parsed.data;
    const title = payload.channelTitle
      ? `${payload.channelTitle} (@${payload.channelUsername})`
      : `@${payload.channelUsername}`;

    return financialRecordSchema.parse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: `${this.id}:post:${payload.externalId}`,
      sourceId: this.id,
      externalId: payload.externalId,
      type: 'post',
      title,
      content: payload.content,
      canonicalUrl: payload.canonicalUrl,
      author: {
        externalId: payload.channelUsername,
        displayName: payload.channelTitle ?? `@${payload.channelUsername}`,
        profileUrl: `${TELEGRAM_PUBLIC_BASE_URL}/${payload.channelUsername}`,
      },
      parentId: null,
      publishedAt: payload.publishedAt,
      sourceUpdatedAt: null,
      firstCollectedAt: rawRecord.collectedAt,
      lastCollectedAt: rawRecord.collectedAt,
      contentHash: `pending-${payload.externalId}`,
      version: 1,
      metadata: {
        containerId: payload.channelUsername,
        containerName: payload.channelTitle,
        channelUsername: payload.channelUsername,
        postId: payload.postId,
        viewCount: payload.viewCount,
        imageUrls: [...payload.imageUrls],
        collectionMethod: 'public-preview',
        identityConfidence: 'high',
        isMock: false,
      },
    });
  }
}
