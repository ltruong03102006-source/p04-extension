import { z } from 'zod';
import { createStructuredError } from '@/core/errors';
import {
  extractBodyFromChildren,
  parseShareTags,
} from './money24h-api-parser';
import { unixSecondsToIsoUtc } from './money24h-comments-parser';
import { MONEY24H_BASE_URL, MONEY24H_SOURCE_ID } from './money24h-config';

export const MONEY24H_COMMUNITY_FEED_URL =
  'https://api.24hmoney.vn/v2/web/news/get_all_social_news?page=1&per_page=5';
export const MONEY24H_SHORTS_FEED_URL =
  'https://api.24hmoney.vn/v2/web/news/shorts?page=1&per_page=5';

const envelopeSchema = z
  .object({
    status: z.number(),
    message: z.string().optional(),
    data: z.unknown(),
  })
  .passthrough();

const socialListDataSchema = z
  .object({
    list: z.array(z.unknown()),
  })
  .passthrough();

const socialArticleItemSchema = z
  .object({
    article_id: z.union([z.number().int(), z.string().min(1)]).optional(),
    id: z.union([z.number().int(), z.string().min(1)]).optional(),
    article_type: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    content: z.unknown().optional(),
    preview_content: z.string().nullable().optional(),
    published_date: z.union([z.number(), z.string()]).nullable().optional(),
    user_editor_id: z.union([z.number(), z.string()]).nullable().optional(),
    user_editor_name: z.string().nullable().optional(),
    user_editor_position: z
      .union([z.array(z.string()), z.string()])
      .nullable()
      .optional(),
    user_editor_rank_name: z.string().nullable().optional(),
    share_tags: z.unknown().optional(),
    like: z.union([z.number(), z.string()]).nullable().optional(),
    comment_total: z.union([z.number(), z.string()]).nullable().optional(),
    share_total: z.union([z.number(), z.string()]).nullable().optional(),
    images: z.union([z.array(z.unknown()), z.null()]).optional(),
    thumbnail: z.string().nullable().optional(),
    thumbnail_url: z.string().nullable().optional(),
    video_url: z.string().nullable().optional(),
    article_category_id: z
      .union([z.number().int(), z.string()])
      .nullable()
      .optional(),
    item_type: z.string().nullable().optional(),
  })
  .passthrough();

const shortsArticleItemSchema = z
  .object({
    article_id: z.union([z.number().int(), z.string().min(1)]).optional(),
    id: z.union([z.number().int(), z.string().min(1)]).optional(),
    article_type: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    content: z.unknown().optional(),
    published_date: z.union([z.number(), z.string()]).nullable().optional(),
    user_editor_id: z.union([z.number(), z.string()]).nullable().optional(),
    user_editor_name: z.string().nullable().optional(),
    user_editor_position: z
      .union([z.array(z.string()), z.string()])
      .nullable()
      .optional(),
    user_editor_rank_name: z.string().nullable().optional(),
    like: z.union([z.number(), z.string()]).nullable().optional(),
    comment_total: z.union([z.number(), z.string()]).nullable().optional(),
    share_total: z.union([z.number(), z.string()]).nullable().optional(),
    article_category_id: z
      .union([z.number().int(), z.string()])
      .nullable()
      .optional(),
    share_url: z.string().nullable().optional(),
    shorts_thumbnail_url: z.string().nullable().optional(),
    shorts_video_url: z.string().nullable().optional(),
    shorts_duration: z.union([z.number(), z.string()]).nullable().optional(),
  })
  .passthrough();

export type Money24hContentFormat = 'article' | 'short';

export interface ParsedMoney24hSocialItem {
  readonly externalId: string;
  readonly feed: 'community' | 'shorts';
  readonly contentType: 'news' | 'post';
  readonly contentFormat: Money24hContentFormat;
  readonly articleType: string | null;
  readonly itemType: string | null;
  readonly categoryId: string | null;
  readonly title: string | null;
  readonly summary: string | null;
  readonly content: string | null;
  readonly contentCompleteness: 'full' | 'summary_only';
  readonly authorId: string | null;
  readonly authorName: string | null;
  readonly authorPosition: readonly string[];
  readonly authorRank: string | null;
  readonly publishedAt: string | null;
  readonly canonicalUrl: string;
  readonly taggedSymbols: readonly string[];
  readonly imageUrls: readonly string[];
  readonly videoUrls: readonly string[];
  readonly shortsDuration: number | null;
  readonly likeCount: number | null;
  readonly commentCount: number | null;
  readonly shareCount: number | null;
}

export interface ParseMoney24hSocialResult {
  readonly items: readonly ParsedMoney24hSocialItem[];
  readonly invalidCount: number;
}

