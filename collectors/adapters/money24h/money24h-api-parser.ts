import { z } from 'zod';
import { createStructuredError } from '@/core/errors';
import {
  normalizeStockTicker,
  unixSecondsToIsoUtc,
} from './money24h-comments-parser';
import { MONEY24H_SOURCE_ID } from './money24h-config';

export const MONEY24H_ENTERPRISE_NEWS_URL =
  'https://enterprise.24hmoney.vn/v2/web/news/all?page=1&per_page=5';
export const MONEY24H_KOL_POSTS_URL =
  'https://api.24hmoney.vn/v1/news/get_news_data_top_by_kols?c_page=1&c_num_row_per_page=5';
export const MONEY24H_TOP_HOT_URL =
  'https://api-common-t19.24hmoney.vn/v1/web/article/top-hot';
export const MONEY24H_TOP_COMMENT_URL =
  'https://api-common-t19.24hmoney.vn/v1/web/article/top-comment';
export const MONEY24H_ACADEMY_URL =
  'https://api.24hmoney.vn/v1/news/get_news_enterprise_academy?c_page=1&c_num_row_per_page=5';
export const MONEY24H_ARTICLE_DETAIL_URL =
  'https://api.24hmoney.vn/v1/news/get_news_detail';

export type Money24hFeedName =
  | 'enterprise_news'
  | 'kol'
  | 'top_hot'
  | 'top_comment'
  | 'academy';

const bodyTextSpanSchema = z
  .object({
    text: z.string().optional(),
  })
  .passthrough();

const bodyChildSchema = z
  .object({
    text: z.array(bodyTextSpanSchema).optional(),
    image: z.union([z.string(), z.object({ url: z.string().optional() }).passthrough()]).optional(),
  })
  .passthrough();

const bodyContainerSchema = z
  .object({
    children: z.array(bodyChildSchema),
  })
  .passthrough();

const shareTagSchema = z
  .object({
    symbol: z.string().optional(),
    object_type: z.string().optional(),
  })
  .passthrough();

export interface ParsedMoney24hBody {
  readonly content: string | null;
  readonly imageUrls: readonly string[];
  readonly hasBody: boolean;
}

export const extractBodyFromChildren = (
  rawBody: unknown,
): ParsedMoney24hBody => {
  const parsed = bodyContainerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return { content: null, imageUrls: [], hasBody: false };
  }

  const lines: string[] = [];
  const imageUrls: string[] = [];
  const seenImages = new Set<string>();

  for (const child of parsed.data.children) {
    if (Array.isArray(child.text)) {
      const text = child.text
        .map((span) => span.text ?? '')
        .join('')
        .trim();
      if (text.length > 0) {
        lines.push(text);
      }
    }
    if (typeof child.image === 'string') {
      const trimmed = child.image.trim();
      if (
        (trimmed.startsWith('https://') || trimmed.startsWith('http://')) &&
        !seenImages.has(trimmed)
      ) {
        seenImages.add(trimmed);
        imageUrls.push(trimmed);
      }
    } else if (
      child.image &&
      typeof child.image === 'object' &&
      typeof child.image.url === 'string'
    ) {
      const trimmed = child.image.url.trim();
      if (
        (trimmed.startsWith('https://') || trimmed.startsWith('http://')) &&
        !seenImages.has(trimmed)
      ) {
        seenImages.add(trimmed);
        imageUrls.push(trimmed);
      }
    }
  }

  const content = lines.length > 0 ? lines.join('\n') : null;
  return {
    content,
    imageUrls,
    hasBody: content !== null,
  };
};

export const parseShareTags = (rawTags: unknown): readonly string[] => {
  if (!Array.isArray(rawTags)) {
    return [];
  }
  const symbols = new Set<string>();
  for (const entry of rawTags) {
    const parsed = shareTagSchema.safeParse(entry);
    if (!parsed.success) {
      continue;
    }
    const objType = parsed.data.object_type?.toLowerCase();
    if (objType !== undefined && objType !== 'symbol') {
      continue;
    }
    const ticker = normalizeStockTicker(parsed.data.symbol);
    if (ticker) {
      symbols.add(ticker);
    }
  }
  return Array.from(symbols);
};

export interface ParsedMoney24hApiArticle {
  readonly externalId: string;
  readonly feed: Money24hFeedName;
  readonly articleType: string | null;
  readonly title: string | null;
  readonly summary: string | null;
  readonly content: string | null;
  readonly contentCompleteness: 'full' | 'summary_only';
  readonly authorId: string | null;
  readonly authorName: string | null;
  readonly publishedAt: string | null;
  readonly canonicalUrl: string;
  readonly category: string | null;
  readonly taggedSymbols: readonly string[];
  readonly imageUrls: readonly string[];
  readonly likeCount: number | null;
  readonly commentCount: number | null;
  readonly shareCount: number | null;
  readonly viewCount: number | null;
}

