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
import { parseFireantArticleHtml } from './fireant-article-parser';
import {
  FIREANT_BASE_URL,
  FIREANT_NEWS_SITEMAP_URL,
  FIREANT_SOURCE_ID,
} from './fireant-config';
import { parseFireantNewsSitemap } from './fireant-sitemap-parser';

export const fireantRawPayloadSchema = z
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
    imageUrls: z.array(safeHttpUrlSchema),
  })
  .strict();

export type FireantRawPayload = z.infer<typeof fireantRawPayloadSchema>;

export interface FireantSourceAdapterOptions {
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => string;
}

const fetchText = async (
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
      code: 'FIREANT_RATE_LIMITED',
      category: 'RATE_LIMITED',
      message: `FireAnt returned HTTP 429 for ${url}.`,
      sourceId: FIREANT_SOURCE_ID,
      retryable: true,
      context: { retryAfterMs: Number.isFinite(seconds) ? seconds * 1000 : 60_000 },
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
  return response.text();
};

const computeFastContentFingerprint = (input: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a_${(hash >>> 0).toString(16).padStart(8, '0')}_${input.length}`;
};

interface SitemapFetchResult {
  readonly notModified: boolean;
  readonly xml: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
}

const fetchSitemapConditional = async (
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal,
  cache: {
    readonly etag: string | null;
    readonly lastModified: string | null;
  },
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
        post: 'restv2.fireant.vn/posts returns HTTP 401 Unauthorized; auth is not bypassed.',
        comment:
          'Community comments require authenticated API access and are disallowed by robots.txt (/api/).',
      },
    },
  };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;
  private sitemapEtag: string | null = null;
  private sitemapLastModified: string | null = null;
  private lastSitemapFingerprint: string | null = null;

  constructor(options: FireantSourceAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => new Date().toISOString());
  }

  getSitemapCacheState(): {
    readonly etag: string | null;
    readonly lastModified: string | null;
    readonly fingerprint: string | null;
  } {
    return {
      etag: this.sitemapEtag,
      lastModified: this.sitemapLastModified,
      fingerprint: this.lastSitemapFingerprint,
    };
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: this.now(),
      message:
        'FireAnt public news sitemap (ETag/304 + fingerprint) + JSON-LD ready. Community/API require auth.',
    };
  }

  async discover(
    context: CollectionContext,
  ): Promise<readonly SourceItemReference[]> {
    const result = await fetchSitemapConditional(
      this.fetchImpl,
      FIREANT_NEWS_SITEMAP_URL,
      context.signal,
      {
        etag: this.sitemapEtag,
        lastModified: this.sitemapLastModified,
      },
    );

    if (result.etag !== null) {
      this.sitemapEtag = result.etag;
    }
    if (result.lastModified !== null) {
      this.sitemapLastModified = result.lastModified;
    }

    if (result.notModified) {
      return [];
    }

    const fingerprint = computeFastContentFingerprint(result.xml);
    if (
      this.lastSitemapFingerprint !== null &&
      this.lastSitemapFingerprint === fingerprint
    ) {
      return [];
    }

    const entries = parseFireantNewsSitemap(result.xml);
    this.lastSitemapFingerprint = fingerprint;

    const limit =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : entries.length;

    return entries.slice(0, limit).map((entry) => ({
      sourceId: this.id,
      scopeId: context.scopeId,
      externalId: entry.externalId,
      type: 'news',
      canonicalUrl: entry.canonicalUrl,
      publishedAt: entry.publishedAt,
      sourceUpdatedAt: null,
      revision: entry.publishedAt,
    }));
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

    const html = await fetchText(
      this.fetchImpl,
      reference.canonicalUrl,
      context.signal,
    );
    const parsed = parseFireantArticleHtml(html, {
      externalId: reference.externalId,
      canonicalUrl: reference.canonicalUrl,
      publishedAt: reference.publishedAt,
    });
    const payload = fireantRawPayloadSchema.parse(parsed);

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
    const parsed = fireantRawPayloadSchema.safeParse(rawRecord.rawPayload);
    if (!parsed.success) {
      throw createValidationError(
        'Invalid FireAnt raw payload.',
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
        sourceBaseUrl: FIREANT_BASE_URL,
        summary: payload.summary,
        contentCompleteness: payload.contentCompleteness,
        imageUrls: [...payload.imageUrls],
        isMock: false,
      },
    });
  }
}
