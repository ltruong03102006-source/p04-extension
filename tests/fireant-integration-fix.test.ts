import { describe, expect, it } from 'vitest';
import {
  FireAntAuthProvider,
  FireantSourceAdapter,
  type FireAntCredentialRecord,
  type FireAntCredentialStore,
} from '@/collectors/adapters/fireant';

class MemoryStore implements FireAntCredentialStore {
  record: FireAntCredentialRecord | null = null;
  async get(): Promise<FireAntCredentialRecord | null> {
    return this.record;
  }
  async set(record: FireAntCredentialRecord): Promise<void> {
    this.record = record;
  }
  async clear(): Promise<void> {
    this.record = null;
  }
}

const SITEMAP_MULTI = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
  <url>
    <loc>https://fireant.vn/bai-viet/older/100001</loc>
    <news:news>
      <news:publication_date>2026-12-28T08:00:00+07:00</news:publication_date>
      <news:title>Older</news:title>
    </news:news>
  </url>
  <url>
    <loc>https://fireant.vn/bai-viet/newest/100002</loc>
    <news:news>
      <news:publication_date>2026-12-28T15:00:00+07:00</news:publication_date>
      <news:title>Newest</news:title>
    </news:news>
  </url>
</urlset>`;

const makeArticleHtml = (title: string): string => `<!doctype html>
<html>
  <head>
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      "headline": "${title}",
      "description": "Summary ${title}",
      "articleBody": "Body ${title}",
      "datePublished": "2026-12-28T15:00:00+07:00"
    }
    </script>
  </head>
  <body></body>
