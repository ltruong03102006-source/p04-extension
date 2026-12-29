export const MONEY24H_SOURCE_ID = '24hmoney';
export const MONEY24H_BASE_URL = 'https://24hmoney.vn';

export interface Money24hFeedDefinition {
  readonly scopeId: string;
  readonly category: string;
  readonly url: string;
}

export const MONEY24H_DEFAULT_FEEDS: readonly Money24hFeedDefinition[] = [
  {
    scopeId: 'chung-khoan',
    category: 'Chứng khoán',
    url: 'https://24hmoney.vn/chung-khoan',
  },
  {
    scopeId: 'tin-moi',
    category: 'Tin mới',
    url: 'https://24hmoney.vn/tin-moi',
  },
  {
    scopeId: 'tai-chinh',
    category: 'Tài chính',
    url: 'https://24hmoney.vn/tai-chinh',
  },
  {
    scopeId: 'kinh-doanh',
    category: 'Kinh doanh',
    url: 'https://24hmoney.vn/kinh-doanh',
  },
];

export const resolveMoney24hFeed = (scopeId: string): Money24hFeedDefinition => {
  const matched = MONEY24H_DEFAULT_FEEDS.find(
    (feed) => feed.scopeId === scopeId,
  );
  return matched ?? MONEY24H_DEFAULT_FEEDS[0]!;
};

const MONEY24H_ID_REGEX = /-c\d+a(\d+)\.html(?:[?#].*)?$/i;

export const extractMoney24hArticleId = (url: string): string | null => {
  const match = MONEY24H_ID_REGEX.exec(url.trim());
  return match?.[1] ?? null;
};

export const decodeHtmlText = (input: string): string =>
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

export const stripHtmlBody = (html: string): string =>
  decodeHtmlText(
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

export const toUtcTimestamp = (raw: string | null): string | null => {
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
