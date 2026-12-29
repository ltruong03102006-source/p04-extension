export const TELEGRAM_PUBLIC_BASE_URL = 'https://t.me';

export const TELEGRAM_PUBLIC_CHANNELS: readonly string[] = [
  'Richkidtradings',
  'TacchienUnderground',
  'FinancialStreetVN',
  'tradecoinundergroundchannel',
  'MarginUnderground',
  'AirdropUGChannel',
  'AltcoinSignalUG',
  'HocvienUndergroundNew',
  'chungkhoanUG',
  'LucyZubuUG',
];

export interface ParsedTelegramPublicPost {
  readonly externalId: string;
  readonly postId: string;
  readonly channelUsername: string;
  readonly channelTitle: string | null;
  readonly content: string | null;
  readonly publishedAt: string | null;
  readonly viewCount: number | null;
  readonly imageUrls: readonly string[];
  readonly canonicalUrl: string;
}

const decodeEntities = (input: string): string =>
  input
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

const stripMessageHtml = (html: string): string =>
  decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<i[^>]*class="emoji"[^>]*><b>([^<]*)<\/b><\/i>/gi, '$1')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export const parseTelegramViewCount = (
  raw: string | null | undefined,
): number | null => {
  if (!raw) {
    return null;
  }
  const cleaned = raw.trim().toUpperCase().replace(/,/g, '');
  const match = /^(\d+(?:\.\d+)?)([KM]?)$/.exec(cleaned);
  if (!match?.[1]) {
    return null;
  }
  const base = Number.parseFloat(match[1]);
  if (!Number.isFinite(base)) {
    return null;
  }
  const suffix = match[2];
  if (suffix === 'K') {
    return Math.round(base * 1_000);
  }
  if (suffix === 'M') {
    return Math.round(base * 1_000_000);
  }
  return Math.round(base);
};

const extractOgTitle = (html: string): string | null => {
  const match =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(
      html,
    );
  const raw = match?.[1] ? decodeEntities(match[1]).trim() : '';
  return raw.length > 0 ? raw : null;
};

const extractBlockByClass = (
  html: string,
  className: string,
): string | null => {
  const marker = new RegExp(
    `<div[^>]*class=["'][^"']*${className}[^"']*["'][^>]*>`,
    'i',
  ).exec(html);
  if (!marker || marker.index === undefined) {
    return null;
  }
  const start = marker.index + marker[0].length;
  const rest = html.slice(start);
  const divToken = /<\/?div\b[^>]*>/gi;
  let depth = 1;
  let token = divToken.exec(rest);
  while (token !== null) {
    if (token[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0) {
        return rest.slice(0, token.index);
      }
    } else {
      depth += 1;
    }
    token = divToken.exec(rest);
  }
  return null;
};

export const parseTelegramPublicChannelHtml = (
  html: string,
  channelUsername: string,
): readonly ParsedTelegramPublicPost[] => {
  const channelTitle = extractOgTitle(html);
  const chunks = html.split(/<div class="tgme_widget_message_wrap\b/i).slice(1);
  const results: ParsedTelegramPublicPost[] = [];
  const seen = new Set<string>();

  for (const chunk of chunks) {
    const postMatch = /data-post=["']([^"'/]+)\/(\d+)["']/i.exec(chunk);
    const rawChannel = postMatch?.[1]?.trim();
    const postId = postMatch?.[2]?.trim();
    if (!rawChannel || !postId) {
      continue;
    }
    const externalId = `${rawChannel}/${postId}`;
    if (seen.has(externalId)) {
      continue;
    }
    seen.add(externalId);

    const textHtml = extractBlockByClass(chunk, 'tgme_widget_message_text');
    const content = textHtml ? stripMessageHtml(textHtml) || null : null;

    const imageUrls: string[] = [];
    const seenImages = new Set<string>();
    const bgRegex = /background-image:url\(['"]?(https:\/\/[^'")\s]+)['"]?\)/gi;
    let imgMatch = bgRegex.exec(chunk);
    while (imgMatch !== null) {
      const url = imgMatch[1]?.trim();
      if (url && !seenImages.has(url)) {
        seenImages.add(url);
        imageUrls.push(url);
      }
      imgMatch = bgRegex.exec(chunk);
    }

    if (!content && imageUrls.length === 0) {
      continue;
    }

    const timeMatch = /<time[^>]+datetime=["']([^"']+)["']/i.exec(chunk);
    const parsedTimeMs = timeMatch?.[1] ? Date.parse(timeMatch[1]) : Number.NaN;
    const publishedAt = Number.isFinite(parsedTimeMs)
      ? new Date(parsedTimeMs).toISOString()
      : null;

    const viewsMatch =
      /class=["'][^"']*tgme_widget_message_views[^"']*["'][^>]*>([^<]+)</i.exec(
        chunk,
      );
    const viewCount = parseTelegramViewCount(viewsMatch?.[1] ?? null);

    results.push({
      externalId,
      postId,
      channelUsername: rawChannel || channelUsername,
      channelTitle,
      content,
      publishedAt,
      viewCount,
      imageUrls,
      canonicalUrl: `${TELEGRAM_PUBLIC_BASE_URL}/${rawChannel}/${postId}`,
    });
  }

  return results;
};
