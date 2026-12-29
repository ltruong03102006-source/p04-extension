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

export interface CafefRssItem {
  readonly externalId: string | null;
  readonly title: string;
  readonly canonicalUrl: string;
  readonly summary: string | null;
  readonly imageUrl: string | null;
  readonly publishedAt: string | null;
  readonly scopeId: string;
}

const extractTag = (block: string, tagName: string): string | null => {
  const regex = new RegExp(
    `<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`,
    'i',
  );
  const match = regex.exec(block);
  if (!match?.[1]) {
    return null;
  }
  return decodeHtmlEntities(match[1]).trim();
};

const extractFirstImageUrl = (rawHtml: string | null): string | null => {
  if (!rawHtml) {
    return null;
  }
  const decoded = decodeHtmlEntities(rawHtml);
  const match = /<img[^>]+src=["']([^"']+)["']/i.exec(decoded);
  const src = match?.[1]?.trim();
  if (!src) {
    return null;
  }
  try {
    return normalizeCanonicalUrl(src, { baseUrl: CAFEF_BASE_URL });
  } catch {
    return null;
  }
};

export const parseCafefRss = (
  xml: string,
  scopeId: string,
): readonly CafefRssItem[] => {
  if (!/<rss[\s>]/i.test(xml) || !/<channel[\s>]/i.test(xml)) {
    throw createStructuredError({
      code: 'CAFEF_INVALID_RSS',
      category: 'INVALID_PAYLOAD',
      message: 'CafeF response is not a valid RSS 2.0 feed.',
      sourceId: CAFEF_SOURCE_ID,
      retryable: false,
    });
  }

  const items: CafefRssItem[] = [];
  const seenKeys = new Set<string>();
  const itemRegex = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  let match = itemRegex.exec(xml);

  while (match !== null) {
    const block = match[1] ?? '';
    const title = extractTag(block, 'title');
    const rawLink = extractTag(block, 'link') ?? extractTag(block, 'guid');
    const rawDescription = extractTag(block, 'description');
    const rawPubDate = extractTag(block, 'pubDate');

    if (title && rawLink) {
      let canonicalUrl: string;
      try {
        canonicalUrl = normalizeCanonicalUrl(rawLink, {
          baseUrl: CAFEF_BASE_URL,
        });
      } catch {
        match = itemRegex.exec(xml);
        continue;
      }

      const externalId = extractCafefArticleId(canonicalUrl);
      const dedupeKey = externalId ?? canonicalUrl;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        const summaryText = rawDescription ? stripHtmlTags(rawDescription) : '';
        items.push({
          externalId,
          title,
          canonicalUrl,
          summary: summaryText.length > 0 ? summaryText : null,
          imageUrl: extractFirstImageUrl(rawDescription),
          publishedAt: toIsoUtcTimestamp(rawPubDate),
          scopeId,
        });
      }
    }

    match = itemRegex.exec(xml);
  }

  return items;
};
