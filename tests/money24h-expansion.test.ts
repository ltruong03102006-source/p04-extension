import { describe, expect, it } from 'vitest';
import {
  Money24hSourceAdapter,
  extractBodyFromChildren,
  parseMoney24hArticleDetailResponse,
  parseMoney24hArticleFeedResponse,
  parseShareTags,
} from '@/collectors/adapters/money24h';

describe('24HMoney public data expansion parsers', () => {
  it('extracts mixed text and image blocks in order from nested body children', () => {
    const parsed = extractBodyFromChildren({
      children: [
        { text: [{ text: 'Đoạn mở đầu.' }, { text: ' Tiếp nối.' }] },
        { image: 'https://cdn.24hmoney.vn/img-1.jpg' },
        { text: [{ text: 'Đoạn kết luận.' }] },
      ],
    });
    expect(parsed.hasBody).toBe(true);
    expect(parsed.content).toBe('Đoạn mở đầu. Tiếp nối.\nĐoạn kết luận.');
    expect(parsed.imageUrls).toEqual(['https://cdn.24hmoney.vn/img-1.jpg']);
  });

  it('filters share_tags using object_type and valid stock ticker format', () => {
    const symbols = parseShareTags([
      { symbol: 'BID', object_type: 'symbol' },
      { symbol: '10', object_type: 'symbol' },
      { symbol: 'BANK', object_type: 'category' },
      { symbol: 'vcb', object_type: 'symbol' },
    ]);
    expect(symbols).toEqual(['BID', 'VCB']);
  });

  it('parses nested article detail without hardcoding group indices', () => {
    const detailPayload = {
      status: 200,
      message: 'success',
      data: [
        {
          data: [
            {
              data: [
                {
                  body: {
                    children: [
                      { text: [{ text: 'Nội dung đầy đủ bài 2875544.' }] },
                    ],
                  },
                },
              ],
            },
          ],
        },
        {
          data: [
            {
              data: [
                {
                  article_id: 2875544,
                  title: 'Tổng hợp thị trường 28/12/2026',
                  preview_content: 'Tóm tắt ngắn.',
                  published_date: 1798446312,
                  author: 'Chuyên gia 24H',
                  share_tags: [{ symbol: 'BID', object_type: 'symbol' }],
                },
              ],
            },
          ],
        },
      ],
    };

    const parsed = parseMoney24hArticleDetailResponse(
      detailPayload,
      '2875544',
      'kol',
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.externalId).toBe('2875544');
    expect(parsed?.contentCompleteness).toBe('full');
    expect(parsed?.content).toBe('Nội dung đầy đủ bài 2875544.');
    expect(parsed?.taggedSymbols).toEqual(['BID']);
  });

  it('deduplicates across feeds while preserving feed membership and full content', async () => {
    const sharedSummary = {
      status: 200,
      data: [
        {
          article_id: 2875544,
          title: 'Bài dùng chung',
          preview_content: 'Chỉ tóm tắt',
          published_date: 1798446312,
          share_tags: [{ symbol: 'VCB', object_type: 'symbol' }],
        },
      ],
    };
    const sharedFull = {
      status: 200,
      data: [
        {
          news_id: 2875544,
          news_title: 'Bài dùng chung',
          publish_time: 1798446312,
          content: {
            body: {
              children: [{ text: [{ text: 'Toàn văn đầy đủ.' }] }],
            },
          },
        },
      ],
    };

    const parsedKol = parseMoney24hArticleFeedResponse(sharedSummary, 'kol');
    expect(parsedKol.items).toHaveLength(1);
    expect(parsedKol.items[0]?.contentCompleteness).toBe('summary_only');

    const adapter = new Money24hSourceAdapter({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('enterprise.24hmoney.vn')) {
          return new Response(JSON.stringify(sharedFull), { status: 200 });
        }
        return new Response(JSON.stringify(sharedSummary), { status: 200 });
      },
      now: () => '2026-12-29T03:00:00Z',
    });

    const result = await adapter.collectPublicFeeds({
      signal: new AbortController().signal,
    });
    expect(result.references).toHaveLength(1);
    const ref = result.references[0]!;
    const raw = await adapter.fetchDetail(ref, {
      scopeId: 'all-public-feeds',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    const record = adapter.normalize(raw);
    expect(record.content).toBe('Toàn văn đầy đủ.');
    expect(record.metadata['contentCompleteness']).toBe('full');
    const feeds = record.metadata['feeds'] as string[];
    expect(feeds).toContain('enterprise_news');
    expect(feeds).toContain('kol');
    expect(feeds).toContain('top_hot');
    expect(feeds).toContain('top_comment');
    expect(feeds).toContain('academy');
  });
});