const toNullableCount = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return null;
};

const apiEnvelopeSchema = z
  .object({
    status: z.number(),
    message: z.string().optional(),
    data: z.unknown(),
  })
  .passthrough();

const apiArticleItemSchema = z
  .object({
    article_id: z.union([z.number(), z.string()]).optional(),
    news_id: z.union([z.number(), z.string()]).optional(),
    id: z.union([z.number(), z.string()]).optional(),
    article_type: z.string().nullable().optional(),
    news_type: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    news_title: z.string().nullable().optional(),
    preview_content: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    author: z.string().nullable().optional(),
    author_id: z.union([z.string(), z.number()]).nullable().optional(),
    published_date: z.union([z.number(), z.string()]).nullable().optional(),
    publish_time: z.union([z.number(), z.string()]).nullable().optional(),
    share_url: z.string().nullable().optional(),
    article_category_name: z.string().nullable().optional(),
    thumbnail: z.string().nullable().optional(),
    news_avatar: z.string().nullable().optional(),
    share_tags: z.array(z.unknown()).optional(),
    content: z.unknown().optional(),
    body: z.unknown().optional(),
    like_qtty: z.union([z.number(), z.string()]).nullable().optional(),
    total_like: z.union([z.number(), z.string()]).nullable().optional(),
    comment_qtty: z.union([z.number(), z.string()]).nullable().optional(),
    total_comment: z.union([z.number(), z.string()]).nullable().optional(),
    share_qtty: z.union([z.number(), z.string()]).nullable().optional(),
    total_share: z.union([z.number(), z.string()]).nullable().optional(),
    view_qtty: z.union([z.number(), z.string()]).nullable().optional(),
    total_view: z.union([z.number(), z.string()]).nullable().optional(),
  })
  .passthrough();

