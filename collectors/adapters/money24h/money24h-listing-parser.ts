import { createStructuredError } from '@/core/errors';
import { normalizeCanonicalUrl } from '@/core/identity';
import {
  MONEY24H_BASE_URL,
  MONEY24H_SOURCE_ID,
  extractMoney24hArticleId,
} from './money24h-config';

export interface Money24hListingEntry {
  readonly externalId: string;
  readonly canonicalUrl: string;
}

export const parseMoney24hListingHtml = (
  html: string,
): readonly Money24hListingEntry[] => {
  if (html.trim().length === 0 || !/<html[\s>]|<body[\s>]/i.test(html)) {
    throw createStructuredError({
      code: 'MONEY24H_INVALID_LISTING_HTML',
      category: 'INVALID_PAYLOAD',
      message: '24HMoney listing response is empty or not valid HTML.',
      sourceId: MONEY24H_SOURCE_ID,
      retryable: false,
    });
  }

  const entries: Money24hListingEntry[] = [];
  const seenIds = new Set<string>();
  const hrefRegex = /href=["']((?:https?:\/\/24hmoney\.vn)?\/news\/[^"']+?\.html(?:[^"']*)?)["']/gi;
  let match = hrefRegex.exec(html);

  while (match !== null) {
    const rawHref = match[1]?.trim();
    if (rawHref) {
      let canonicalUrl: string;
      try {
        const parsed = new URL(rawHref, MONEY24H_BASE_URL);
        parsed.search = '';
        parsed.hash = '';
        canonicalUrl = normalizeCanonicalUrl(parsed.toString(), {
          baseUrl: MONEY24H_BASE_URL,
        });
      } catch {
        match = hrefRegex.exec(html);
        continue;
      }

      const externalId = extractMoney24hArticleId(canonicalUrl);
      if (externalId && !seenIds.has(externalId)) {
        seenIds.add(externalId);
        entries.push({ externalId, canonicalUrl });
      }
    }
    match = hrefRegex.exec(html);
  }

  return entries;
};
