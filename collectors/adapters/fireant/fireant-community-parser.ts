import { z } from 'zod';
import {
  FIREANT_SOURCE_ID,
  toUtcIso,
} from './fireant-config';

const fireAntPostItemSchema = z
  .object({
    postID: z.union([z.number(), z.string()]).optional(),
    id: z.union([z.number(), z.string()]).optional(),
    title: z.string().nullable().optional(),
    content: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    date: z.string().nullable().optional(),
    createdDate: z.string().nullable().optional(),
    lastModified: z.string().nullable().optional(),
    user: z
      .object({
        userID: z.union([z.number(), z.string()]).optional(),
        name: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    taggedSymbols: z
      .array(
        z.union([
          z.string(),
          z.object({ symbol: z.string() }).passthrough(),
        ]),
      )
      .optional(),
  })
  .passthrough();

const fireAntSymbolItemSchema = z
  .object({
    symbol: z.string().min(1),
    count: z.number().optional(),
    postCount: z.number().optional(),
    name: z.string().nullable().optional(),
  })
  .passthrough();

export interface ParsedFireAntPost {
  readonly externalId: string;
  readonly title: string | null;
  readonly content: string | null;
  readonly authorId: string | null;
  readonly authorName: string | null;
  readonly publishedAt: string | null;
  readonly sourceUpdatedAt: string | null;
  readonly taggedSymbols: readonly string[];
  readonly canonicalUrl: string;
}

export interface ParsedFireAntPopularSymbol {
  readonly externalId: string;
  readonly symbol: string;
  readonly title: string;
  readonly content: string;
  readonly mentionCount: number | null;
  readonly canonicalUrl: string;
}

export interface ParseCollectionResult<T> {
  readonly items: readonly T[];
  readonly invalidCount: number;
}

export const parseFireAntPostsResponse = (
  payload: unknown,
): ParseCollectionResult<ParsedFireAntPost> => {
  if (!Array.isArray(payload)) {
    return { items: [], invalidCount: payload === null || payload === undefined ? 0 : 1 };
  }

  const items: ParsedFireAntPost[] = [];
  let invalidCount = 0;

  for (const entry of payload) {
    const parsed = fireAntPostItemSchema.safeParse(entry);
    if (!parsed.success) {
      invalidCount += 1;
      continue;
    }
    const raw = parsed.data;
    const rawId = raw.postID ?? raw.id;
    if (rawId === undefined || String(rawId).trim().length === 0) {
      invalidCount += 1;
      continue;
    }
    const externalId = String(rawId).trim();
    const content = (raw.content ?? raw.description ?? null)?.trim() || null;
    const title = raw.title?.trim() || null;
    if (!content && !title) {
      invalidCount += 1;
      continue;
    }

    const symbols: string[] = [];
    for (const tag of raw.taggedSymbols ?? []) {
      const sym = typeof tag === 'string' ? tag.trim() : tag.symbol.trim();
      if (sym.length > 0) {
        symbols.push(sym);
      }
    }

    items.push({
      externalId,
      title,
      content,
      authorId:
        raw.user?.userID !== undefined ? String(raw.user.userID) : null,
      authorName: raw.user?.name?.trim() || null,
      publishedAt: toUtcIso(raw.date ?? raw.createdDate ?? null),
      sourceUpdatedAt: toUtcIso(raw.lastModified ?? null),
      taggedSymbols: symbols,
      canonicalUrl: `https://fireant.vn/bai-viet/${encodeURIComponent(externalId)}`,
    });
  }

  return { items, invalidCount };
};

export const parseFireAntPopularSymbolsResponse = (
  payload: unknown,
  dateKey: string,
): ParseCollectionResult<ParsedFireAntPopularSymbol> => {
  if (!Array.isArray(payload)) {
    return { items: [], invalidCount: payload === null || payload === undefined ? 0 : 1 };
  }

  const items: ParsedFireAntPopularSymbol[] = [];
  let invalidCount = 0;

  for (const entry of payload) {
    const parsed = fireAntSymbolItemSchema.safeParse(entry);
    if (!parsed.success) {
      invalidCount += 1;
      continue;
    }
    const raw = parsed.data;
    const symbol = raw.symbol.trim().toUpperCase();
    const mentionCount = raw.postCount ?? raw.count ?? null;
    const externalId = `popular-${dateKey}-${symbol}`;
    items.push({
      externalId,
      symbol,
      title: `Mã cổ phiếu nổi bật: ${symbol}`,
      content:
        mentionCount !== null
          ? `${symbol} có ${mentionCount} lượt nhắc trên ${FIREANT_SOURCE_ID} trong ngày ${dateKey}.`
          : `${symbol} nằm trong danh sách mã nổi bật trên ${FIREANT_SOURCE_ID} ngày ${dateKey}.`,
      mentionCount,
      canonicalUrl: `https://fireant.vn/ma-chung-khoan/${encodeURIComponent(symbol)}`,
    });
  }

  return { items, invalidCount };
};
