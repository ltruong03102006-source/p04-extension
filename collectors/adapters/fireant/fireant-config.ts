export const FIREANT_SOURCE_ID = 'fireant';
export const FIREANT_BASE_URL = 'https://fireant.vn';
export const FIREANT_NEWS_SITEMAP_URL =
  'https://fireant.vn/sitemap-tin-tuc.xml';

const FIREANT_ARTICLE_ID_REGEX = /\/bai-viet\/[^/]+\/(\d+)(?:[/?#].*)?$/i;

export const extractFireantArticleId = (url: string): string | null => {
  const match = FIREANT_ARTICLE_ID_REGEX.exec(url.trim());
  return match?.[1] ?? null;
};

export const decodeXmlText = (input: string): string =>
  input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'");

export const stripHtmlToText = (html: string): string =>
  decodeXmlText(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .split('\n')
    .map((line) => line.replace(/[ \t\r]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');

export const toUtcIso = (raw: string | null): string | null => {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) {
    return null;
  }
  return new Date(parsedMs).toISOString();
};
