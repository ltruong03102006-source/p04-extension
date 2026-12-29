import { z } from 'zod';
import { createStructuredError } from '@/core/errors';
import { MONEY24H_SOURCE_ID, stripHtmlBody } from './money24h-config';

export const MONEY24H_COMMENTS_API_URL =
  'https://api.24hmoney.vn/v1/comment/get_list_comment_all_stock';

const money24hCommentItemSchema = z
  .object({
    id: z.union([z.number().int(), z.string().min(1)]),
    content: z.string().nullable().optional(),
    user_name: z.string().nullable().optional(),
    c_app_user_id: z.union([z.string(), z.number()]).nullable().optional(),
    published_at: z.union([z.number(), z.string()]).nullable().optional(),
    like_qtty: z.union([z.number(), z.string()]).nullable().optional(),
    profile_code: z.string().nullable().optional(),
    new_id: z.union([z.number(), z.string()]).nullable().optional(),
    fk_profile: z.union([z.number(), z.string()]).nullable().optional(),
  })
  .passthrough();

const money24hCommentsResponseSchema = z
  .object({
    status: z.number(),
    message: z.string().optional(),
    data: z
      .object({
        comments: z.array(z.unknown()),
      })
      .passthrough(),
  })
  .passthrough();

export interface ParsedMoney24hComment {
  readonly externalId: string;
  readonly content: string;
  readonly authorId: string | null;
  readonly authorName: string | null;
  readonly publishedAt: string | null;
  readonly likeCount: number;
  readonly ticker: string | null;
  readonly rawProfileCode: string | null;
  readonly newId: string | null;
  readonly fkProfile: string | null;
}

export interface ParseMoney24hCommentsResult {
  readonly items: readonly ParsedMoney24hComment[];
  readonly invalidCount: number;
}

const VALID_TICKER_REGEX = /^[A-Z][A-Z0-9]{2,4}$/;

export const normalizeStockTicker = (
  profileCode: string | null | undefined,
): string | null => {
  if (!profileCode) {
    return null;
  }
  const normalized = profileCode.trim().toUpperCase();
  if (!VALID_TICKER_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
};

export const unixSecondsToIsoUtc = (
  raw: number | string | null | undefined,
): string | null => {
  if (raw === null || raw === undefined) {
    return null;
  }
  const numeric = typeof raw === 'number' ? raw : Number.parseFloat(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }
  const ms = Math.round(numeric * 1000);
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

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

export const parseMoney24hCommentsResponse = (
  payload: unknown,
): ParseMoney24hCommentsResult => {
  const envelope = money24hCommentsResponseSchema.safeParse(payload);
  if (!envelope.success) {
    throw createStructuredError({
      code: 'MONEY24H_INVALID_COMMENTS_RESPONSE',
      category: 'INVALID_PAYLOAD',
      message: '24HMoney comments API response does not match expected schema.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }

  if (envelope.data.status !== 200) {
    throw createStructuredError({
      code: `MONEY24H_COMMENTS_API_${envelope.data.status}`,
      category: 'SOURCE_UNAVAILABLE',
      message:
        envelope.data.message ??
        `24HMoney comments API returned status ${envelope.data.status}.`,
      sourceId: MONEY24H_SOURCE_ID,
      retryable: envelope.data.status >= 500,
    });
  }

  const items: ParsedMoney24hComment[] = [];
  let invalidCount = 0;

  for (const rawItem of envelope.data.data.comments) {
    const parsed = money24hCommentItemSchema.safeParse(rawItem);
    if (!parsed.success) {
      invalidCount += 1;
      continue;
    }
    const row = parsed.data;
    const externalId = String(row.id).trim();
    const cleanedContent = row.content ? stripHtmlBody(row.content).trim() : '';
    if (externalId.length === 0 || cleanedContent.length === 0) {
      invalidCount += 1;
      continue;
    }

    const rawProfileCode = row.profile_code?.trim() || null;
    items.push({
      externalId,
      content: cleanedContent,
      authorId:
        row.c_app_user_id !== null && row.c_app_user_id !== undefined
          ? String(row.c_app_user_id).trim() || null
          : null,
      authorName: row.user_name?.trim() || null,
      publishedAt: unixSecondsToIsoUtc(row.published_at),
      likeCount: toNonNegativeInt(row.like_qtty),
      ticker: normalizeStockTicker(rawProfileCode),
      rawProfileCode,
      newId:
        row.new_id !== null && row.new_id !== undefined
          ? String(row.new_id).trim() || null
          : null,
      fkProfile:
        row.fk_profile !== null && row.fk_profile !== undefined
          ? String(row.fk_profile).trim() || null
          : null,
    });
  }

  return { items, invalidCount };
};
