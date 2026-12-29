import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  Money24hSourceAdapter,
  parseMoney24hCommunityFeedResponse,
  parseMoney24hShortsFeedResponse,
} from '@/collectors/adapters/money24h';
import { ProcessingPipeline } from '@/collectors/pipeline';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import {
  FileExportSink,
  type DownloadExecutionResult,
  type FileDownloadPort,
} from '@/delivery/sinks';
import {
  computeRecordBreakdown,
  getRecordTypeDisplayLabel,
} from '@/features/dashboard/models/ui-models';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieDeliveryStateRepository,
  DexieExportBatchRepository,
  DexieFinancialRecordRepository,
  DexieOutboxRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const LIVE_COMMUNITY_RESPONSE = {
  status: 200,
  message: 'success',
  data: {
    list: [
      {
        article_id: 2875874,
        id: 2875874,
        article_type: 'USER_ARTICLE',
        title: '',
        content: {
          body: {
            align: 0,
            children: [
              { text: [{ text: 'Dạ 9.04%' }], type: 1 },
              { text: [{ text: 'MBV - cn Thủ Đức' }], type: 1 },
              { text: [{ text: 'Liên hệ em hỗ trợ' }], type: 1 },
              { text: [{ text: 'Tặng quà Tết' }], type: 1 },
              { text: [{ text: 'Thùy Vân' }], type: 1 },
              { text: [{ text: '974 Kha Vạn Cân, Tp. HCM' }], type: 1 },
              {
                image:
                  'https://cdn.24hmoney.vn/upload/img/2026-4/news-body-img/2026-12-29/sample.jpg',
                type: 2,
              },
            ],
          },
        },
        preview_content: '',
        published_date: 1798514837,
        user_uid: 'SECRET_USER_UID',
        c_publisher_username: 'SECRET_USERNAME',
        user_editor_id: 218,
        user_editor_name: 'Bùi Anh Thơ',
        user_editor_position: [],
        user_editor_rank_name: '',
        like: 0,
        comment_total: 0,
        share_total: 0,
        share_tags: [],
        article_category_id: 55,
        item_type: 'news_user',
        thumbnail: '',
        thumbnail_url: '',
        video_url: '',
        images: null,
      },
    ],
  },
};

const LIVE_SHORTS_RESPONSE = {
  status: 200,
  message: 'success',
  data: [
    {
      article_id: 2875759,
      id: 2875759,
      article_type: 'NORMAL_ARTICLE',
      title: 'Ngoại gom VNM 34.53 tỷ',
      content: {
        body: {
          children: [{ text: [{ text: 'Khối ngoại gom ròng VNM.' }], type: 1 }],
        },
      },
      published_date: 1798515000,
      user_uid: 'SECRET_SHORTS_UID',
      user_editor_id: 254287,
      user_editor_name: 'Nguyễn Mạnh Hùng',
      user_editor_position: ['Founder ManhHung.vn'],
      user_editor_rank_name: 'VIP',
      like: 0,
      comment_total: 0,
      share_total: 0,
      article_category_id: 74,
      share_url: '',
      shorts_thumbnail_url:
        'https://cdn.24hmoney.vn/upload/img/2026-4/video-avatar/2026-12-29/thumb.jpg',
      shorts_video_url:
        'https://cdn.24hmoney.vn/upload/video/2026-4/2026-12-29/video.mp4',
      shorts_duration: 0,
    },
  ],
};

class MemoryDownloader implements FileDownloadPort {
  lastContent = '';

  async saveFile(input: {
    readonly filename: string;
    readonly content: string;
  }): Promise<DownloadExecutionResult> {
    this.lastContent = input.content;
    return {
      downloadId: 801,
      filename: input.filename,
      state: 'complete',
      errorMessage: null,
    };
  }
}

let dbIdx = 0;

