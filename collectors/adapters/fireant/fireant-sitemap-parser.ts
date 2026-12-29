import { createStructuredError } from '@/core/errors';
import { normalizeCanonicalUrl } from '@/core/identity';
import {
  FIREANT_BASE_URL,
  FIREANT_SOURCE_ID,
  decodeXmlText,
  extractFireantArticleId,
  toUtcIso,
} from './fireant-config';

export interface FireantSitemapEntry {
  readonly externalId: string | null;
  readonly canonicalUrl: string;
  readonly title: string | null;
  readonly publishedAt: string | null;
}

const extractTag = (block: string, tagName: string): string | null => {
  const escaped = tagName.replace(':', '\\:');
  const regex = new RegExp(
    `<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`,
    'i',
  );
  const match = regex.exec(block);
  if (!match?.[1]) {
    return null;
  }
  return decodeXmlText(match[1]).trim();
};

export const parseFireantNewsSitemap = (
  xml: string,
): readonly FireantSitemapEntry[] => {
  if (!/<urlset[\s>]/i.test(xml)) {
    throw createStructuredError({
      code: 'FIREANT_INVALID_SITEMAP',
      category: 'INVALID_PAYLOAD',
      message: 'FireAnt response is not a valid XML sitemap.',
      sourceId: FIREANT_SOURCE_ID,
      retryable: false,
    });
  }

  const entries: FireantSitemapEntry[] = [];
  const seen = new Set<string>();
  const urlRegex = /<url(?:\s[^>]*)?>([\s\S]*?)<\/url>/gi;
  let match = urlRegex.exec(xml);

  while (match !== null) {
    const block = match[1] ?? '';
    const loc = extractTag(block, 'loc');
    if (loc) {
      let canonicalUrl: string;
      try {
        canonicalUrl = normalizeCanonicalUrl(loc, {
          baseUrl: FIREANT_BASE_URL,
        });
      } catch {
        match = urlRegex.exec(xml);
        continue;
      }
      const externalId = extractFireantArticleId(canonicalUrl);
      const key = externalId ?? canonicalUrl;
      if (!seen.has(key)) {
        seen.add(key);
        entries.push({
          externalId,
          canonicalUrl,
          title: extractTag(block, 'news:title'),
          publishedAt:
            toUtcIso(extractTag(block, 'news:publication_date')) ??
            toUtcIso(extractTag(block, 'lastmod')),
        });
      }
    }
    match = urlRegex.exec(xml);
  }

  return entries;
};
