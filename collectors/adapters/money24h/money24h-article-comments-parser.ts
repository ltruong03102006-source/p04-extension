import { z } from 'zod';
import { createStructuredError } from '@/core/errors';
import { MONEY24H_SOURCE_ID, stripHtmlBody } from './money24h-config';
import { unixSecondsToIsoUtc } from './money24h-comments-parser';

export const MONEY24H_ARTICLE_COMMENTS_API_URL =
  'https://api.24hmoney.vn/v1/comment/get_list_comment';

const money24hArticleCommentItemSchema = z
  .object({
    id: z.union([z.number().int(), z.string().min(1)]),
    content: z.string().nullable().optional(),
    user_name: z.string().nullable().optional(),
    c_app_user_id: z.union([z.string(), z.number()]).nullable().optional(),
    published_at: z.union([z.number(), z.string()]).nullable().optional(),
    like_qtty: z.union([z.number(), z.string()]).nullable().optional(),
    new_id: z.union([z.number(), z.string()]).nullable().optional(),
    rep_id: z.union([z.number(), z.string()]).nullable().optional(),
    c_rep_id: z.union([z.number(), z.string()]).nullable().optional(),
    reps: z.array(z.unknown()).nullable().optional(),
  })
  .passthrough();

const money24hArticleCommentsResponseSchema = z
  .object({
    status: z.number(),
    message: z.string().optional(),
    data: z.union([
      z.array(z.unknown()),
      z
        .object({
          comments: z.array(z.unknown()),
        })
        .passthrough(),
    ]),
  })
  .passthrough();

export type Money24hCommentKind = 'article_comment' | 'reply';

export interface ParsedMoney24hArticleComment {
  readonly externalId: string;
  readonly articleExternalId: string;
  readonly parentCommentExternalId: string | null;
  readonly commentKind: Money24hCommentKind;
  readonly depth: number;
  readonly content: string;
  readonly authorId: string | null;
  readonly authorName: string | null;
  readonly publishedAt: string | null;
  readonly likeCount: number;
  readonly rawRepId: string | null;
  readonly rawCRepId: string | null;
  readonly embeddedReplyCount: number;
}

export interface ParseMoney24hArticleCommentsResult {
  readonly items: readonly ParsedMoney24hArticleComment[];
  readonly invalidCount: number;
  readonly replyCount: number;
}

const MAX_REPLY_DEPTH = 10;

const toNonNegativeInt = (
  raw: number | string | null | undefined,
): number => {
  if (raw === null || raw === undefined) {
    return 0;
  }
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0;
  }
  return Math.trunc(parsed);
};

const normalizeOptionalId = (
  raw: number | string | null | undefined,
): string | null => {
  if (raw === null || raw === undefined) {
    return null;
  }
  const text = String(raw).trim();
  if (text.length === 0 || text === '0') {
    return null;
  }
  return text;
};

const resolveVerifiedParentCommentId = (
  rawRepId: string | null,
  rawCRepId: string | null,
  enclosingParentId: string | null,
  selfId: string,
): string | null => {
  if (enclosingParentId !== null) {
    if (rawRepId === enclosingParentId || rawCRepId === enclosingParentId) {
      return enclosingParentId;
    }
    if (rawRepId === null && rawCRepId === null) {
      return enclosingParentId;
    }
    if (rawRepId !== null && rawRepId !== selfId) {
      return rawRepId;
    }
    if (rawCRepId !== null && rawCRepId !== selfId) {
      return rawCRepId;
    }
    return enclosingParentId;
  }
  return null;
};

const parseCommentNode = (
  rawNode: unknown,
  fallbackArticleId: string,
  enclosingParentId: string | null,
  depth: number,
  seenIds: Set<string>,
  output: ParsedMoney24hArticleComment[],
): { invalid: number; replies: number } => {
  if (depth > MAX_REPLY_DEPTH) {
    return { invalid: 0, replies: 0 };
  }
  const parsed = money24hArticleCommentItemSchema.safeParse(rawNode);
  if (!parsed.success) {
    return { invalid: 1, replies: 0 };
  }

  const row = parsed.data;
  const externalId = String(row.id).trim();
  const cleanedContent = row.content ? stripHtmlBody(row.content).trim() : '';
  if (externalId.length === 0 || cleanedContent.length === 0) {
    return { invalid: 1, replies: 0 };
  }

  let invalid = 0;
  let replies = 0;

  const rawNewId = normalizeOptionalId(row.new_id);
  const articleExternalId = rawNewId ?? fallbackArticleId;
  const rawRepId = normalizeOptionalId(row.rep_id);
  const rawCRepId = normalizeOptionalId(row.c_rep_id);
  const parentCommentExternalId = resolveVerifiedParentCommentId(
    rawRepId,
    rawCRepId,
    enclosingParentId,
    externalId,
  );
  const commentKind: Money24hCommentKind =
    parentCommentExternalId !== null ? 'reply' : 'article_comment';
  const nestedReps = Array.isArray(row.reps) ? row.reps : [];

  if (!seenIds.has(externalId)) {
    seenIds.add(externalId);
    output.push({
      externalId,
      articleExternalId,
      parentCommentExternalId,
      commentKind,
      depth,
      content: cleanedContent,
      authorId:
        row.c_app_user_id !== null && row.c_app_user_id !== undefined
          ? String(row.c_app_user_id).trim() || null
          : null,
      authorName: row.user_name?.trim() || null,
      publishedAt: unixSecondsToIsoUtc(row.published_at),
      likeCount: toNonNegativeInt(row.like_qtty),
      rawRepId,
      rawCRepId,
      embeddedReplyCount: nestedReps.length,
    });
    if (commentKind === 'reply') {
      replies += 1;
    }
  }

  for (const child of nestedReps) {
    const childResult = parseCommentNode(
      child,
      articleExternalId,
      externalId,
      depth + 1,
      seenIds,
      output,
    );
    invalid += childResult.invalid;
    replies += childResult.replies;
  }

  return { invalid, replies };
};

export const parseMoney24hArticleCommentsResponse = (
  payload: unknown,
  articleId: string,
): ParseMoney24hArticleCommentsResult => {
  const normalizedArticleId = articleId.trim();
  const envelope = money24hArticleCommentsResponseSchema.safeParse(payload);
  if (!envelope.success) {
    throw createStructuredError({
      code: 'MONEY24H_INVALID_ARTICLE_COMMENTS_RESPONSE',
      category: 'INVALID_PAYLOAD',
      message:
        '24HMoney article comments API response does not match expected schema.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }

  if (envelope.data.status !== 200) {
    throw createStructuredError({
      code: `MONEY24H_ARTICLE_COMMENTS_API_${envelope.data.status}`,
      category: 'SOURCE_UNAVAILABLE',
      message:
        envelope.data.message ??
        `24HMoney article comments API returned status ${envelope.data.status}.`,
      sourceId: MONEY24H_SOURCE_ID,
      retryable: envelope.data.status >= 500,
    });
  }

  const rawComments = Array.isArray(envelope.data.data)
    ? envelope.data.data
    : envelope.data.data.comments;

  const items: ParsedMoney24hArticleComment[] = [];
  const seenIds = new Set<string>();
  let invalidCount = 0;
  let replyCount = 0;

  for (const rawItem of rawComments) {
    const res = parseCommentNode(
      rawItem,
      normalizedArticleId,
      null,
      0,
      seenIds,
      items,
    );
    invalidCount += res.invalid;
    replyCount += res.replies;
  }

  return { items, invalidCount, replyCount };
};
