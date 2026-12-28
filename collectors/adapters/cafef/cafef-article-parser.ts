import { z } from 'zod';
import { createStructuredError } from '@/core/errors';
import { normalizeCanonicalUrl } from '@/core/identity';
import {
  CAFEF_BASE_URL,
  CAFEF_SOURCE_ID,
  decodeHtmlEntities,
  extractCafefArticleId,
  stripHtmlTags,
  toIsoUtcTimestamp,
} from './cafef-config';

const newsArticleJsonLdSchema = z.object({
  '@type': z.string().optional(),
  headline: z.string().optional(),
  description: z.string().optional(),
  datePublished: z.string().optional(),
  dateModified: z.string().optional(),
  mainEntityOfPage: z
    .union([
      z.string(),
      z.object({
        '@id': z.string().optional(),
      }),
    ])
    .optional(),
  author: z
    .union([
      z.object({
        name: z.string().optional(),
      }),
      z.array(
        z.object({
          name: z.string().optional(),
        }),
      ),
      z.string(),
    ])
    .optional(),
  image: z
    .union([
      z.string(),
      z.object({
        url: z.string().optional(),
      }),
      z.array(z.string()),
    ])
    .optional(),
});

const breadcrumbJsonLdSchema = z.object({
  '@type': z.string().optional(),
  itemListElement: z
    .array(
      z.object({
        position: z.number().optional(),
        item: z
          .object({
            name: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

export interface CafefArticleFallback {
  readonly externalId: string | null;
  readonly canonicalUrl: string;
  readonly title?: string | null;
  readonly summary?: string | null;
  readonly publishedAt?: string | null;
  readonly imageUrl?: string | null;
  readonly category?: string | null;
}

export interface CafefParsedArticle {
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

const extractMetaContent = (html: string, nameOrProp: string): string | null => {
  const escaped = nameOrProp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>|<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`,
    'i',
  );
  const match = pattern.exec(html);
  const raw = match?.[1] ?? match?.[2];
  if (!raw) {
    return null;
  }
  const decoded = decodeHtmlEntities(raw).trim();
  return decoded.length > 0 ? decoded : null;
};

const extractJsonLdBlocks = (html: string): readonly unknown[] => {
  const blocks: unknown[] = [];
  const regex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match = regex.exec(html);
  while (match !== null) {
    const raw = match[1]?.trim();
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        blocks.push(parsed);
      } catch {
        match = regex.exec(html);
        continue;
      }
    }
    match = regex.exec(html);
  }
  return blocks;
};

const extractDetailContentBlock = (html: string): string | null => {
  const markerRegex = /<div[^>]*class=["'][^"']*detail-content[^"']*["'][^>]*>/i;
  const marker = markerRegex.exec(html);
  if (!marker || marker.index === undefined) {
    return null;
  }
  const start = marker.index + marker[0].length;
  const rest = html.slice(start);
  const divTokenRegex = /<\/?div\b[^>]*>/gi;
  let depth = 1;
  let token = divTokenRegex.exec(rest);
  while (token !== null) {
    if (token[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) {
        return rest.slice(0, token.index);
      }
    } else {
      depth += 1;
    }
    token = divTokenRegex.exec(rest);
  }
  return null;
};

const extractImagesFromHtml = (html: string): readonly string[] => {
  const urls: string[] = [];
  const seen = new Set<string>();
  const regex = /<img[^>]+src=["']([^"']+)["']/gi;
  let match = regex.exec(html);
  while (match !== null) {
    const src = match[1]?.trim();
    if (src) {
      try {
        const normalized = normalizeCanonicalUrl(src, {
          baseUrl: CAFEF_BASE_URL,
        });
        if (!seen.has(normalized)) {
          seen.add(normalized);
          urls.push(normalized);
        }
      } catch {
        match = regex.exec(html);
        continue;
      }
    }
    match = regex.exec(html);
  }
  return urls;
};

const extractAuthorName = (
  author: z.infer<typeof newsArticleJsonLdSchema>['author'],
): string | null => {
  if (!author) {
    return null;
  }
  if (typeof author === 'string') {
    const trimmed = author.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(author)) {
    const first = author[0]?.name?.trim();
    return first && first.length > 0 ? first : null;
  }
  const name = author.name?.trim();
  return name && name.length > 0 ? name : null;
};

const extractLdImageUrl = (
  image: z.infer<typeof newsArticleJsonLdSchema>['image'],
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

export const parseCafefArticleHtml = (
  html: string,
  fallback: CafefArticleFallback,
): CafefParsedArticle => {
  if (html.trim().length === 0 || !/<html[\s>]|<body[\s>]|ld\+json/i.test(html)) {
    throw createStructuredError({
      code: 'CAFEF_INVALID_ARTICLE_HTML',
      category: 'INVALID_PAYLOAD',
      message: 'CafeF article response is empty or not valid HTML.',
      sourceId: CAFEF_SOURCE_ID,
      retryable: false,
    });
  }

  const ldBlocks = extractJsonLdBlocks(html);
  let articleLd: z.infer<typeof newsArticleJsonLdSchema> | null = null;
  let breadcrumbCategory: string | null = null;

  for (const block of ldBlocks) {
    const parsedArticle = newsArticleJsonLdSchema.safeParse(block);
    if (
      parsedArticle.success &&
      parsedArticle.data['@type'] === 'NewsArticle'
    ) {
      articleLd = parsedArticle.data;
    }
    const parsedBreadcrumb = breadcrumbJsonLdSchema.safeParse(block);
    if (
      parsedBreadcrumb.success &&
      parsedBreadcrumb.data['@type'] === 'BreadcrumbList'
    ) {
      const second = parsedBreadcrumb.data.itemListElement?.find(
        (item) => item.position === 2,
      );
      const name = second?.item?.name?.trim();
      if (name) {
        breadcrumbCategory = name;
      }
    }
  }

  const rawCanonical =
    (typeof articleLd?.mainEntityOfPage === 'string'
      ? articleLd.mainEntityOfPage
      : articleLd?.mainEntityOfPage?.['@id']) ?? fallback.canonicalUrl;

  const canonicalUrl = normalizeCanonicalUrl(rawCanonical, {
    baseUrl: CAFEF_BASE_URL,
  });

  const title =
    articleLd?.headline?.trim() ??
    extractMetaContent(html, 'og:title') ??
    fallback.title?.trim() ??
    null;

  if (!title) {
    throw createStructuredError({
      code: 'CAFEF_MISSING_TITLE',
      category: 'INVALID_PAYLOAD',
      message: 'CafeF article is missing a title.',
      sourceId: CAFEF_SOURCE_ID,
      retryable: false,
    });
  }

  const summary =
    articleLd?.description?.trim() ??
    extractMetaContent(html, 'og:description') ??
    fallback.summary?.trim() ??
    null;

  const detailBlock = extractDetailContentBlock(html);
  const fullContentText = detailBlock ? stripHtmlTags(detailBlock) : '';
  const hasFullContent = fullContentText.length > 0;

  const content = hasFullContent ? fullContentText : summary;
  const contentCompleteness = hasFullContent ? 'full' : 'summary_only';

  const publishedAt =
    toIsoUtcTimestamp(articleLd?.datePublished ?? null) ??
    toIsoUtcTimestamp(extractMetaContent(html, 'article:published_time')) ??
    fallback.publishedAt ??
    null;

  const sourceUpdatedAt =
    toIsoUtcTimestamp(articleLd?.dateModified ?? null) ??
    toIsoUtcTimestamp(extractMetaContent(html, 'article:modified_time')) ??
    null;

  const authorName =
    extractAuthorName(articleLd?.author) ??
    extractMetaContent(html, 'author') ??
    null;

  const rawKeywords = extractMetaContent(html, 'keywords');
  const tags = rawKeywords
    ? rawKeywords
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0)
    : [];

  const imageSet = new Set<string>();
  const addImage = (url: string | null | undefined): void => {
    if (!url) {
      return;
    }
    try {
      imageSet.add(normalizeCanonicalUrl(url, { baseUrl: CAFEF_BASE_URL }));
    } catch {
      return;
    }
  };

  addImage(extractLdImageUrl(articleLd?.image));
  addImage(extractMetaContent(html, 'og:image'));
  addImage(fallback.imageUrl);
  if (detailBlock) {
    for (const url of extractImagesFromHtml(detailBlock)) {
      imageSet.add(url);
    }
  }

  return {
    externalId: fallback.externalId ?? extractCafefArticleId(canonicalUrl),
    canonicalUrl,
    title,
    summary,
    content,
    contentCompleteness,
    authorName,
    publishedAt,
    sourceUpdatedAt,
    category: breadcrumbCategory ?? fallback.category ?? null,
    tags,
    imageUrls: Array.from(imageSet),
  };
};
