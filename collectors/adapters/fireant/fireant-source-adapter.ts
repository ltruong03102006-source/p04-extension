import { z } from 'zod';
import {
  RECORD_SCHEMA_VERSION,
  contentTypeSchema,
  financialRecordSchema,
  type FinancialRecord,
  type RawSourceRecord,
  type SourceItemReference,
} from '@/core/contracts';
import {
  createStructuredError,
  createValidationError,
  type StructuredError,
} from '@/core/errors';
import { isoUtcTimestampSchema, safeHttpUrlSchema } from '@/core/validation';
import type {
  CollectionContext,
  CollectionPageResult,
  DetailFetchableSourceAdapter,
  DiscoverableSourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '../../contracts';
import { parseFireantArticleHtml } from './fireant-article-parser';
import type { FireAntAuthProvider } from './fireant-auth-provider';
import { FireAntAuthorizedClient } from './fireant-authorized-client';
import {
  parseFireAntPopularSymbolsResponse,
  parseFireAntPostsResponse,
} from './fireant-community-parser';
import {
  FIREANT_BASE_URL,
  FIREANT_NEWS_SITEMAP_URL,
  FIREANT_SOURCE_ID,
} from './fireant-config';
import { parseFireantNewsSitemap } from './fireant-sitemap-parser';

export const FIREANT_POSTS_API_URL =
  'https://restv2.fireant.vn/posts?type=1&offset=0&limit=10';
export const FIREANT_POPULAR_SYMBOLS_API_URL =
  'https://restv2.fireant.vn/posts/popular-symbols/today?count=10';

export const fireantRawPayloadSchema = z
  .object({
    recordKind: z.enum(['news', 'post', 'market_data']),
    externalId: z.string().min(1).nullable(),
    canonicalUrl: safeHttpUrlSchema,
    title: z.string().nullable(),
    summary: z.string().nullable(),
    content: z.string().nullable(),
    contentCompleteness: z.enum(['full', 'summary_only']),
    authorId: z.string().min(1).nullable(),
    authorName: z.string().min(1).nullable(),
    publishedAt: isoUtcTimestampSchema.nullable(),
    sourceUpdatedAt: isoUtcTimestampSchema.nullable(),
    imageUrls: z.array(safeHttpUrlSchema),
    taggedSymbols: z.array(z.string().min(1)),
    mentionCount: z.number().nullable(),
    contentType: contentTypeSchema,
  })
  .strict();

export type FireantRawPayload = z.infer<typeof fireantRawPayloadSchema>;

export interface FireAntCapabilityDiagnostics {
  readonly httpStatus: number | null;
  readonly discoveredCount: number;
  readonly fetchedCount: number;
  readonly parsedCount: number;
  readonly invalidCount: number;
  readonly lastError: StructuredError | null;
  readonly lastSuccessAt: string | null;
}

export interface FireAntDiagnosticsSnapshot {
  readonly news: FireAntCapabilityDiagnostics;
  readonly communityPosts: FireAntCapabilityDiagnostics;
  readonly popularSymbols: FireAntCapabilityDiagnostics;
}

export interface FireantSourceAdapterOptions {
  readonly fetchImpl?: typeof fetch;
  readonly authProvider?: FireAntAuthProvider;
  readonly authorizedClient?: FireAntAuthorizedClient;
  readonly now?: () => string;
}

interface SitemapCacheState {
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly fingerprint: string | null;
}

const emptyDiagnostics = (): FireAntCapabilityDiagnostics => ({
  httpStatus: null,
  discoveredCount: 0,
  fetchedCount: 0,
  parsedCount: 0,
  invalidCount: 0,
  lastError: null,
  lastSuccessAt: null,
});

const computeFastContentFingerprint = (input: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a_${(hash >>> 0).toString(16).padStart(8, '0')}_${input.length}`;
};

const fetchPublicText = async (
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal,
): Promise<{ readonly status: number; readonly text: string }> => {
  const response = await fetchImpl(url, { signal });
  if (response.status === 429) {
    const retryAfterHeader = response.headers.get('Retry-After');
    const seconds = retryAfterHeader
      ? Number.parseInt(retryAfterHeader, 10)
      : Number.NaN;
    throw createStructuredError({
      code: 'FIREANT_RATE_LIMITED',
      category: 'RATE_LIMITED',
      message: `FireAnt returned HTTP 429 for ${url}.`,
      sourceId: FIREANT_SOURCE_ID,
      retryable: true,
      context: {
        retryAfterMs: Number.isFinite(seconds) ? seconds * 1000 : 60_000,
      },
    });
  }
  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 408;
    throw createStructuredError({
      code: `FIREANT_HTTP_${response.status}`,
      category: retryable ? 'SOURCE_UNAVAILABLE' : 'PERMISSION_DENIED',
      message: `FireAnt request failed with HTTP ${response.status}.`,
      sourceId: FIREANT_SOURCE_ID,
      retryable,
    });
  }
  return {
    status: response.status,
    text: await response.text(),
  };
};

interface SitemapFetchResult {
  readonly status: number;
  readonly notModified: boolean;
  readonly xml: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
}

const fetchSitemapConditional = async (
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal,
  cache: SitemapCacheState,
): Promise<SitemapFetchResult> => {
  const headers: Record<string, string> = {};
  if (cache.etag) {
    headers['If-None-Match'] = cache.etag;
  }
  if (cache.lastModified) {
    headers['If-Modified-Since'] = cache.lastModified;
  }
  const init: RequestInit =
    Object.keys(headers).length > 0 ? { signal, headers } : { signal };
  const response = await fetchImpl(url, init);
  if (response.status === 304) {
    return {
      status: 304,
      notModified: true,
      xml: '',
      etag: response.headers.get('ETag') ?? cache.etag,
      lastModified:
        response.headers.get('Last-Modified') ?? cache.lastModified,
    };
  }
  if (response.status === 429) {
    const retryAfterHeader = response.headers.get('Retry-After');
    const seconds = retryAfterHeader
      ? Number.parseInt(retryAfterHeader, 10)
      : Number.NaN;
    throw createStructuredError({
      code: 'FIREANT_RATE_LIMITED',
      category: 'RATE_LIMITED',
      message: `FireAnt returned HTTP 429 for ${url}.`,
      sourceId: FIREANT_SOURCE_ID,
      retryable: true,
      context: {
        retryAfterMs: Number.isFinite(seconds) ? seconds * 1000 : 60_000,
      },
    });
  }
  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 408;
    throw createStructuredError({
      code: `FIREANT_HTTP_${response.status}`,
      category: retryable ? 'SOURCE_UNAVAILABLE' : 'PERMISSION_DENIED',
      message: `FireAnt request failed with HTTP ${response.status}.`,
      sourceId: FIREANT_SOURCE_ID,
      retryable,
    });
  }
  return {
    status: response.status,
    notModified: false,
    xml: await response.text(),
    etag: response.headers.get('ETag'),
    lastModified: response.headers.get('Last-Modified'),
  };
};

export class FireantSourceAdapter
  implements DiscoverableSourceAdapter, DetailFetchableSourceAdapter
{
  readonly id = FIREANT_SOURCE_ID;
  readonly name = 'FireAnt News Adapter';
  readonly capabilities: SourceCapabilities = {
    strategies: ['http', 'api'],
    contentTypes: ['news', 'post', 'market_data'],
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
        comment:
          'Community comments are out of scope and disallowed by robots.txt (/api/).',
      },
    },
  };

  private readonly fetchImpl: typeof fetch;
  private readonly authProvider: FireAntAuthProvider | null;
  private readonly authorizedClient: FireAntAuthorizedClient | null;
  private readonly now: () => string;

  private committedSitemap: SitemapCacheState = {
    etag: null,
    lastModified: null,
    fingerprint: null,
  };
  private pendingSitemap: SitemapCacheState | null = null;
  private pendingRetryRefs: SourceItemReference[] = [];
  private diagnostics: FireAntDiagnosticsSnapshot = {
    news: emptyDiagnostics(),
    communityPosts: emptyDiagnostics(),
    popularSymbols: emptyDiagnostics(),
  };

  constructor(options: FireantSourceAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.authProvider = options.authProvider ?? null;
    this.authorizedClient =
      options.authorizedClient ??
      (options.authProvider
        ? new FireAntAuthorizedClient({
            authProvider: options.authProvider,
            fetchImpl: this.fetchImpl,
          })
        : null);
    this.now = options.now ?? (() => new Date().toISOString());
  }

  getSitemapCacheState(): SitemapCacheState {
    return this.committedSitemap;
  }

  getDiagnostics(): FireAntDiagnosticsSnapshot {
    return this.diagnostics;
  }

  commitSitemapCache(): void {
    if (this.pendingSitemap && this.pendingRetryRefs.length === 0) {
      this.committedSitemap = this.pendingSitemap;
      this.pendingSitemap = null;
    }
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: this.now(),
      message:
        'FireAnt public news sitemap + JSON-LD ready. Authorized API enabled when connected.',
    };
  }

  async discover(
    context: CollectionContext,
  ): Promise<readonly SourceItemReference[]> {
    const result = await fetchSitemapConditional(
      this.fetchImpl,
      FIREANT_NEWS_SITEMAP_URL,
      context.signal,
      this.committedSitemap,
    );

    if (result.notModified) {
      this.diagnostics = {
        ...this.diagnostics,
        news: {
          ...this.diagnostics.news,
          httpStatus: 304,
        },
      };
      return this.pendingRetryRefs.length > 0 ? [...this.pendingRetryRefs] : [];
    }

    const fingerprint = computeFastContentFingerprint(result.xml);
    if (
      this.committedSitemap.fingerprint !== null &&
      this.committedSitemap.fingerprint === fingerprint
    ) {
      this.diagnostics = {
        ...this.diagnostics,
        news: {
          ...this.diagnostics.news,
          httpStatus: result.status,
        },
      };
      return this.pendingRetryRefs.length > 0 ? [...this.pendingRetryRefs] : [];
    }

    const entries = [...parseFireantNewsSitemap(result.xml)].sort(
      (left, right) => {
        const leftMs = left.publishedAt ? Date.parse(left.publishedAt) : 0;
        const rightMs = right.publishedAt ? Date.parse(right.publishedAt) : 0;
        return rightMs - leftMs;
      },
    );

    this.pendingSitemap = {
      etag: result.etag,
      lastModified: result.lastModified,
      fingerprint,
    };

    const limit =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : entries.length;

    const refs: SourceItemReference[] = entries.slice(0, limit).map((entry) => ({
      sourceId: this.id,
      scopeId: context.scopeId,
      externalId: entry.externalId,
      type: 'news',
      canonicalUrl: entry.canonicalUrl,
      publishedAt: entry.publishedAt,
      sourceUpdatedAt: null,
      revision: entry.publishedAt,
    }));

    this.diagnostics = {
      ...this.diagnostics,
      news: {
        ...this.diagnostics.news,
        httpStatus: result.status,
        discoveredCount: refs.length,
        lastError: null,
      },
    };

    return refs;
  }

  async fetchDetail(
    reference: SourceItemReference,
    context: CollectionContext,
  ): Promise<RawSourceRecord> {
    if (!reference.canonicalUrl) {
      throw createStructuredError({
        code: 'FIREANT_MISSING_URL',
        category: 'INVALID_PAYLOAD',
        message: 'FireAnt item reference is missing canonicalUrl.',
        sourceId: this.id,
        retryable: false,
      });
    }

    const { text: html } = await fetchPublicText(
      this.fetchImpl,
      reference.canonicalUrl,
      context.signal,
    );
    const parsed = parseFireantArticleHtml(html, {
      externalId: reference.externalId,
      canonicalUrl: reference.canonicalUrl,
      publishedAt: reference.publishedAt,
    });
    const payload = fireantRawPayloadSchema.parse({
      ...parsed,
      recordKind: 'news',
      contentType: 'news',
      mentionCount: null,
    });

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

  private async collectAuthorizedCapabilities(
    context: CollectionContext,
  ): Promise<readonly RawSourceRecord[]> {
    if (!this.authProvider || !this.authorizedClient) {
      return [];
    }
    const authSnapshot = await this.authProvider.getStatusSnapshot();
    if (!authSnapshot.connected) {
      return [];
    }

    const collectedAt = this.now();
    const dateKey = collectedAt.slice(0, 10);
    const records: RawSourceRecord[] = [];

    try {
      const postsJson = await this.authorizedClient.requestJson(
        FIREANT_POSTS_API_URL,
        context.signal,
      );
      const parsedPosts = parseFireAntPostsResponse(postsJson);
      for (const post of parsedPosts.items) {
        const payload = fireantRawPayloadSchema.parse({
          recordKind: 'post',
          contentType: 'post',
          externalId: post.externalId,
          canonicalUrl: post.canonicalUrl,
          title: post.title,
          summary: null,
          content: post.content,
          contentCompleteness: 'full',
          authorId: post.authorId,
          authorName: post.authorName,
          publishedAt: post.publishedAt,
          sourceUpdatedAt: post.sourceUpdatedAt,
          imageUrls: [],
          taggedSymbols: [...post.taggedSymbols],
          mentionCount: null,
        });
        records.push({
          sourceId: this.id,
          scopeId: context.scopeId,
          collectedAt,
          collectionMode: context.mode,
          reference: {
            sourceId: this.id,
            scopeId: context.scopeId,
            externalId: post.externalId,
            type: 'post',
            canonicalUrl: post.canonicalUrl,
            publishedAt: post.publishedAt,
            sourceUpdatedAt: post.sourceUpdatedAt,
            revision: post.sourceUpdatedAt ?? post.publishedAt,
          },
          rawPayload: payload,
        });
      }
      this.diagnostics = {
        ...this.diagnostics,
        communityPosts: {
          httpStatus: 200,
          discoveredCount: parsedPosts.items.length + parsedPosts.invalidCount,
          fetchedCount: parsedPosts.items.length + parsedPosts.invalidCount,
          parsedCount: parsedPosts.items.length,
          invalidCount: parsedPosts.invalidCount,
          lastError: null,
          lastSuccessAt: collectedAt,
        },
      };
    } catch (error) {
      const structured =
        error && typeof error === 'object' && 'code' in error && 'message' in error
          ? (error as StructuredError)
          : createStructuredError({
              code: 'FIREANT_POSTS_ERROR',
              category: 'SOURCE_UNAVAILABLE',
              message:
                error instanceof Error
                  ? error.message
                  : 'Failed to collect FireAnt community posts.',
              sourceId: this.id,
              retryable: false,
            });
      this.diagnostics = {
        ...this.diagnostics,
        communityPosts: {
          ...this.diagnostics.communityPosts,
          lastError: structured,
        },
      };
    }

    try {
      const symbolsJson = await this.authorizedClient.requestJson(
        FIREANT_POPULAR_SYMBOLS_API_URL,
        context.signal,
      );
      const parsedSymbols = parseFireAntPopularSymbolsResponse(
        symbolsJson,
        dateKey,
      );
      for (const sym of parsedSymbols.items) {
        const payload = fireantRawPayloadSchema.parse({
          recordKind: 'market_data',
          contentType: 'market_data',
          externalId: sym.externalId,
          canonicalUrl: sym.canonicalUrl,
          title: sym.title,
          summary: null,
          content: sym.content,
          contentCompleteness: 'full',
          authorId: null,
          authorName: null,
          publishedAt: collectedAt,
          sourceUpdatedAt: null,
          imageUrls: [],
          taggedSymbols: [sym.symbol],
          mentionCount: sym.mentionCount,
        });
        records.push({
          sourceId: this.id,
          scopeId: context.scopeId,
          collectedAt,
          collectionMode: context.mode,
          reference: {
            sourceId: this.id,
            scopeId: context.scopeId,
            externalId: sym.externalId,
            type: 'market_data',
            canonicalUrl: sym.canonicalUrl,
            publishedAt: collectedAt,
            sourceUpdatedAt: null,
            revision: dateKey,
          },
          rawPayload: payload,
        });
      }
      this.diagnostics = {
        ...this.diagnostics,
        popularSymbols: {
          httpStatus: 200,
          discoveredCount:
            parsedSymbols.items.length + parsedSymbols.invalidCount,
          fetchedCount:
            parsedSymbols.items.length + parsedSymbols.invalidCount,
          parsedCount: parsedSymbols.items.length,
          invalidCount: parsedSymbols.invalidCount,
          lastError: null,
          lastSuccessAt: collectedAt,
        },
      };
    } catch (error) {
      const structured =
        error && typeof error === 'object' && 'code' in error && 'message' in error
          ? (error as StructuredError)
          : createStructuredError({
              code: 'FIREANT_SYMBOLS_ERROR',
              category: 'SOURCE_UNAVAILABLE',
              message:
                error instanceof Error
                  ? error.message
                  : 'Failed to collect FireAnt popular symbols.',
              sourceId: this.id,
              retryable: false,
            });
      this.diagnostics = {
        ...this.diagnostics,
        popularSymbols: {
          ...this.diagnostics.popularSymbols,
          lastError: structured,
        },
      };
    }

    return records;
  }

  async collect(context: CollectionContext): Promise<CollectionPageResult> {
    const rawRecords: RawSourceRecord[] = [];
    const failedRefs: SourceItemReference[] = [];
    let lastNewsError: StructuredError | null = null;
    let fetchedNewsCount = 0;

    try {
      const refs = await this.discover(context);
      for (const ref of refs) {
        if (context.signal.aborted) {
          failedRefs.push(ref);
          continue;
        }
        try {
          rawRecords.push(await this.fetchDetail(ref, context));
          fetchedNewsCount += 1;
        } catch (error) {
          failedRefs.push(ref);
          lastNewsError =
            error && typeof error === 'object' && 'code' in error && 'message' in error
              ? (error as StructuredError)
              : createStructuredError({
                  code: 'FIREANT_DETAIL_FAILED',
                  category: 'SOURCE_UNAVAILABLE',
                  message:
                    error instanceof Error
                      ? error.message
                      : 'Failed to fetch FireAnt article detail.',
                  sourceId: this.id,
                  retryable: true,
                });
        }
      }
      this.pendingRetryRefs = failedRefs;
      this.diagnostics = {
        ...this.diagnostics,
        news: {
          ...this.diagnostics.news,
          fetchedCount: fetchedNewsCount,
          parsedCount: fetchedNewsCount,
          invalidCount: failedRefs.length,
          lastError: lastNewsError,
          ...(fetchedNewsCount > 0 ? { lastSuccessAt: this.now() } : {}),
        },
      };
      if (failedRefs.length === 0) {
        this.commitSitemapCache();
      }
    } catch (error) {
      lastNewsError =
        error && typeof error === 'object' && 'code' in error && 'message' in error
          ? (error as StructuredError)
          : createStructuredError({
              code: 'FIREANT_NEWS_ERROR',
              category: 'SOURCE_UNAVAILABLE',
              message:
                error instanceof Error
                  ? error.message
                  : 'FireAnt news collection failed.',
              sourceId: this.id,
              retryable: true,
            });
      this.diagnostics = {
        ...this.diagnostics,
        news: {
          ...this.diagnostics.news,
          lastError: lastNewsError,
        },
      };
    }

    const authorizedRecords = await this.collectAuthorizedCapabilities(context);
    rawRecords.push(...authorizedRecords);

    return {
      rawRecords,
      nextCursor: null,
      hasMore: false,
    };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    const parsed = fireantRawPayloadSchema.safeParse(rawRecord.rawPayload);
    if (!parsed.success) {
      throw createValidationError(
        'Invalid FireAnt raw payload.',
        parsed.error,
        this.id,
      );
    }
    const payload = parsed.data;
    const type = payload.contentType ?? payload.recordKind ?? 'news';
    const key = payload.externalId ?? payload.canonicalUrl;

    return financialRecordSchema.parse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: `${this.id}:${type}:${key}`,
      sourceId: this.id,
      externalId: payload.externalId,
      type,
      title: payload.title,
      content: payload.content,
      canonicalUrl: payload.canonicalUrl,
      author:
        payload.authorName || payload.authorId
          ? {
              externalId: payload.authorId ?? null,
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
        sourceBaseUrl: FIREANT_BASE_URL,
        summary: payload.summary,
        contentCompleteness: payload.contentCompleteness,
        imageUrls: [...payload.imageUrls],
        taggedSymbols: [...payload.taggedSymbols],
        mentionCount: payload.mentionCount,
        isMock: false,
      },
    });
  }
}
