export const CAFEF_SOURCE_ID = 'cafef';
export const CAFEF_BASE_URL = 'https://cafef.vn';

export interface CafefFeedDefinition {
  readonly scopeId: string;
  readonly category: string;
  readonly rssUrl: string;
}

export const CAFEF_DEFAULT_FEEDS: readonly CafefFeedDefinition[] = [
  {
    scopeId: 'thi-truong-chung-khoan',
    category: 'Thị trường chứng khoán',
    rssUrl: 'https://cafef.vn/thi-truong-chung-khoan.rss',
  },
  {
    scopeId: 'doanh-nghiep',
    category: 'Doanh nghiệp',
    rssUrl: 'https://cafef.vn/doanh-nghiep.rss',
  },
  {
    scopeId: 'tai-chinh-ngan-hang',
    category: 'Tài chính - Ngân hàng',
    rssUrl: 'https://cafef.vn/tai-chinh-ngan-hang.rss',
  },
  {
    scopeId: 'home',
    category: 'Trang chủ',
    rssUrl: 'https://cafef.vn/home.rss',
  },
];

export const resolveCafefFeed = (scopeId: string): CafefFeedDefinition => {
  const matched = CAFEF_DEFAULT_FEEDS.find((feed) => feed.scopeId === scopeId);
  return matched ?? CAFEF_DEFAULT_FEEDS[0]!;
};

const ARTICLE_ID_REGEX = /-(\d{10,})\.chn(?:[?#].*)?$/i;

export const extractCafefArticleId = (url: string): string | null => {
  const match = ARTICLE_ID_REGEX.exec(url.trim());
  return match?.[1] ?? null;
};

export const decodeHtmlEntities = (input: string): string =>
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

export const stripHtmlTags = (html: string): string =>
  decodeHtmlEntities(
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

export const toIsoUtcTimestamp = (raw: string | null): string | null => {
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