const isSafeHttpUrl = (value: string | null | undefined): value is string => {
  if (!value) {
    return false;
  }
  const trimmed = value.trim();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
};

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

const toAuthorPositions = (
  raw: readonly string[] | string | null | undefined,
): readonly string[] => {
  if (!raw) {
    return [];
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? [trimmed] : [];
  }
  return raw.map((item) => item.trim()).filter((item) => item.length > 0);
};

const extractStructuredBody = (
  rawContent: unknown,
): {
  readonly content: string | null;
  readonly imageUrls: readonly string[];
  readonly hasBody: boolean;
} => {
  if (typeof rawContent === 'string') {
    const trimmed = rawContent.trim();
    return {
      content: trimmed.length > 0 ? trimmed : null,
      imageUrls: [],
      hasBody: trimmed.length > 0,
    };
  }
  if (rawContent && typeof rawContent === 'object' && 'body' in rawContent) {
    const bodyVal = (rawContent as { readonly body?: unknown }).body;
    return extractBodyFromChildren(bodyVal);
  }
  return { content: null, imageUrls: [], hasBody: false };
};

const resolveContentType = (
  articleType: string | null,
): 'news' | 'post' => {
  if (articleType?.toUpperCase() === 'USER_ARTICLE') {
    return 'post';
  }
  return 'news';
};

const addUniqueUrl = (target: string[], seen: Set<string>, url: unknown): void => {
  if (typeof url === 'string' && isSafeHttpUrl(url)) {
    const trimmed = url.trim();
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      target.push(trimmed);
    }
  }
};

