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
import { parseCafefArticleHtml } from './cafef-article-parser';
import {
  CAFEF_BASE_URL,
  CAFEF_SOURCE_ID,
  resolveCafefFeed,
} from './cafef-config';
import { parseCafefRss } from './cafef-rss-parser';

export const cafefRawPayloadSchema = z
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

export type CafefRawPayload = z.infer<typeof cafefRawPayloadSchema>;

export interface CafefSourceAdapterOptions {
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => string;
}

const checkHttpResponse = async (
  response: Response,
  url: string,
): Promise<string> => {
  if (response.status === 429) {
    const retryAfterHeader = response.headers.get('Retry-After');
    const parsedSeconds = retryAfterHeader
      ? Number.parseInt(retryAfterHeader, 10)
      : Number.NaN;
    const retryAfterMs = Number.isFinite(parsedSeconds)
      ? parsedSeconds * 1000
      : 60_000;
    throw createStructuredError({
      code: 'CAFEF_RATE_LIMITED',
      category: 'RATE_LIMITED',
      message: `CafeF returned HTTP 429 for ${url}.`,
      sourceId: CAFEF_SOURCE_ID,
      retryable: true,
      context: { retryAfterMs },
    });
  }
  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 408;
    throw createStructuredError({
      code: `CAFEF_HTTP_${response.status}`,
      category: retryable ? 'SOURCE_UNAVAILABLE' : 'PERMISSION_DENIED',
      message: `CafeF request failed with HTTP ${response.status}.`,
      sourceId: CAFEF_SOURCE_ID,
      retryable,
    });
  }
  return response.text();
};

export class CafefSourceAdapter
  implements DiscoverableSourceAdapter, DetailFetchableSourceAdapter
{
  readonly id = CAFEF_SOURCE_ID;
  readonly name = 'CafeF News Adapter';
  readonly capabilities: SourceCapabilities = {
    strategies: ['rss', 'http'],
    contentTypes: ['news'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: true,
    supportsPagination: false,
    supportsDiscovery: true,
    supportsDetailFetch: true,
  };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;

  constructor(options: CafefSourceAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: this.now(),
      message: 'CafeF RSS + JSON-LD article adapter ready.',
    };
  }

  async discover(
    context: CollectionContext,
  ): Promise<readonly SourceItemReference[]> {
    const feed = resolveCafefFeed(context.scopeId);
    const response = await this.fetchImpl(feed.rssUrl, {
      signal: context.signal,
    });
    const xml = await checkHttpResponse(response, feed.rssUrl);
    const items = parseCafefRss(xml, feed.scopeId);
    const limit =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : items.length;

    return items.slice(0, limit).map((item) => ({
      sourceId: this.id,
      scopeId: context.scopeId,
      externalId: item.externalId,
      type: 'news',
      canonicalUrl: item.canonicalUrl,
      publishedAt: item.publishedAt,
      sourceUpdatedAt: null,
      revision: item.publishedAt,
    }));
  }

  async fetchDetail(
    reference: SourceItemReference,
    context: CollectionContext,
  ): Promise<RawSourceRecord> {
    if (!reference.canonicalUrl) {
      throw createStructuredError({
        code: 'CAFEF_MISSING_URL',
        category: 'INVALID_PAYLOAD',
        message: 'CafeF item reference is missing canonicalUrl.',
        sourceId: this.id,
        retryable: false,
      });
    }

    const feed = resolveCafefFeed(context.scopeId);
    const response = await this.fetchImpl(reference.canonicalUrl, {
      signal: context.signal,
    });
    const html = await checkHttpResponse(response, reference.canonicalUrl);
    const parsed = parseCafefArticleHtml(html, {
      externalId: reference.externalId,
      canonicalUrl: reference.canonicalUrl,
      publishedAt: reference.publishedAt,
      category: feed.category,
    });

    const payload: CafefRawPayload = cafefRawPayloadSchema.parse(parsed);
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
    const parsed = cafefRawPayloadSchema.safeParse(rawRecord.rawPayload);
    if (!parsed.success) {
      throw createValidationError(
        'Invalid CafeF raw payload.',
        parsed.error,
        this.id,
      );
    }

    const payload = parsed.data;
    const identityToken = payload.externalId ?? payload.canonicalUrl;
    const temporaryId = `${this.id}:news:${identityToken}`;

    return financialRecordSchema.parse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: temporaryId,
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
      contentHash: `pending-${identityToken}`,
      version: 1,
      metadata: {
        sourceBaseUrl: CAFEF_BASE_URL,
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
