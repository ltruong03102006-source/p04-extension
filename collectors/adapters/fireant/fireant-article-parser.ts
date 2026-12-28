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
      z.object({
        name: z.string().optional(),
        url: z.string().optional(),
      }),
      z.array(
        z.object({
          name: z.string().optional(),
          url: z.string().optional(),
        }),
      ),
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

const nextDataInitialPostSchema = z
  .object({
    props: z
      .object({
        pageProps: z
          .object({
            initialPost: z
              .object({
                postID: z.union([z.number(), z.string()]).optional(),
                title: z.string().nullable().optional(),
                description: z.string().nullable().optional(),
                content: z.string().nullable().optional(),
                originalContent: z.string().nullable().optional(),
                date: z.string().nullable().optional(),
                images: z.array(z.string()).nullable().optional(),
                taggedSymbols: z
                  .array(
                    z.union([
                      z.string(),
                      z.object({ symbol: z.string() }).passthrough(),
                    ]),
                  )
                  .nullable()
                  .optional(),
                user: z
                  .object({
                    userID: z.union([z.number(), z.string()]).optional(),
                    name: z.string().nullable().optional(),
                  })
                  .passthrough()
                  .nullable()
                  .optional(),
              })
              .passthrough()
              .nullable()
              .optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export interface FireantParsedArticle {
  readonly externalId: string | null;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly summary: string | null;
  readonly content: string | null;
  readonly contentCompleteness: 'full' | 'summary_only';
  readonly authorId: string | null;
  readonly authorName: string | null;
  readonly publishedAt: string | null;
  readonly sourceUpdatedAt: string | null;
  readonly imageUrls: readonly string[];
  readonly taggedSymbols: readonly string[];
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

const extractImages = (
  image: z.infer<typeof newsArticleSchema>['image'],
): readonly string[] => {
  if (!image) {
    return [];
  }
  if (typeof image === 'string') {
    return image.trim() ? [image.trim()] : [];
  }
  if (Array.isArray(image)) {
    return image.map((item) => item.trim()).filter((item) => item.length > 0);
  }
  return image.url?.trim() ? [image.url.trim()] : [];
};

const extractNextInitialPost = (html: string) => {
  const match =
    /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(
      html,
    );
  const raw = match?.[1]?.trim();
  if (!raw) {
    return null;
  }
  try {
    const json: unknown = JSON.parse(raw);
    const parsed = nextDataInitialPostSchema.safeParse(json);
    if (!parsed.success) {
      return null;
    }
    return parsed.data.props?.pageProps?.initialPost ?? null;
  } catch {
    return null;
  }
};

const extractArticleTagText = (html: string): string => {
  const match = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html);
  if (!match?.[1]) {
    return '';
  }
  return stripHtmlToText(match[1]);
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
  if (html.trim().length === 0 || !/<html[\s>]|ld\+json|__NEXT_DATA__/i.test(html)) {
    throw createStructuredError({
      code: 'FIREANT_INVALID_ARTICLE_HTML',
      category: 'INVALID_PAYLOAD',
      message: 'FireAnt article response is empty or not valid HTML.',
      sourceId: FIREANT_SOURCE_ID,
      retryable: false,
    });
  }

  const initialPost = extractNextInitialPost(html);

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
    initialPost?.title?.trim() ??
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
    initialPost?.description?.trim() ??
    articleLd?.description?.trim() ??
    extractMeta(html, 'og:description') ??
    null;

  const ssrContentHtml = initialPost?.content ?? initialPost?.originalContent ?? null;
  const ssrContentText = ssrContentHtml ? stripHtmlToText(ssrContentHtml) : '';
  const ldContentText = articleLd?.articleBody
    ? stripHtmlToText(articleLd.articleBody)
    : '';
  const articleTagText =
    ssrContentText.length === 0 && ldContentText.length === 0
      ? extractArticleTagText(html)
      : '';

  const bestFullText =
    ssrContentText.length > 0
      ? ssrContentText
      : ldContentText.length > 0
        ? ldContentText
        : articleTagText;
  const hasFull = bestFullText.length > 0;
  const content = hasFull ? bestFullText : summary;
  const contentCompleteness = hasFull ? 'full' : 'summary_only';

  const imageSet = new Set<string>();
  const addImage = (rawUrl: string | null | undefined): void => {
    if (!rawUrl) {
      return;
    }
    try {
      imageSet.add(normalizeCanonicalUrl(rawUrl, { baseUrl: FIREANT_BASE_URL }));
    } catch {
      void rawUrl;
    }
  };
  for (const img of initialPost?.images ?? []) {
    addImage(img);
  }
  for (const img of extractImages(articleLd?.image)) {
    addImage(img);
  }
  addImage(extractMeta(html, 'og:image'));

  const symbolSet = new Set<string>();
  for (const entry of initialPost?.taggedSymbols ?? []) {
    const sym = (typeof entry === 'string' ? entry : entry.symbol).trim().toUpperCase();
    if (sym.length > 0) {
      symbolSet.add(sym);
    }
  }

  const postIdFromSsr =
    initialPost?.postID !== undefined ? String(initialPost.postID).trim() : '';

  return {
    externalId:
      fallback.externalId ??
      (postIdFromSsr.length > 0
        ? postIdFromSsr
        : extractFireantArticleId(canonicalUrl)),
    canonicalUrl,
    title,
    summary,
    content,
    contentCompleteness,
    authorId:
      initialPost?.user?.userID !== undefined
        ? String(initialPost.user.userID)
        : null,
    authorName:
      initialPost?.user?.name?.trim() ??
      extractAuthor(articleLd?.author) ??
      extractMeta(html, 'author'),
    publishedAt:
      toUtcIso(initialPost?.date ?? null) ??
      toUtcIso(articleLd?.datePublished ?? null) ??
      toUtcIso(extractMeta(html, 'article:published_time')) ??
      fallback.publishedAt ??
      null,
    sourceUpdatedAt:
      toUtcIso(articleLd?.dateModified ?? null) ??
      toUtcIso(extractMeta(html, 'article:modified_time')) ??
      null,
    imageUrls: Array.from(imageSet),
    taggedSymbols: Array.from(symbolSet),
  };
};