export const parseMoney24hCommunityFeedResponse = (
  payload: unknown,
): ParseMoney24hSocialResult => {
  const envelope = envelopeSchema.safeParse(payload);
  if (!envelope.success) {
    throw createStructuredError({
      code: 'MONEY24H_INVALID_COMMUNITY_RESPONSE',
      category: 'INVALID_PAYLOAD',
      message: '24HMoney community feed response does not match expected schema.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }
  if (envelope.data.status !== 200) {
    throw createStructuredError({
      code: `MONEY24H_COMMUNITY_API_${envelope.data.status}`,
      category: 'SOURCE_UNAVAILABLE',
      message:
        envelope.data.message ??
        `24HMoney community feed returned status ${envelope.data.status}.`,
      sourceId: MONEY24H_SOURCE_ID,
      retryable: envelope.data.status >= 500,
    });
  }

  const listData = socialListDataSchema.safeParse(envelope.data.data);
  if (!listData.success) {
    throw createStructuredError({
      code: 'MONEY24H_INVALID_COMMUNITY_LIST',
      category: 'INVALID_PAYLOAD',
      message: '24HMoney community feed data.list is missing or invalid.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }

  const items: ParsedMoney24hSocialItem[] = [];
  let invalidCount = 0;

  for (const rawRow of listData.data.list) {
    const parsed = socialArticleItemSchema.safeParse(rawRow);
    if (!parsed.success) {
      invalidCount += 1;
      continue;
    }
    const row = parsed.data;
    const rawId = row.article_id ?? row.id;
    const externalId = rawId !== undefined ? String(rawId).trim() : '';
    if (externalId.length === 0) {
      invalidCount += 1;
      continue;
    }

    const body = extractStructuredBody(row.content);
    const title = row.title?.trim() || null;
    const summary = row.preview_content?.trim() || null;
    const imageUrls: string[] = [];
    const seenImages = new Set<string>();
    for (const img of body.imageUrls) {
      addUniqueUrl(imageUrls, seenImages, img);
    }
    if (Array.isArray(row.images)) {
      for (const img of row.images) {
        addUniqueUrl(imageUrls, seenImages, img);
      }
    }
    addUniqueUrl(imageUrls, seenImages, row.thumbnail_url);
    addUniqueUrl(imageUrls, seenImages, row.thumbnail);

    const videoUrls: string[] = [];
    const seenVideos = new Set<string>();
    addUniqueUrl(videoUrls, seenVideos, row.video_url);

    const hasMedia = imageUrls.length > 0 || videoUrls.length > 0;
    const resolvedContent = body.content ?? summary;
    if (!resolvedContent && !title && !hasMedia) {
      invalidCount += 1;
      continue;
    }

    const articleType = row.article_type?.trim() || null;
    items.push({
      externalId,
      feed: 'community',
      contentType: resolveContentType(articleType),
      contentFormat: 'article',
      articleType,
      itemType: row.item_type?.trim() || null,
      categoryId:
        row.article_category_id !== null &&
        row.article_category_id !== undefined
          ? String(row.article_category_id).trim() || null
          : null,
      title,
      summary,
      content: resolvedContent,
      contentCompleteness: body.hasBody ? 'full' : 'summary_only',
      authorId:
        row.user_editor_id !== null && row.user_editor_id !== undefined
          ? String(row.user_editor_id).trim() || null
          : null,
      authorName: row.user_editor_name?.trim() || null,
      authorPosition: toAuthorPositions(row.user_editor_position),
      authorRank: row.user_editor_rank_name?.trim() || null,
      publishedAt: unixSecondsToIsoUtc(row.published_date),
      canonicalUrl: `${MONEY24H_BASE_URL}/bai-viet-c1a${externalId}.html`,
      taggedSymbols: parseShareTags(row.share_tags),
      imageUrls,
      videoUrls,
      shortsDuration: null,
      likeCount: toNullableCount(row.like),
      commentCount: toNullableCount(row.comment_total),
      shareCount: toNullableCount(row.share_total),
    });
  }

  return { items, invalidCount };
};

export const parseMoney24hShortsFeedResponse = (
  payload: unknown,
): ParseMoney24hSocialResult => {
  const envelope = envelopeSchema.safeParse(payload);
  if (!envelope.success) {
    throw createStructuredError({
      code: 'MONEY24H_INVALID_SHORTS_RESPONSE',
      category: 'INVALID_PAYLOAD',
      message: '24HMoney shorts feed response does not match expected schema.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }
  if (envelope.data.status !== 200) {
    throw createStructuredError({
      code: `MONEY24H_SHORTS_API_${envelope.data.status}`,
      category: 'SOURCE_UNAVAILABLE',
      message:
        envelope.data.message ??
        `24HMoney shorts feed returned status ${envelope.data.status}.`,
      sourceId: MONEY24H_SOURCE_ID,
      retryable: envelope.data.status >= 500,
    });
  }
  if (!Array.isArray(envelope.data.data)) {
    throw createStructuredError({
      code: 'MONEY24H_INVALID_SHORTS_DATA',
      category: 'INVALID_PAYLOAD',
      message: '24HMoney shorts feed data must be an array.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }

  const items: ParsedMoney24hSocialItem[] = [];
  let invalidCount = 0;

  for (const rawRow of envelope.data.data) {
    const parsed = shortsArticleItemSchema.safeParse(rawRow);
    if (!parsed.success) {
      invalidCount += 1;
      continue;
    }
    const row = parsed.data;
    const rawId = row.article_id ?? row.id;
    const externalId = rawId !== undefined ? String(rawId).trim() : '';
    if (externalId.length === 0) {
      invalidCount += 1;
      continue;
    }

    const body = extractStructuredBody(row.content);
    const title = row.title?.trim() || null;

    const imageUrls: string[] = [];
    const seenImages = new Set<string>();
    for (const img of body.imageUrls) {
      addUniqueUrl(imageUrls, seenImages, img);
    }
    addUniqueUrl(imageUrls, seenImages, row.shorts_thumbnail_url);

    const videoUrls: string[] = [];
    const seenVideos = new Set<string>();
    addUniqueUrl(videoUrls, seenVideos, row.shorts_video_url);

    if (!body.content && !title && imageUrls.length === 0 && videoUrls.length === 0) {
      invalidCount += 1;
      continue;
    }

    const articleType = row.article_type?.trim() || null;
    const shareUrl = isSafeHttpUrl(row.share_url) ? row.share_url.trim() : null;
    items.push({
      externalId,
      feed: 'shorts',
      contentType: resolveContentType(articleType),
      contentFormat: 'short',
      articleType,
      itemType: null,
      categoryId:
        row.article_category_id !== null &&
        row.article_category_id !== undefined
          ? String(row.article_category_id).trim() || null
          : null,
      title,
      summary: null,
      content: body.content,
      contentCompleteness: body.hasBody ? 'full' : 'summary_only',
      authorId:
        row.user_editor_id !== null && row.user_editor_id !== undefined
          ? String(row.user_editor_id).trim() || null
          : null,
      authorName: row.user_editor_name?.trim() || null,
      authorPosition: toAuthorPositions(row.user_editor_position),
      authorRank: row.user_editor_rank_name?.trim() || null,
      publishedAt: unixSecondsToIsoUtc(row.published_date),
      canonicalUrl: shareUrl ?? `${MONEY24H_BASE_URL}/bai-viet-c1a${externalId}.html`,
      taggedSymbols: [],
      imageUrls,
      videoUrls,
      shortsDuration: toNullableCount(row.shorts_duration),
      likeCount: toNullableCount(row.like),
      commentCount: toNullableCount(row.comment_total),
      shareCount: toNullableCount(row.share_total),
    });
  }

  return { items, invalidCount };
};