export const parseMoney24hArticleFeedResponse = (
  payload: unknown,
  feed: Money24hFeedName,
): { readonly items: readonly ParsedMoney24hApiArticle[]; readonly invalidCount: number } => {
  const envelope = apiEnvelopeSchema.safeParse(payload);
  if (!envelope.success || envelope.data.status !== 200) {
    throw createStructuredError({
      code: `MONEY24H_INVALID_FEED_${feed.toUpperCase()}`,
      category: 'INVALID_PAYLOAD',
      message: `24HMoney feed "${feed}" returned invalid response.`,
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }

  const rawList = Array.isArray(envelope.data.data) ? envelope.data.data : [];
  const items: ParsedMoney24hApiArticle[] = [];
  let invalidCount = 0;

  for (const rawItem of rawList) {
    const parsed = apiArticleItemSchema.safeParse(rawItem);
    if (!parsed.success) {
      invalidCount += 1;
      continue;
    }
    const row = parsed.data;
    const rawId = row.article_id ?? row.news_id ?? row.id;
    if (rawId === undefined || String(rawId).trim().length === 0) {
      invalidCount += 1;
      continue;
    }
    const externalId = String(rawId).trim();
    const title = (row.title ?? row.news_title ?? null)?.trim() || null;
    const summary =
      (row.preview_content ?? row.description ?? null)?.trim() || null;

    const nestedContentObj =
      row.content && typeof row.content === 'object' && 'body' in row.content
        ? (row.content as { body?: unknown }).body
        : row.body;
    const parsedBody = extractBodyFromChildren(nestedContentObj);
    const hasFull = parsedBody.hasBody;
    const content = hasFull ? parsedBody.content : summary;

    const imageSet = new Set<string>(parsedBody.imageUrls);
    const thumb = (row.thumbnail ?? row.news_avatar ?? null)?.trim();
    if (thumb && (thumb.startsWith('https://') || thumb.startsWith('http://'))) {
      imageSet.add(thumb);
    }

    const rawShareUrl = row.share_url?.trim();
    const canonicalUrl =
      rawShareUrl &&
      (rawShareUrl.startsWith('https://') || rawShareUrl.startsWith('http://'))
        ? rawShareUrl
        : `https://24hmoney.vn/news/article-c1a${encodeURIComponent(externalId)}.html`;

    items.push({
      externalId,
      feed,
      articleType: (row.article_type ?? row.news_type ?? null)?.trim() || null,
      title,
      summary,
      content,
      contentCompleteness: hasFull ? 'full' : 'summary_only',
      authorId:
        row.author_id !== null && row.author_id !== undefined
          ? String(row.author_id).trim() || null
          : null,
      authorName: row.author?.trim() || null,
      publishedAt: unixSecondsToIsoUtc(row.published_date ?? row.publish_time),
      canonicalUrl,
      category: row.article_category_name?.trim() || null,
      taggedSymbols: parseShareTags(row.share_tags),
      imageUrls: Array.from(imageSet),
      likeCount: toNullableCount(row.like_qtty ?? row.total_like),
      commentCount: toNullableCount(row.comment_qtty ?? row.total_comment),
      shareCount: toNullableCount(row.share_qtty ?? row.total_share),
      viewCount: toNullableCount(row.view_qtty ?? row.total_view),
    });
  }

  return { items, invalidCount };
};

const collectObjectsDeep = (
  node: unknown,
  output: Record<string, unknown>[],
  depth = 0,
): void => {
  if (depth > 8 || node === null || typeof node !== 'object') {
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      collectObjectsDeep(child, output, depth + 1);
    }
    return;
  }
  const obj = node as Record<string, unknown>;
  output.push(obj);
  for (const value of Object.values(obj)) {
    if (value !== null && typeof value === 'object') {
      collectObjectsDeep(value, output, depth + 1);
    }
  }
};

export const parseMoney24hArticleDetailResponse = (
  payload: unknown,
  expectedArticleId: string,
  fallbackFeed: Money24hFeedName = 'enterprise_news',
): ParsedMoney24hApiArticle | null => {
  const envelope = apiEnvelopeSchema.safeParse(payload);
  if (!envelope.success || envelope.data.status !== 200) {
    return null;
  }

  const objects: Record<string, unknown>[] = [];
  collectObjectsDeep(envelope.data.data, objects);

  let metaRow: z.infer<typeof apiArticleItemSchema> | null = null;
  let bodyResult: ParsedMoney24hBody = {
    content: null,
    imageUrls: [],
    hasBody: false,
  };

  for (const obj of objects) {
    if (metaRow === null) {
      const candidateId = obj['article_id'] ?? obj['news_id'] ?? obj['id'];
      if (
        candidateId !== undefined &&
        String(candidateId).trim() === expectedArticleId
      ) {
        const parsedMeta = apiArticleItemSchema.safeParse(obj);
        if (parsedMeta.success) {
          metaRow = parsedMeta.data;
        }
      }
    }
    if (!bodyResult.hasBody && obj['body'] !== undefined) {
      const parsedBody = extractBodyFromChildren(obj['body']);
      if (parsedBody.hasBody) {
        bodyResult = parsedBody;
      }
    }
  }

  if (!metaRow && !bodyResult.hasBody) {
    return null;
  }

  const title = (metaRow?.title ?? metaRow?.news_title ?? null)?.trim() || null;
  const summary =
    (metaRow?.preview_content ?? metaRow?.description ?? null)?.trim() || null;
  const hasFull = bodyResult.hasBody;
  const content = hasFull ? bodyResult.content : summary;

  const imageSet = new Set<string>(bodyResult.imageUrls);
  const thumb = (metaRow?.thumbnail ?? metaRow?.news_avatar ?? null)?.trim();
  if (thumb && (thumb.startsWith('https://') || thumb.startsWith('http://'))) {
    imageSet.add(thumb);
  }

  const rawShareUrl = metaRow?.share_url?.trim();
  const canonicalUrl =
    rawShareUrl &&
    (rawShareUrl.startsWith('https://') || rawShareUrl.startsWith('http://'))
      ? rawShareUrl
      : `https://24hmoney.vn/news/article-c1a${encodeURIComponent(expectedArticleId)}.html`;

  return {
    externalId: expectedArticleId,
    feed: fallbackFeed,
    articleType:
      (metaRow?.article_type ?? metaRow?.news_type ?? null)?.trim() || null,
    title,
    summary,
    content,
    contentCompleteness: hasFull ? 'full' : 'summary_only',
    authorId:
      metaRow?.author_id !== null && metaRow?.author_id !== undefined
        ? String(metaRow.author_id).trim() || null
        : null,
    authorName: metaRow?.author?.trim() || null,
    publishedAt: unixSecondsToIsoUtc(
      metaRow?.published_date ?? metaRow?.publish_time,
    ),
    canonicalUrl,
    category: metaRow?.article_category_name?.trim() || null,
    taggedSymbols: parseShareTags(metaRow?.share_tags),
    imageUrls: Array.from(imageSet),
    likeCount: toNullableCount(metaRow?.like_qtty ?? metaRow?.total_like),
    commentCount: toNullableCount(
      metaRow?.comment_qtty ?? metaRow?.total_comment,
    ),
    shareCount: toNullableCount(metaRow?.share_qtty ?? metaRow?.total_share),
    viewCount: toNullableCount(metaRow?.view_qtty ?? metaRow?.total_view),
  };
};