describe('24HMoney community & shorts parsers and pipeline', () => {
  const dbs: FinancialCollectorDatabase[] = [];

  afterEach(async () => {
    while (dbs.length > 0) {
      const db = dbs.pop();
      if (db) {
        const name = db.name;
        closeDatabase(db);
        await FinancialCollectorDatabase.delete(name);
      }
    }
  });

  it('parses community post without title (7 blocks), excludes user_uid, and classifies USER_ARTICLE as post', () => {
    const parsed = parseMoney24hCommunityFeedResponse(LIVE_COMMUNITY_RESPONSE);
    expect(parsed.invalidCount).toBe(0);
    expect(parsed.items).toHaveLength(1);
    const post = parsed.items[0]!;
    expect(post.externalId).toBe('2875874');
    expect(post.contentType).toBe('post');
    expect(post.articleType).toBe('USER_ARTICLE');
    expect(post.title).toBeNull();
    expect(post.contentCompleteness).toBe('full');
    expect(post.content).toContain('Dạ 9.04%');
    expect(post.content).toContain('974 Kha Vạn Cân, Tp. HCM');
    expect(post.imageUrls).toHaveLength(1);
    expect(post.itemType).toBe('news_user');
    expect(post.categoryId).toBe('55');
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('SECRET_USER_UID');
    expect(serialized).not.toContain('SECRET_USERNAME');
  });

  it('parses shorts array with shorts_duration = 0, URLs only, and NORMAL_ARTICLE classification', () => {
    const parsed = parseMoney24hShortsFeedResponse(LIVE_SHORTS_RESPONSE);
    expect(parsed.invalidCount).toBe(0);
    expect(parsed.items).toHaveLength(1);
    const shortItem = parsed.items[0]!;
    expect(shortItem.externalId).toBe('2875759');
    expect(shortItem.contentType).toBe('news');
    expect(shortItem.contentFormat).toBe('short');
    expect(shortItem.articleType).toBe('NORMAL_ARTICLE');
    expect(shortItem.shortsDuration).toBe(0);
    expect(shortItem.authorPosition).toEqual(['Founder ManhHung.vn']);
    expect(shortItem.authorRank).toBe('VIP');
    expect(shortItem.videoUrls).toEqual([
      'https://cdn.24hmoney.vn/upload/video/2026-4/2026-12-29/video.mp4',
    ]);
    expect(JSON.stringify(parsed)).not.toContain('SECRET_SHORTS_UID');
  });

  it('rejects invalid envelopes and keeps image-only community posts', () => {
    expect(() =>
      parseMoney24hCommunityFeedResponse({ status: 200, data: {} }),
    ).toThrow();
    expect(() =>
      parseMoney24hShortsFeedResponse({ status: 200, data: {} }),
    ).toThrow();

    const imageOnly = parseMoney24hCommunityFeedResponse({
      status: 200,
      data: {
        list: [
          {
            article_id: 9999001,
            article_type: 'USER_ARTICLE',
            title: '',
            content: { body: { children: [] } },
            images: ['https://cdn.24hmoney.vn/only-image.jpg'],
            published_date: 1798515000,
          },
        ],
      },
    });
    expect(imageOnly.items).toHaveLength(1);
    expect(imageOnly.items[0]?.imageUrls).toEqual([
      'https://cdn.24hmoney.vn/only-image.jpg',
    ]);
  });

  it('persists community and shorts idempotently, exports JSONL metadata, and isolates failures', async () => {
    const adapter = new Money24hSourceAdapter({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('get_all_social_news')) {
          return new Response(JSON.stringify(LIVE_COMMUNITY_RESPONSE), {
            status: 200,
          });
        }
        if (url.includes('/news/shorts')) {
          return new Response(JSON.stringify(LIVE_SHORTS_RESPONSE), {
            status: 200,
          });
        }
        return new Response('unavailable', { status: 500 });
      },
      now: () => '2026-12-29T03:45:00Z',
    });

    const db = new FinancialCollectorDatabase(
      `test-m24-social-${(dbIdx += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T03:45:00Z',
    });
    const pipeline = new ProcessingPipeline(persistence);

    const communityPage = await adapter.collect({
      scopeId: 'community',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    const shortsPage = await adapter.collect({
      scopeId: 'shorts',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'incremental',
      signal: new AbortController().signal,
    });

    const cp = (scopeId: string) => ({
      schemaVersion: 1,
      sourceId: '24hmoney',
      scopeId,
      cursor: null,
      highWatermark: null,
      lastSeenExternalId: null,
      lastSuccessfulCollectedAt: null,
    });

    const r1 = await pipeline.processBatch({
      rawRecords: communityPage.rawRecords,
      adapter,
      collectedAt: '2026-12-29T03:45:00Z',
      checkpoint: cp('community'),
    });
    const r2 = await pipeline.processBatch({
      rawRecords: shortsPage.rawRecords,
      adapter,
      collectedAt: '2026-12-29T03:45:00Z',
      checkpoint: cp('shorts'),
    });
    const r3 = await pipeline.processBatch({
      rawRecords: communityPage.rawRecords,
      adapter,
      collectedAt: '2026-12-29T03:46:00Z',
      checkpoint: cp('community'),
    });

    expect(r1.insertedCount).toBe(1);
    expect(r2.insertedCount).toBe(1);
    expect(r3.unchangedCount).toBe(1);

    const recordRepo = new DexieFinancialRecordRepository(db);
    const saved = await recordRepo.query({ sourceId: '24hmoney', limit: 10 });
    expect(saved.total).toBe(2);

    const postRec = saved.items.find((r) => r.type === 'post')!;
    const shortRec = saved.items.find((r) => r.type === 'news')!;
    expect(getRecordTypeDisplayLabel(postRec)).toBe('Bài cộng đồng');
    expect(getRecordTypeDisplayLabel(shortRec)).toBe('Shorts');

    const breakdown = computeRecordBreakdown(saved.items);
    expect(breakdown.communityPosts).toBe(1);
    expect(breakdown.articles).toBe(1);
    expect(breakdown.shorts).toBe(1);

    const downloader = new MemoryDownloader();
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: new DexieOutboxRepository(db),
      deliveryStateRepository: new DexieDeliveryStateRepository(db),
      exportBatchRepository: new DexieExportBatchRepository(db),
      recordRepository: recordRepo,
      fileSink: new FileExportSink({ downloader, format: 'jsonl' }),
      downloader,
      now: () => Date.parse('2026-12-29T03:50:00Z'),
    });
    const exported = await dispatcher.exportIncremental({
      format: 'jsonl',
      filter: { sourceId: '24hmoney' },
    });
    expect(exported.exportedCount).toBe(2);
    expect(downloader.lastContent).toContain('"articleType":"USER_ARTICLE"');
    expect(downloader.lastContent).toContain('"contentFormat":"short"');
    expect(downloader.lastContent).toContain('"shortsDuration":0');
  });
});
