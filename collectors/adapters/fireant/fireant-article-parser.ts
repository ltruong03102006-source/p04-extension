import { z } from 'zod';
import { createStructuredError } from '@/core/errors';
import { normalizeCanonicalUrl } from '@/core/identity';
import {
  FIREANT_BASE_URL,
  FIREANT_SOURCE_ID,
  decodeXmlText,
  extractFireantArticleId,
  stripHtmlToText,
  toUtcIso,
} from './fireant-config';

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

export interface FireantParsedArticle {
  readonly externalId: string | null;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly summary: string | null;
  readonly content: string | null;
  readonly contentCompleteness: 'full' | 'summary_only';
  readonly authorName: string | null;
  readonly publishedAt: string | null;
  readonly sourceUpdatedAt: string | null;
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
  const decoded = decodeXmlText(raw).trim();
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

export const parseFireantArticleHtml = (
  html: string,
  fallback: {
    readonly externalId: string | null;
    readonly canonicalUrl: string;
    readonly title?: string | null;
    readonly publishedAt?: string | null;
  },
): FireantParsedArticle => {
  if (html.trim().length === 0 || !/<html[\s>]|ld\+json/i.test(html)) {
    throw createStructuredError({
      code: 'FIREANT_INVALID_ARTICLE_HTML',
      category: 'INVALID_PAYLOAD',
      message: 'FireAnt article response is empty or not valid HTML.',
      sourceId: FIREANT_SOURCE_ID,
      retryable: false,
    });
  }

  let articleLd: z.infer<typeof newsArticleSchema> | null = null;
  const ldRegex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match = ldRegex.exec(html);
  while (match !== null) {
    const raw = match[1]?.trim();
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        const validated = newsArticleSchema.safeParse(parsed);
        if (validated.success && validated.data['@type'] === 'NewsArticle') {
          articleLd = validated.data;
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
    baseUrl: FIREANT_BASE_URL,
  });

  const title =
    articleLd?.headline?.trim() ??
    extractMeta(html, 'og:title') ??
    fallback.title?.trim() ??
    null;

  if (!title) {
    throw createStructuredError({
      code: 'FIREANT_MISSING_TITLE',
      category: 'INVALID_PAYLOAD',
      message: 'FireAnt article is missing a title.',
      sourceId: FIREANT_SOURCE_ID,
      retryable: false,
    });
  }

  const summary =
    articleLd?.description?.trim() ??
    extractMeta(html, 'og:description') ??
    null;

  const rawBody = articleLd?.articleBody
    ? stripHtmlToText(articleLd.articleBody)
    : '';
  const hasFull = rawBody.length > 0;
  const content = hasFull ? rawBody : summary;
  const contentCompleteness = hasFull ? 'full' : 'summary_only';

  const imageUrls: string[] = [];
  const candidateImage =
    extractImage(articleLd?.image) ?? extractMeta(html, 'og:image');
  if (candidateImage) {
    try {
      imageUrls.push(
        normalizeCanonicalUrl(candidateImage, { baseUrl: FIREANT_BASE_URL }),
      );
    } catch {
      void candidateImage;
    }
  }

  return {
    externalId: fallback.externalId ?? extractFireantArticleId(canonicalUrl),
    canonicalUrl,
    title,
    summary,
    content,
    contentCompleteness,
    authorName: extractAuthor(articleLd?.author) ?? extractMeta(html, 'author'),
    publishedAt:
      toUtcIso(articleLd?.datePublished ?? null) ??
      toUtcIso(extractMeta(html, 'article:published_time')) ??
      fallback.publishedAt ??
      null,
    sourceUpdatedAt:
      toUtcIso(articleLd?.dateModified ?? null) ??
      toUtcIso(extractMeta(html, 'article:modified_time')) ??
      null,
    imageUrls,
  };
};
