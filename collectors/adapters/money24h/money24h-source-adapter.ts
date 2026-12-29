import { z } from 'zod';
import {
  RECORD_SCHEMA_VERSION,
  contentTypeSchema,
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
import {
  MONEY24H_ACADEMY_URL,
  MONEY24H_ARTICLE_DETAIL_URL,
  MONEY24H_ENTERPRISE_NEWS_URL,
  MONEY24H_KOL_POSTS_URL,
  MONEY24H_TOP_COMMENT_URL,
  MONEY24H_TOP_HOT_URL,
  parseMoney24hArticleDetailResponse,
  parseMoney24hArticleFeedResponse,
  type Money24hFeedName,
  type ParsedMoney24hApiArticle,
} from './money24h-api-parser';
import {
  MONEY24H_ARTICLE_COMMENTS_API_URL,
  parseMoney24hArticleCommentsResponse,
} from './money24h-article-comments-parser';
import { parseMoney24hArticleHtml } from './money24h-article-parser';
import {
  MONEY24H_COMMENTS_API_URL,
  parseMoney24hCommentsResponse,
} from './money24h-comments-parser';
import {
  MONEY24H_BASE_URL,
  MONEY24H_DEFAULT_FEEDS,
  MONEY24H_SOURCE_ID,
  resolveMoney24hFeed,
} from './money24h-config';
import { parseMoney24hListingHtml } from './money24h-listing-parser';
import {
  MONEY24H_COMMUNITY_FEED_URL,
  MONEY24H_SHORTS_FEED_URL,
  parseMoney24hCommunityFeedResponse,
  parseMoney24hShortsFeedResponse,
  type ParsedMoney24hSocialItem,
} from './money24h-social-parser';

export const money24hRawPayloadSchema = z
  .object({
    contentType: contentTypeSchema,
    externalId: z.string().min(1).nullable(),
    canonicalUrl: safeHttpUrlSchema.nullable(),
    title: z.string().nullable(),
    summary: z.string().nullable(),
    content: z.string().nullable(),
    contentCompleteness: z.enum(['full', 'summary_only']),
    authorId: z.string().min(1).nullable(),
    authorName: z.string().min(1).nullable(),
    publishedAt: isoUtcTimestampSchema.nullable(),
    sourceUpdatedAt: isoUtcTimestampSchema.nullable(),
    category: z.string().min(1).nullable(),
    tags: z.array(z.string().min(1)),
    imageUrls: z.array(safeHttpUrlSchema),
    likeCount: z.number().int().nonnegative().nullable(),
    commentCount: z.number().int().nonnegative().nullable(),
    shareCount: z.number().int().nonnegative().nullable(),
    viewCount: z.number().int().nonnegative().nullable(),
    ticker: z.string().min(1).nullable(),
    taggedSymbols: z.array(z.string().min(1)),
    feeds: z.array(z.string().min(1)),
    rawProfileCode: z.string().min(1).nullable(),
    newId: z.string().min(1).nullable(),
    fkProfile: z.string().min(1).nullable(),
    commentKind: z
      .enum(['stock_comment', 'article_comment', 'reply'])
      .nullable(),
    articleExternalId: z.string().min(1).nullable(),
    parentCommentExternalId: z.string().min(1).nullable(),
    replyDepth: z.number().int().nonnegative().nullable(),
    articleType: z.string().min(1).nullable().default(null),
    contentFormat: z.enum(['article', 'short']).nullable().default(null),
    videoUrls: z.array(safeHttpUrlSchema).default([]),
    shortsDuration: z.number().int().nonnegative().nullable().default(null),
    categoryId: z.string().min(1).nullable().default(null),
    authorPosition: z.array(z.string().min(1)).default([]),
    authorRank: z.string().min(1).nullable().default(null),
    itemType: z.string().min(1).nullable().default(null),
  })
  .strict();

export type Money24hRawPayload = z.infer<typeof money24hRawPayloadSchema>;

export interface Money24hSourceAdapterOptions {
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => string;
  readonly defaultCommentsLimit?: number;
  readonly defaultArticleCommentsLimit?: number;
  readonly maxArticlesForComments?: number;
}

const fetchResponse = async (
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal,
): Promise<Response> => {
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
      context: {
        retryAfterMs: Number.isFinite(seconds) ? seconds * 1000 : 60_000,
      },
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
  return response;
};

export class Money24hSourceAdapter
  implements DiscoverableSourceAdapter, DetailFetchableSourceAdapter
{
  readonly id = MONEY24H_SOURCE_ID;
  readonly name = '24HMoney News Adapter';
  readonly capabilities: SourceCapabilities = {
    strategies: ['http', 'api'],
    contentTypes: ['news', 'post', 'comment'],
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
      },
    },
  };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;
  private readonly defaultCommentsLimit: number;
  private readonly defaultArticleCommentsLimit: number;
  private readonly maxArticlesForComments: number;
  private readonly cachedComments = new Map<string, RawSourceRecord>();
  private readonly cachedSocialItems = new Map<
    string,
    { readonly record: RawSourceRecord; readonly feeds: Set<string> }
  >();
  private readonly cachedFeedArticles = new Map<
    string,
    { readonly article: ParsedMoney24hApiArticle; readonly feeds: Set<string> }
  >();

  constructor(options: Money24hSourceAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => new Date().toISOString());
    this.defaultCommentsLimit = options.defaultCommentsLimit ?? 5;
    this.defaultArticleCommentsLimit =
      options.defaultArticleCommentsLimit ?? 10;
    this.maxArticlesForComments = options.maxArticlesForComments ?? 5;
  }

  private toApiRawRecord(
    article: ParsedMoney24hApiArticle,
    feeds: readonly string[],
    scopeId: string,
    collectedAt: string,
  ): RawSourceRecord {
    const payload: Money24hRawPayload = money24hRawPayloadSchema.parse({
      contentType: 'news',
      externalId: article.externalId,
      canonicalUrl: article.canonicalUrl,
      title: article.title,
      summary: article.summary,
      content: article.content,
      contentCompleteness: article.contentCompleteness,
      authorId: article.authorId,
      authorName: article.authorName,
      publishedAt: article.publishedAt,
      sourceUpdatedAt: null,
      category: article.category,
      tags: [...article.taggedSymbols],
      imageUrls: [...article.imageUrls],
      likeCount: article.likeCount,
      commentCount: article.commentCount,
      shareCount: article.shareCount,
      viewCount: article.viewCount,
      ticker: article.taggedSymbols[0] ?? null,
      taggedSymbols: [...article.taggedSymbols],
      feeds: [...feeds],
      rawProfileCode: null,
      newId: null,
      fkProfile: null,
      commentKind: null,
      articleExternalId: null,
      parentCommentExternalId: null,
      replyDepth: null,
    });
    return {
      sourceId: this.id,
      scopeId,
      collectedAt,
      collectionMode: 'incremental',
      reference: {
        sourceId: this.id,
        scopeId,
        externalId: article.externalId,
        type: 'news',
        canonicalUrl: article.canonicalUrl,
        publishedAt: article.publishedAt,
        sourceUpdatedAt: null,
        revision: article.publishedAt,
      },
      rawPayload: payload,
    };
  }

  async collectPublicFeeds(options: {
    readonly scopeId?: string;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly references: readonly SourceItemReference[];
    readonly countByFeed: Record<string, number>;
    readonly invalidCount: number;
  }> {
    const feedUrls: readonly {
      readonly feed: Money24hFeedName;
      readonly url: string;
    }[] = [
      { feed: 'enterprise_news', url: MONEY24H_ENTERPRISE_NEWS_URL },
      { feed: 'kol', url: MONEY24H_KOL_POSTS_URL },
      { feed: 'top_hot', url: MONEY24H_TOP_HOT_URL },
      { feed: 'top_comment', url: MONEY24H_TOP_COMMENT_URL },
      { feed: 'academy', url: MONEY24H_ACADEMY_URL },
    ];

    this.cachedFeedArticles.clear();
    const countByFeed: Record<string, number> = {};
    let invalidCount = 0;

    for (const target of feedUrls) {
      try {
        const response = await fetchResponse(
          this.fetchImpl,
          target.url,
          options.signal,
        );
        const json: unknown = await response.json();
        const parsed = parseMoney24hArticleFeedResponse(json, target.feed);
        countByFeed[target.feed] = parsed.items.length;
        invalidCount += parsed.invalidCount;
        for (const item of parsed.items) {
          const existing = this.cachedFeedArticles.get(item.externalId);
          if (existing) {
            existing.feeds.add(target.feed);
            if (
              existing.article.contentCompleteness !== 'full' &&
              item.contentCompleteness === 'full'
            ) {
              this.cachedFeedArticles.set(item.externalId, {
                article: item,
                feeds: existing.feeds,
              });
            }
          } else {
            this.cachedFeedArticles.set(item.externalId, {
              article: item,
              feeds: new Set([target.feed]),
            });
          }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw error;
        }
        countByFeed[target.feed] = 0;
      }
    }

    const scopeId = options.scopeId ?? 'all-public-feeds';
    const references: SourceItemReference[] = [];
    for (const entry of this.cachedFeedArticles.values()) {
      references.push({
        sourceId: this.id,
        scopeId,
        externalId: entry.article.externalId,
        type: 'news',
        canonicalUrl: entry.article.canonicalUrl,
        publishedAt: entry.article.publishedAt,
        sourceUpdatedAt: null,
        revision: entry.article.publishedAt,
      });
    }

    return {
      references,
      countByFeed,
      invalidCount,
    };
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: this.now(),
      message:
        '24HMoney category listing + JSON-LD news and public stock comments API ready.',
    };
  }

  async collectStockComments(options: {
    readonly limit?: number;
    readonly scopeId?: string;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly rawRecords: readonly RawSourceRecord[];
    readonly invalidCount: number;
  }> {
    const limit = Math.min(
      50,
      Math.max(1, options.limit ?? this.defaultCommentsLimit),
    );
    const url = `${MONEY24H_COMMENTS_API_URL}?c_num_row_per_page=${limit}`;
    const response = await fetchResponse(this.fetchImpl, url, options.signal);
    const json: unknown = await response.json();
    const parsed = parseMoney24hCommentsResponse(json);
    const collectedAt = this.now();
    const scopeId = options.scopeId ?? 'stock-comments';

    const rawRecords: RawSourceRecord[] = parsed.items.map((comment) => {
      const payload: Money24hRawPayload = money24hRawPayloadSchema.parse({
        contentType: 'comment',
        externalId: comment.externalId,
        canonicalUrl: null,
        title: comment.ticker ? `Bình luận ${comment.ticker}` : 'Bình luận cổ phiếu',
        summary: null,
        content: comment.content,
        contentCompleteness: 'full',
        authorId: comment.authorId,
        authorName: comment.authorName,
        publishedAt: comment.publishedAt,
        sourceUpdatedAt: null,
        category: null,
        tags: comment.ticker ? [comment.ticker] : [],
        imageUrls: [],
        likeCount: comment.likeCount,
        commentCount: null,
        shareCount: null,
        viewCount: null,
        ticker: comment.ticker,
        taggedSymbols: comment.ticker ? [comment.ticker] : [],
        feeds: ['stock_comments'],
        rawProfileCode: comment.rawProfileCode,
        newId: comment.newId,
        fkProfile: comment.fkProfile,
        commentKind: 'stock_comment',
        articleExternalId: null,
        parentCommentExternalId: null,
        replyDepth: 0,
      });

      return {
        sourceId: this.id,
        scopeId,
        collectedAt,
        collectionMode: 'incremental',
        reference: {
          sourceId: this.id,
          scopeId,
          externalId: comment.externalId,
          type: 'comment',
          canonicalUrl: null,
          publishedAt: comment.publishedAt,
          sourceUpdatedAt: null,
          revision: comment.publishedAt,
        },
        rawPayload: payload,
      };
    });

    return {
      rawRecords,
      invalidCount: parsed.invalidCount,
    };
  }

  async collectArticleComments(options: {
    readonly articleId: string;
    readonly limit?: number;
    readonly scopeId?: string;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly rawRecords: readonly RawSourceRecord[];
    readonly invalidCount: number;
    readonly replyCount: number;
  }> {
    const articleId = options.articleId.trim();
    const limit = Math.min(
      50,
      Math.max(1, options.limit ?? this.defaultArticleCommentsLimit),
    );
    const url = `${MONEY24H_ARTICLE_COMMENTS_API_URL}?c_news_id=${encodeURIComponent(articleId)}&c_page=1&c_num_row_per_page=${limit}`;
    const response = await fetchResponse(this.fetchImpl, url, options.signal);
    const json: unknown = await response.json();
    const parsed = parseMoney24hArticleCommentsResponse(json, articleId);
    const collectedAt = this.now();
    const scopeId = options.scopeId ?? 'article-comments';

    const rawRecords: RawSourceRecord[] = parsed.items.map((comment) => {
      const payload: Money24hRawPayload = money24hRawPayloadSchema.parse({
        contentType: 'comment',
        externalId: comment.externalId,
        canonicalUrl: null,
        title:
          comment.commentKind === 'reply'
            ? `Phản hồi bình luận #${comment.parentCommentExternalId ?? ''}`.trim()
            : `Bình luận bài viết #${comment.articleExternalId}`,
        summary: null,
        content: comment.content,
        contentCompleteness: 'full',
        authorId: comment.authorId,
        authorName: comment.authorName,
        publishedAt: comment.publishedAt,
        sourceUpdatedAt: null,
        category: null,
        tags: [],
        imageUrls: [],
        likeCount: comment.likeCount,
        commentCount: comment.embeddedReplyCount,
        shareCount: null,
        viewCount: null,
        ticker: null,
        taggedSymbols: [],
        feeds: ['article_comments'],
        rawProfileCode: null,
        newId: comment.articleExternalId,
        fkProfile: null,
        commentKind: comment.commentKind,
        articleExternalId: comment.articleExternalId,
        parentCommentExternalId: comment.parentCommentExternalId,
        replyDepth: comment.depth,
      });

      return {
        sourceId: this.id,
        scopeId,
        collectedAt,
        collectionMode: 'incremental',
        reference: {
          sourceId: this.id,
          scopeId,
          externalId: comment.externalId,
          type: 'comment',
          canonicalUrl: null,
          publishedAt: comment.publishedAt,
          sourceUpdatedAt: null,
          revision: comment.publishedAt,
        },
        rawPayload: payload,
      };
    });

    return {
      rawRecords,
      invalidCount: parsed.invalidCount,
      replyCount: parsed.replyCount,
    };
  }

  private toSocialRawRecord(
    item: ParsedMoney24hSocialItem,
    feeds: readonly string[],
    scopeId: string,
    collectedAt: string,
  ): RawSourceRecord {
    const payload: Money24hRawPayload = money24hRawPayloadSchema.parse({
      contentType: item.contentType,
      externalId: item.externalId,
      canonicalUrl: item.canonicalUrl,
      title: item.title,
      summary: item.summary,
      content: item.content,
      contentCompleteness: item.contentCompleteness,
      authorId: item.authorId,
      authorName: item.authorName,
      publishedAt: item.publishedAt,
      sourceUpdatedAt: null,
      category: null,
      tags: [...item.taggedSymbols],
      imageUrls: [...item.imageUrls],
      likeCount: item.likeCount,
      commentCount: item.commentCount,
      shareCount: item.shareCount,
      viewCount: null,
      ticker: item.taggedSymbols[0] ?? null,
      taggedSymbols: [...item.taggedSymbols],
      feeds: [...feeds],
      rawProfileCode: null,
      newId: null,
      fkProfile: null,
      commentKind: null,
      articleExternalId: null,
      parentCommentExternalId: null,
      replyDepth: null,
      articleType: item.articleType,
      contentFormat: item.contentFormat,
      videoUrls: [...item.videoUrls],
      shortsDuration: item.shortsDuration,
      categoryId: item.categoryId,
      authorPosition: [...item.authorPosition],
      authorRank: item.authorRank,
      itemType: item.itemType,
    });

    return {
      sourceId: this.id,
      scopeId,
      collectedAt,
      collectionMode: 'incremental',
      reference: {
        sourceId: this.id,
        scopeId,
        externalId: item.externalId,
        type: item.contentType,
        canonicalUrl: item.canonicalUrl,
        publishedAt: item.publishedAt,
        sourceUpdatedAt: null,
        revision: item.publishedAt,
      },
      rawPayload: payload,
    };
  }

  async collectCommunityFeed(options: {
    readonly scopeId?: string;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly rawRecords: readonly RawSourceRecord[];
    readonly invalidCount: number;
  }> {
    const response = await fetchResponse(
      this.fetchImpl,
      MONEY24H_COMMUNITY_FEED_URL,
      options.signal,
    );
    const json: unknown = await response.json();
    const parsed = parseMoney24hCommunityFeedResponse(json);
    const scopeId = options.scopeId ?? 'community';
    const collectedAt = this.now();
    const rawRecords = parsed.items.map((item) =>
      this.toSocialRawRecord(item, ['community'], scopeId, collectedAt),
    );
    return { rawRecords, invalidCount: parsed.invalidCount };
  }

  async collectShortsFeed(options: {
    readonly scopeId?: string;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly rawRecords: readonly RawSourceRecord[];
    readonly invalidCount: number;
  }> {
    const response = await fetchResponse(
      this.fetchImpl,
      MONEY24H_SHORTS_FEED_URL,
      options.signal,
    );
    const json: unknown = await response.json();
    const parsed = parseMoney24hShortsFeedResponse(json);
    const scopeId = options.scopeId ?? 'shorts';
    const collectedAt = this.now();
    const rawRecords = parsed.items.map((item) =>
      this.toSocialRawRecord(item, ['shorts'], scopeId, collectedAt),
    );
    return { rawRecords, invalidCount: parsed.invalidCount };
  }

  async discover(
    context: CollectionContext,
  ): Promise<readonly SourceItemReference[]> {
    if (context.scopeId === 'community' || context.scopeId === 'shorts') {
      this.cachedSocialItems.clear();
      const result =
        context.scopeId === 'community'
          ? await this.collectCommunityFeed({
              scopeId: context.scopeId,
              signal: context.signal,
            })
          : await this.collectShortsFeed({
              scopeId: context.scopeId,
              signal: context.signal,
            });
      const refs: SourceItemReference[] = [];
      for (const record of result.rawRecords) {
        const extId = record.reference.externalId;
        if (extId) {
          this.cachedSocialItems.set(extId, {
            record,
            feeds: new Set([context.scopeId]),
          });
          refs.push(record.reference);
        }
      }
      const limit =
        context.limit !== null && context.limit >= 0
          ? context.limit
          : refs.length;
      return refs.slice(0, limit);
    }

    const merged: SourceItemReference[] = [];
    const seenExternalIds = new Set<string>();
    const seenUrls = new Set<string>();
    const socialRefs: SourceItemReference[] = [];
    this.cachedSocialItems.clear();
    let lastError: unknown = null;

    if (context.scopeId !== 'stock-comments') {
      try {
        const publicFeeds = await this.collectPublicFeeds({
          scopeId: context.scopeId,
          signal: context.signal,
        });
        for (const ref of publicFeeds.references) {
          const id = ref.externalId ?? ref.canonicalUrl ?? '';
          if (id && !seenExternalIds.has(id)) {
            seenExternalIds.add(id);
            if (ref.canonicalUrl) {
              seenUrls.add(ref.canonicalUrl);
            }
            merged.push(ref);
          }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw error;
        }
        lastError = error;
      }

      if (merged.length === 0) {
        const feeds =
          context.scopeId === 'all'
            ? MONEY24H_DEFAULT_FEEDS
            : [resolveMoney24hFeed(context.scopeId)];

        for (const feed of feeds) {
          try {
            const response = await fetchResponse(
              this.fetchImpl,
              feed.url,
              context.signal,
            );
            const html = await response.text();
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
          } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') {
              throw error;
            }
            lastError = error;
          }
        }
      }
    }

    const newsLimit =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : merged.length;
    const selectedNews =
      context.scopeId === 'stock-comments' ? [] : merged.slice(0, newsLimit);

    const stockCommentRefs: SourceItemReference[] = [];
    const articleCommentRefs: SourceItemReference[] = [];
    const seenCommentIds = new Set<string>();
    this.cachedComments.clear();

    if (context.scopeId.startsWith('article-comments:')) {
      const targetArticleId = context.scopeId
        .slice('article-comments:'.length)
        .trim();
      if (targetArticleId.length > 0) {
        try {
          const articleComments = await this.collectArticleComments({
            articleId: targetArticleId,
            limit: context.limit ?? this.defaultArticleCommentsLimit,
            scopeId: context.scopeId,
            signal: context.signal,
          });
          for (const record of articleComments.rawRecords) {
            const extId = record.reference.externalId;
            if (extId && !seenCommentIds.has(extId)) {
              seenCommentIds.add(extId);
              this.cachedComments.set(extId, record);
              articleCommentRefs.push(record.reference);
            }
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            throw error;
          }
          lastError = error;
        }
      }
      if (articleCommentRefs.length === 0 && lastError !== null) {
        throw lastError;
      }
      return articleCommentRefs;
    }

    try {
      const comments = await this.collectStockComments({
        limit:
          context.scopeId === 'stock-comments'
            ? (context.limit ?? this.defaultCommentsLimit)
            : this.defaultCommentsLimit,
        scopeId: context.scopeId,
        signal: context.signal,
      });
      for (const record of comments.rawRecords) {
        const extId = record.reference.externalId;
        if (extId && !seenCommentIds.has(extId)) {
          seenCommentIds.add(extId);
          this.cachedComments.set(extId, record);
          stockCommentRefs.push(record.reference);
        }
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw error;
      }
      lastError = error;
    }

    if (context.scopeId === 'stock-comments') {
      if (stockCommentRefs.length === 0 && lastError !== null) {
        throw lastError;
      }
      return stockCommentRefs;
    }

    try {
      const community = await this.collectCommunityFeed({
        scopeId: 'community',
        signal: context.signal,
      });
      for (const record of community.rawRecords) {
        const extId = record.reference.externalId;
        if (!extId) {
          continue;
        }
        const feedArticle = this.cachedFeedArticles.get(extId);
        if (feedArticle) {
          feedArticle.feeds.add('community');
          continue;
        }
        const existingSocial = this.cachedSocialItems.get(extId);
        if (existingSocial) {
          existingSocial.feeds.add('community');
          continue;
        }
        this.cachedSocialItems.set(extId, {
          record,
          feeds: new Set(['community']),
        });
        socialRefs.push(record.reference);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw error;
      }
    }

    try {
      const shorts = await this.collectShortsFeed({
        scopeId: 'shorts',
        signal: context.signal,
      });
      for (const record of shorts.rawRecords) {
        const extId = record.reference.externalId;
        if (!extId) {
          continue;
        }
        const feedArticle = this.cachedFeedArticles.get(extId);
        if (feedArticle) {
          feedArticle.feeds.add('shorts');
          continue;
        }
        const existingSocial = this.cachedSocialItems.get(extId);
        if (existingSocial) {
          existingSocial.feeds.add('shorts');
          continue;
        }
        this.cachedSocialItems.set(extId, {
          record,
          feeds: new Set(['shorts']),
        });
        socialRefs.push(record.reference);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw error;
      }
    }

    if (selectedNews.length > 0) {
      const articlesWithComments = selectedNews
        .filter((ref) => {
          if (!ref.externalId) {
            return false;
          }
          const feedEntry = this.cachedFeedArticles.get(ref.externalId);
          if (!feedEntry || feedEntry.article.commentCount === null) {
            return true;
          }
          return feedEntry.article.commentCount > 0;
        })
        .slice(0, this.maxArticlesForComments);

      for (const articleRef of articlesWithComments) {
        if (context.signal.aborted || !articleRef.externalId) {
          break;
        }
        try {
          const articleComments = await this.collectArticleComments({
            articleId: articleRef.externalId,
            limit: this.defaultArticleCommentsLimit,
            scopeId: `article-comments:${articleRef.externalId}`,
            signal: context.signal,
          });
          for (const record of articleComments.rawRecords) {
            const extId = record.reference.externalId;
            if (extId && !seenCommentIds.has(extId)) {
              seenCommentIds.add(extId);
              this.cachedComments.set(extId, record);
              articleCommentRefs.push(record.reference);
            }
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            throw error;
          }
        }
      }
    }

    const totalBudget =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : selectedNews.length +
          articleCommentRefs.length +
          stockCommentRefs.length;

    const reservedSocial = Math.min(
      socialRefs.length,
      Math.max(0, Math.floor(totalBudget * 0.3)),
    );
    const remainingAfterSocial = Math.max(0, totalBudget - reservedSocial);
    const reservedStock = Math.min(
      stockCommentRefs.length,
      Math.max(1, Math.floor(remainingAfterSocial * 0.2)),
    );
    const reservedArticleComments = Math.min(
      articleCommentRefs.length,
      Math.max(0, Math.floor(remainingAfterSocial * 0.35)),
    );
    const newsBudget = Math.min(
      selectedNews.length,
      Math.max(0, remainingAfterSocial - reservedStock - reservedArticleComments),
    );
    const remainingAfterNews = Math.max(
      0,
      remainingAfterSocial -
        newsBudget -
        reservedStock -
        reservedArticleComments,
    );
    const articleCommentSlice = articleCommentRefs.slice(
      0,
      reservedArticleComments + remainingAfterNews,
    );
    const usedSoFar = newsBudget + reservedSocial + articleCommentSlice.length;
    const stockCommentSlice = stockCommentRefs.slice(
      0,
      Math.max(0, totalBudget - usedSoFar),
    );

    const combined = [
      ...selectedNews.slice(0, newsBudget),
      ...socialRefs.slice(0, reservedSocial),
      ...articleCommentSlice,
      ...stockCommentSlice,
    ];
    if (combined.length === 0 && lastError !== null) {
      throw lastError;
    }
    return combined;
  }

  async fetchDetail(
    reference: SourceItemReference,
    context: CollectionContext,
  ): Promise<RawSourceRecord> {
    if (reference.type === 'comment' && reference.externalId) {
      const cached = this.cachedComments.get(reference.externalId);
      if (cached) {
        return cached;
      }
      throw createStructuredError({
        code: 'MONEY24H_COMMENT_NOT_CACHED',
        category: 'SOURCE_UNAVAILABLE',
        message: `24HMoney comment "${reference.externalId}" is no longer in discovery cache.`,
        sourceId: this.id,
        retryable: true,
      });
    }

    if (
      (reference.type === 'post' || reference.type === 'news') &&
      reference.externalId
    ) {
      const cachedSocial = this.cachedSocialItems.get(reference.externalId);
      if (cachedSocial) {
        const payload = money24hRawPayloadSchema.parse(
          cachedSocial.record.rawPayload,
        );
        return {
          ...cachedSocial.record,
          rawPayload: {
            ...payload,
            feeds: Array.from(cachedSocial.feeds),
          },
        };
      }
    }

    if (reference.type === 'news' && reference.externalId) {
      const cachedFeed = this.cachedFeedArticles.get(reference.externalId);
      if (cachedFeed) {
        if (cachedFeed.article.contentCompleteness === 'full') {
          return this.toApiRawRecord(
            cachedFeed.article,
            Array.from(cachedFeed.feeds),
            context.scopeId,
            this.now(),
          );
        }
        try {
          const detailUrl = `${MONEY24H_ARTICLE_DETAIL_URL}?c_news_id=${encodeURIComponent(reference.externalId)}`;
          const response = await fetchResponse(
            this.fetchImpl,
            detailUrl,
            context.signal,
          );
          const json: unknown = await response.json();
          const detail = parseMoney24hArticleDetailResponse(
            json,
            reference.externalId,
            cachedFeed.article.feed,
          );
          if (detail) {
            return this.toApiRawRecord(
              {
                ...cachedFeed.article,
                ...detail,
                title: detail.title ?? cachedFeed.article.title,
                summary: detail.summary ?? cachedFeed.article.summary,
                publishedAt:
                  detail.publishedAt ?? cachedFeed.article.publishedAt,
                taggedSymbols:
                  detail.taggedSymbols.length > 0
                    ? detail.taggedSymbols
                    : cachedFeed.article.taggedSymbols,
              },
              Array.from(cachedFeed.feeds),
              context.scopeId,
              this.now(),
            );
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            throw error;
          }
        }
      }
    }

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
    const response = await fetchResponse(
      this.fetchImpl,
      reference.canonicalUrl,
      context.signal,
    );
    const html = await response.text();
    const parsed = parseMoney24hArticleHtml(html, {
      externalId: reference.externalId,
      canonicalUrl: reference.canonicalUrl,
      category: feed.category,
    });
    const payload = money24hRawPayloadSchema.parse({
      ...parsed,
      contentType: 'news',
      authorId: null,
      likeCount: null,
      commentCount: null,
      shareCount: null,
      viewCount: null,
      ticker: null,
      taggedSymbols: [],
      feeds: ['html_listing'],
      rawProfileCode: null,
      newId: null,
      fkProfile: null,
      commentKind: null,
      articleExternalId: null,
      parentCommentExternalId: null,
      replyDepth: null,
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

  async collect(context: CollectionContext): Promise<CollectionPageResult> {
    if (context.scopeId === 'stock-comments') {
      const comments = await this.collectStockComments({
        limit: context.limit ?? this.defaultCommentsLimit,
        scopeId: context.scopeId,
        signal: context.signal,
      });
      return {
        rawRecords: comments.rawRecords,
        nextCursor: null,
        hasMore: false,
      };
    }

    if (context.scopeId.startsWith('article-comments:')) {
      const targetArticleId = context.scopeId
        .slice('article-comments:'.length)
        .trim();
      const comments = await this.collectArticleComments({
        articleId: targetArticleId,
        limit: context.limit ?? this.defaultArticleCommentsLimit,
        scopeId: context.scopeId,
        signal: context.signal,
      });
      return {
        rawRecords: comments.rawRecords,
        nextCursor: null,
        hasMore: false,
      };
    }

    if (context.scopeId === 'community') {
      const community = await this.collectCommunityFeed({
        scopeId: context.scopeId,
        signal: context.signal,
      });
      return {
        rawRecords: community.rawRecords,
        nextCursor: null,
        hasMore: false,
      };
    }

    if (context.scopeId === 'shorts') {
      const shorts = await this.collectShortsFeed({
        scopeId: context.scopeId,
        signal: context.signal,
      });
      return {
        rawRecords: shorts.rawRecords,
        nextCursor: null,
        hasMore: false,
      };
    }

    const rawRecords: RawSourceRecord[] = [];
    const refs = await this.discover(context);
    for (const ref of refs) {
      if (context.signal.aborted) {
        break;
      }
      try {
        rawRecords.push(await this.fetchDetail(ref, context));
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          break;
        }
        continue;
      }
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
    const key = payload.externalId ?? payload.canonicalUrl ?? 'unknown';
    const parentId =
      payload.contentType === 'comment'
        ? payload.parentCommentExternalId
          ? `${this.id}:comment:${payload.parentCommentExternalId}`
          : payload.articleExternalId
            ? `${this.id}:news:${payload.articleExternalId}`
            : null
        : null;

    return financialRecordSchema.parse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: `${this.id}:${payload.contentType}:${key}`,
      sourceId: this.id,
      externalId: payload.externalId,
      type: payload.contentType,
      title: payload.title,
      content: payload.content,
      canonicalUrl: payload.canonicalUrl,
      author:
        payload.authorName || payload.authorId
          ? {
              externalId: payload.authorId,
              displayName: payload.authorName,
              profileUrl: null,
            }
          : null,
      parentId,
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
        likeCount: payload.likeCount,
        commentCount: payload.commentCount,
        shareCount: payload.shareCount,
        viewCount: payload.viewCount,
        ticker: payload.ticker,
        taggedSymbols: [...payload.taggedSymbols],
        feeds: [...payload.feeds],
        rawProfileCode: payload.rawProfileCode,
        newId: payload.newId,
        fkProfile: payload.fkProfile,
        commentKind: payload.commentKind,
        articleExternalId: payload.articleExternalId,
        parentCommentExternalId: payload.parentCommentExternalId,
        replyDepth: payload.replyDepth,
        articleType: payload.articleType ?? null,
        contentFormat: payload.contentFormat ?? null,
        videoUrls: payload.videoUrls ? [...payload.videoUrls] : [],
        shortsDuration: payload.shortsDuration ?? null,
        categoryId: payload.categoryId ?? null,
        authorPosition: payload.authorPosition
          ? [...payload.authorPosition]
          : [],
        authorRank: payload.authorRank ?? null,
        itemType: payload.itemType ?? null,
        repliesPaginationVerified: payload.commentKind !== null ? false : null,
        isMock: false,
      },
    });
  }
}
