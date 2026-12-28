import { z } from 'zod';
import {
  RECORD_SCHEMA_VERSION,
  financialRecordSchema,
  type FinancialRecord,
  type RawSourceRecord,
  type SourceItemReference,
} from '@/core/contracts';
import { createStructuredError, createValidationError } from '@/core/errors';
import { isoUtcTimestampSchema, safeHttpUrlSchema } from '@/core/validation';
import type {
  CollectionContext,
  CollectionPageResult,
  DetailFetchableSourceAdapter,
  DiscoverableSourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '../../contracts';
import { parseMoney24hArticleHtml } from './money24h-article-parser';
import {
  MONEY24H_BASE_URL,
  MONEY24H_DEFAULT_FEEDS,
  MONEY24H_SOURCE_ID,
  resolveMoney24hFeed,
} from './money24h-config';
import { parseMoney24hListingHtml } from './money24h-listing-parser';

export const money24hRawPayloadSchema = z
  .object({
    externalId: z.string().min(1).nullable(),
    canonicalUrl: safeHttpUrlSchema,
    title: z.string().min(1),
    summary: z.string().nullable(),
    content: z.string().nullable(),
    contentCompleteness: z.enum(['full', 'summary_only']),
    authorName: z.string().min(1).nullable(),
    publishedAt: isoUtcTimestampSchema.nullable(),
    sourceUpdatedAt: isoUtcTimestampSchema.nullable(),
    category: z.string().min(1).nullable(),
    tags: z.array(z.string().min(1)),
    imageUrls: z.array(safeHttpUrlSchema),
  })
  .strict();

export type Money24hRawPayload = z.infer<typeof money24hRawPayloadSchema>;

export interface Money24hSourceAdapterOptions {
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => string;
}

const fetchHtml = async (
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal,
): Promise<string> => {
  const response = await fetchImpl(url, { signal });
  if (response.status === 429) {
    const retryAfterHeader = response.headers.get('Retry-After');
    const seconds = retryAfterHeader
      ? Number.parseInt(retryAfterHeader, 10)
      : Number.NaN;
    throw createStructuredError({
      code: 'MONEY24H_RATE_LIMITED',
      category: 'RATE_LIMITED',
      message: `24HMoney returned HTTP 429 for ${url}.`,
      sourceId: MONEY24H_SOURCE_ID,
      retryable: true,
      context: { retryAfterMs: Number.isFinite(seconds) ? seconds * 1000 : 60_000 },
    });
  }
  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 408;
    throw createStructuredError({
      code: `MONEY24H_HTTP_${response.status}`,
      category: retryable ? 'SOURCE_UNAVAILABLE' : 'PERMISSION_DENIED',
      message: `24HMoney request failed with HTTP ${response.status}.`,
      sourceId: MONEY24H_SOURCE_ID,
      retryable,
    });
  }
  return response.text();
};