</html>`;

describe('FireAnt collection integration & recovery fixes', () => {
  it('sorts sitemap latest-first before applying limit', async () => {
    const adapter = new FireantSourceAdapter({
      fetchImpl: async () => new Response(SITEMAP_MULTI, { status: 200 }),
      now: () => '2026-12-28T10:00:00Z',
    });

    const refs = await adapter.discover({
      scopeId: 'news',
      checkpoint: null,
      cursor: null,
      limit: 1,
      mode: 'initial',
      signal: new AbortController().signal,
    });

    expect(refs).toHaveLength(1);
    expect(refs[0]?.externalId).toBe('100002');
  });

  it('collects news, community posts, and popular symbols without leaking token to public news endpoints', async () => {
    const store = new MemoryStore();
    const requestAuthHeaders = new Map<string, string | undefined>();

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = init?.headers as Record<string, string> | undefined;
      requestAuthHeaders.set(url, headers?.['Authorization']);

      if (url.includes('sitemap-tin-tuc.xml')) {
        return new Response(SITEMAP_MULTI, {
          status: 200,
          headers: { ETag: '"e1"' },
        });
      }
      if (url.includes('/bai-viet/')) {
        return new Response(makeArticleHtml('News Article'), { status: 200 });
      }
      if (url.includes('/posts/popular-symbols/today')) {
        return new Response(
          JSON.stringify([{ symbol: 'vcb', postCount: 42 }]),
          { status: 200 },
        );
      }
      if (url.includes('/posts?type=1')) {
        return new Response(
          JSON.stringify([
            {
              postID: 999001,
              title: 'Bài cộng đồng mẫu',
              content: 'Nhận định cổ phiếu VCB',
              date: '2026-12-28T14:00:00+07:00',
              user: { userID: 77, name: 'Nhà đầu tư A' },
              taggedSymbols: [{ symbol: 'VCB' }],
            },
          ]),
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    };

    const authProvider = new FireAntAuthProvider({
      credentialStore: store,
      fetchImpl: fakeFetch,
      now: () => Date.parse('2026-12-28T10:00:00Z'),
    });
    await authProvider.configure({ token: 'secret-fireant-token' });

    const adapter = new FireantSourceAdapter({
      fetchImpl: fakeFetch,
      authProvider,
      now: () => '2026-12-28T10:00:00Z',
    });

    const page = await adapter.collect({
      scopeId: 'default',
      checkpoint: null,
      cursor: null,
      limit: 2,
      mode: 'initial',
      signal: new AbortController().signal,
    });

    expect(
      requestAuthHeaders.get('https://fireant.vn/sitemap-tin-tuc.xml'),
    ).toBeUndefined();
    expect(
      requestAuthHeaders.get('https://fireant.vn/bai-viet/newest/100002'),
    ).toBeUndefined();

    const normalized = page.rawRecords.map((raw) => adapter.normalize(raw));
    expect(normalized.some((r) => r.type === 'news')).toBe(true);
    expect(normalized.some((r) => r.type === 'post')).toBe(true);
    expect(normalized.some((r) => r.type === 'market_data')).toBe(true);

    const diagnostics = adapter.getDiagnostics();
    expect(diagnostics.news.parsedCount).toBe(2);
    expect(diagnostics.communityPosts.parsedCount).toBe(1);
    expect(diagnostics.popularSymbols.parsedCount).toBe(1);
    expect(JSON.stringify(diagnostics)).not.toContain('secret-fireant-token');
  });

  it('isolates partial detail failure, keeps sitemap uncommitted, and retries failed ref on 304', async () => {
    let failOldArticle = true;
    let callNum = 0;

    const adapter = new FireantSourceAdapter({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('sitemap-tin-tuc.xml')) {
          callNum += 1;
          if (callNum === 1) {
            return new Response(SITEMAP_MULTI, {
              status: 200,
              headers: { ETag: '"etag-1"' },
            });
          }
          return new Response(null, { status: 304 });
        }
        if (url.includes('100001') && failOldArticle) {
          return new Response('Temporary error', { status: 500 });
        }
        return new Response(makeArticleHtml('Recovered Article'), {
          status: 200,
        });
      },
      now: () => '2026-12-28T10:00:00Z',
    });

    const firstPage = await adapter.collect({
      scopeId: 'default',
      checkpoint: null,
      cursor: null,
      limit: 2,
      mode: 'initial',
      signal: new AbortController().signal,
    });
    expect(firstPage.rawRecords).toHaveLength(1);
    expect(adapter.getDiagnostics().news.invalidCount).toBe(1);
    expect(adapter.getSitemapCacheState().etag).toBeNull();

    failOldArticle = false;
    const secondPage = await adapter.collect({
      scopeId: 'default',
      checkpoint: null,
      cursor: null,
      limit: 2,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    expect(secondPage.rawRecords).toHaveLength(1);
    expect(adapter.getDiagnostics().news.invalidCount).toBe(0);
    expect(adapter.getSitemapCacheState().etag).toBe('"etag-1"');
  });

  it('keeps public news working when authorized community API returns 401', async () => {
    const store = new MemoryStore();
    const authProvider = new FireAntAuthProvider({
      credentialStore: store,
      fetchImpl: async () => new Response('[]', { status: 200 }),
      now: () => Date.parse('2026-12-28T10:00:00Z'),
    });
    await authProvider.configure({ token: 'revoked-token' });

    const adapter = new FireantSourceAdapter({
      authProvider,
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('restv2.fireant.vn')) {
          return new Response('Unauthorized', { status: 401 });
        }
        if (url.includes('sitemap-tin-tuc.xml')) {
          return new Response(SITEMAP_MULTI, { status: 200 });
        }
        return new Response(makeArticleHtml('Public News'), { status: 200 });
      },
      now: () => '2026-12-28T10:00:00Z',
    });

    const page = await adapter.collect({
      scopeId: 'default',
      checkpoint: null,
      cursor: null,
      limit: 1,
      mode: 'initial',
      signal: new AbortController().signal,
    });
    expect(page.rawRecords).toHaveLength(1);
    expect(adapter.getDiagnostics().news.parsedCount).toBe(1);
    expect(adapter.getDiagnostics().communityPosts.lastError?.code).toBe(
      'FIREANT_AUTH_REQUIRED',
    );
  });
});
