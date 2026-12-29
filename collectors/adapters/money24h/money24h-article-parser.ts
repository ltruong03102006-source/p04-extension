import { z } from 'zod';
import { createStructuredError } from '@/core/errors';
import { normalizeCanonicalUrl } from '@/core/identity';
import {
  MONEY24H_BASE_URL,
  MONEY24H_SOURCE_ID,
  decodeHtmlText,
  extractMoney24hArticleId,
  stripHtmlBody,
  toUtcTimestamp,
} from './money24h-config';

const newsArticleSchema = z.object({
  '@type': z.string().optional(),
  headline: z.string().optional(),
  description: z.string().optional(),
  articleBody: z.string().optional(),
  datePublished: z.string().optional(),
  dateModified: z.string().optional(),
  mainEntityOfPage: z
    .union([z.string(), z.object({ '@id': z.string().optional() })])
    .optional(),
  author: z
    .union([
      z.string(),
      z.object({ name: z.string().optional() }),
      z.array(z.object({ name: z.string().optional() })),
    ])
    .optional(),
  image: z
    .union([
      z.string(),
      z.object({ url: z.string().optional() }),
      z.array(z.string()),
    ])
    .optional(),
});

const breadcrumbSchema = z.object({
  '@type': z.string().optional(),
  itemListElement: z
    .array(
      z.object({
        position: z.number().optional(),
        item: z.object({ name: z.string().optional() }).optional(),
      }),
    )
    .optional(),
});

export interface Money24hParsedArticle {
  readonly externalId: string | null;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly summary: string | null;
  readonly content: string | null;
  readonly contentCompleteness: 'full' | 'summary_only';
  readonly authorName: string | null;
  readonly publishedAt: string | null;
  readonly sourceUpdatedAt: string | null;
  readonly category: string | null;
  readonly tags: readonly string[];
  readonly imageUrls: readonly string[];
}

const extractMeta = (html: string, key: string): string | null => {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>|<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`,
    'i',
  );
  const match = pattern.exec(html);
  const raw = match?.[1] ?? match?.[2];
  if (!raw) {
    return null;
  }
  const decoded = decodeHtmlText(raw).trim();
  return decoded.length > 0 ? decoded : null;
};

const extractAuthor = (
  author: z.infer<typeof newsArticleSchema>['author'],
): string | null => {
  if (!author) {
    return null;
  }
  if (typeof author === 'string') {
    return author.trim() || null;
  }
  if (Array.isArray(author)) {
    return author[0]?.name?.trim() || null;
  }
  return author.name?.trim() || null;
};

const extractImage = (
  image: z.infer<typeof newsArticleSchema>['image'],
): string | null => {
  if (!image) {
    return null;
  }
  if (typeof image === 'string') {
    return image.trim() || null;
  }
  if (Array.isArray(image)) {
    return image[0]?.trim() || null;
  }
  return image.url?.trim() || null;
};

export const parseMoney24hArticleHtml = (
  html: string,
  fallback: {
    readonly externalId: string | null;
    readonly canonicalUrl: string;
    readonly category?: string | null;
  },
): Money24hParsedArticle => {
  if (html.trim().length === 0 || !/<html[\s>]|ld\+json/i.test(html)) {
    throw createStructuredError({
      code: 'MONEY24H_INVALID_ARTICLE_HTML',
      category: 'INVALID_PAYLOAD',
      message: '24HMoney article response is empty or not valid HTML.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }

  let articleLd: z.infer<typeof newsArticleSchema> | null = null;
  let breadcrumbCategory: string | null = null;

  const ldRegex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match = ldRegex.exec(html);
  while (match !== null) {
    const raw = match[1]?.trim();
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        const articleCheck = newsArticleSchema.safeParse(parsed);
        if (
          articleCheck.success &&
          articleCheck.data['@type'] === 'NewsArticle'
        ) {
          articleLd = articleCheck.data;
        }
        const bcCheck = breadcrumbSchema.safeParse(parsed);
        if (bcCheck.success && bcCheck.data['@type'] === 'BreadcrumbList') {
          const second = bcCheck.data.itemListElement?.find(
            (item) => item.position === 2,
          );
          if (second?.item?.name?.trim()) {
            breadcrumbCategory = second.item.name.trim();
          }
        }
      } catch {
        match = ldRegex.exec(html);
        continue;
      }
    }
    match = ldRegex.exec(html);
  }

  const rawCanonical =
    (typeof articleLd?.mainEntityOfPage === 'string'
      ? articleLd.mainEntityOfPage
      : articleLd?.mainEntityOfPage?.['@id']) ?? fallback.canonicalUrl;
  const canonicalUrl = normalizeCanonicalUrl(rawCanonical, {
    baseUrl: MONEY24H_BASE_URL,
  });

  const title =
    articleLd?.headline?.trim() ?? extractMeta(html, 'og:title') ?? null;

  if (!title) {
    throw createStructuredError({
      code: 'MONEY24H_MISSING_TITLE',
      category: 'INVALID_PAYLOAD',
      message: '24HMoney article is missing a title.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }

  const summary =
    articleLd?.description?.trim() ??
    extractMeta(html, 'og:description') ??
    null;

  const bodyText = articleLd?.articleBody
    ? stripHtmlBody(articleLd.articleBody)
    : '';
  const hasFull = bodyText.length > 0;
  const content = hasFull ? bodyText : summary;
  const contentCompleteness = hasFull ? 'full' : 'summary_only';

  const rawKeywords = extractMeta(html, 'keywords');
  const tags = rawKeywords
    ? rawKeywords
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
    : [];

  const imageUrls: string[] = [];
  const candidateImage =
    extractImage(articleLd?.image) ?? extractMeta(html, 'og:image');
  if (candidateImage) {
    try {
      imageUrls.push(
        normalizeCanonicalUrl(candidateImage, { baseUrl: MONEY24H_BASE_URL }),
      );
    } catch {
      void candidateImage;
    }
  }

  return {
    externalId: fallback.externalId ?? extractMoney24hArticleId(canonicalUrl),
    canonicalUrl,
    title,
    summary,
    content,
    contentCompleteness,
    authorName: extractAuthor(articleLd?.author) ?? extractMeta(html, 'author'),
    publishedAt:
      toUtcTimestamp(articleLd?.datePublished ?? null) ??
      toUtcTimestamp(extractMeta(html, 'article:published_time')) ??
      null,
    sourceUpdatedAt:
      toUtcTimestamp(articleLd?.dateModified ?? null) ??
      toUtcTimestamp(extractMeta(html, 'article:modified_time')) ??
      null,
    category: breadcrumbCategory ?? fallback.category ?? null,
    tags,
    imageUrls,
  };
};