export class Money24hSourceAdapter
  implements DiscoverableSourceAdapter, DetailFetchableSourceAdapter
{
  readonly id = MONEY24H_SOURCE_ID;
  readonly name = '24HMoney News Adapter';
  readonly capabilities: SourceCapabilities = {
    strategies: ['http'],
    contentTypes: ['news'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: true,
    supportsPagination: false,
    supportsDiscovery: true,
    supportsDetailFetch: true,
    access: {
      backgroundCollection: true,
      requiresAuth: false,
      accessStatus: 'supported',
      unsupportedReasons: {
        rss: '24hmoney.vn/rss returns HTTP 403 Forbidden and is not retried.',
        legacy_api:
          'Legacy mobile API endpoint returns HTTP 404 Not Found and is not used.',
        comment: 'No verified public API for comments is available.',
      },
    },
  };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;

  constructor(options: Money24hSourceAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: this.now(),
      message:
        '24HMoney category listing + JSON-LD ready. RSS returns 403 and legacy API returns 404.',
    };
  }

  async discover(
    context: CollectionContext,
  ): Promise<readonly SourceItemReference[]> {
    const feeds =
      context.scopeId === 'all'
        ? MONEY24H_DEFAULT_FEEDS
        : [resolveMoney24hFeed(context.scopeId)];

    const merged: SourceItemReference[] = [];
    const seenExternalIds = new Set<string>();
    const seenUrls = new Set<string>();

    for (const feed of feeds) {
      const html = await fetchHtml(this.fetchImpl, feed.url, context.signal);
      const entries = parseMoney24hListingHtml(html);
      for (const entry of entries) {
        if (
          seenExternalIds.has(entry.externalId) ||
          seenUrls.has(entry.canonicalUrl)
        ) {
          continue;
        }
        seenExternalIds.add(entry.externalId);
        seenUrls.add(entry.canonicalUrl);
        merged.push({
          sourceId: this.id,
          scopeId: context.scopeId,
          externalId: entry.externalId,
          type: 'news',
          canonicalUrl: entry.canonicalUrl,
          publishedAt: null,
          sourceUpdatedAt: null,
          revision: null,
        });
      }
    }

    const limit =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : merged.length;

    return merged.slice(0, limit);
  }

  async fetchDetail(
    reference: SourceItemReference,
    context: CollectionContext,
  ): Promise<RawSourceRecord> {
    if (!reference.canonicalUrl) {
      throw createStructuredError({
        code: 'MONEY24H_MISSING_URL',
        category: 'INVALID_PAYLOAD',
        message: '24HMoney item reference is missing canonicalUrl.',
        sourceId: this.id,
        retryable: false,
      });
    }

    const feed = resolveMoney24hFeed(context.scopeId);
    const html = await fetchHtml(
      this.fetchImpl,
      reference.canonicalUrl,
      context.signal,
    );
    const parsed = parseMoney24hArticleHtml(html, {
      externalId: reference.externalId,
      canonicalUrl: reference.canonicalUrl,
      category: feed.category,
    });
    const payload = money24hRawPayloadSchema.parse(parsed);

    return {
      sourceId: this.id,
      scopeId: context.scopeId,
      collectedAt: this.now(),
      collectionMode: context.mode,
      reference: {
        ...reference,
        externalId: payload.externalId,
        canonicalUrl: payload.canonicalUrl,
        publishedAt: payload.publishedAt,
        sourceUpdatedAt: payload.sourceUpdatedAt,
        revision: payload.sourceUpdatedAt ?? payload.publishedAt,
      },
      rawPayload: payload,
    };
  }

  async collect(context: CollectionContext): Promise<CollectionPageResult> {
    const refs = await this.discover(context);
    const rawRecords: RawSourceRecord[] = [];
    for (const ref of refs) {
      rawRecords.push(await this.fetchDetail(ref, context));
    }
    return {
      rawRecords,
      nextCursor: null,
      hasMore: false,
    };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    const parsed = money24hRawPayloadSchema.safeParse(rawRecord.rawPayload);
    if (!parsed.success) {
      throw createValidationError(
        'Invalid 24HMoney raw payload.',
        parsed.error,
        this.id,
      );
    }
    const payload = parsed.data;
    const key = payload.externalId ?? payload.canonicalUrl;

    return financialRecordSchema.parse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: `${this.id}:news:${key}`,
      sourceId: this.id,
      externalId: payload.externalId,
      type: 'news',
      title: payload.title,
      content: payload.content,
      canonicalUrl: payload.canonicalUrl,
      author: payload.authorName
        ? {
            externalId: null,
            displayName: payload.authorName,
            profileUrl: null,
          }
        : null,
      parentId: null,
      publishedAt: payload.publishedAt,
      sourceUpdatedAt: payload.sourceUpdatedAt,
      firstCollectedAt: rawRecord.collectedAt,
      lastCollectedAt: rawRecord.collectedAt,
      contentHash: `pending-${key}`,
      version: 1,
      metadata: {
        sourceBaseUrl: MONEY24H_BASE_URL,
        summary: payload.summary,
        contentCompleteness: payload.contentCompleteness,
        category: payload.category,
        tags: [...payload.tags],
        imageUrls: [...payload.imageUrls],
        isMock: false,
      },
    });
  }
}
