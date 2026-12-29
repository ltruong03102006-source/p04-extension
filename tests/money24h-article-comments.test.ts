import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  Money24hSourceAdapter,
  parseMoney24hArticleCommentsResponse,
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
  getCommentSubtype,
  getRelatedArticleComments,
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

const VERIFIED_LIVE_ARTICLE_COMMENTS = {
  status: 200,
  message: 'success',
  data: [
    {
      id: 1004084,
      c_app_user_id: '810001',
      device_id: 'SECRET_DEVICE_ID_1',
      rep_id: 0,
      c_rep_id: '0',
      new_id: 2875544,
      user_name: 'Thuận',
      content: 'Phân tích bài viết rất chi tiết.',
      like_qtty: 1,
      published_at: 1798448616,
      reps: [
        {
          id: 1004093,
          c_app_user_id: '810002',
          device_id: 'SECRET_DEVICE_ID_2',
          rep_id: 1004084,
          c_rep_id: '1004084',
          new_id: 2875544,
          user_name: 'Minh',
          content:
            '<a href="https://24hmoney.vn/u/1" role="t19-tag-user">Thuận</a> đồng ý với góc nhìn này',
          like_qtty: 2,
          published_at: 1798448900,
          reps: [],
        },
      ],
    },
    {
      id: 1004290,
      c_app_user_id: '810003',
      rep_id: 0,
      c_rep_id: '0',
      new_id: 2875544,
      user_name: 'Lan',
      content: 'Quan tâm mã BID.',
      like_qtty: 4,
      published_at: 1798449000,
      reps: [
        {
          id: 1004303,
          c_app_user_id: '810004',
          rep_id: 1004290,
          c_rep_id: '1004290',
          new_id: 2875544,
          user_name: 'Hùng',
          content: 'BID đang tích lũy tốt.',
          like_qtty: 0,
          published_at: 1798449100,
          reps: [],
        },
        {
          id: 1004325,
          c_app_user_id: '810005',
          rep_id: 1004290,
          c_rep_id: '1004290',
          new_id: 2875544,
          user_name: 'An',
          content: 'Cảm ơn bác.',
          like_qtty: 1,
          published_at: 1798449200,
          reps: [],
        },
      ],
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
      downloadId: 701,
      filename: input.filename,
      state: 'complete',
      errorMessage: null,
    };
  }
}

let dbCounter = 0;

describe('24HMoney article comments & replies parser and pipeline', () => {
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

  it('parses verified array response, nested replies, strips HTML links, and excludes device_id', () => {
    const parsed = parseMoney24hArticleCommentsResponse(
      VERIFIED_LIVE_ARTICLE_COMMENTS,
      '2875544',
    );
    expect(parsed.invalidCount).toBe(0);
    expect(parsed.items).toHaveLength(5);
    expect(parsed.replyCount).toBe(3);

    const root = parsed.items.find((c) => c.externalId === '1004084');
    const reply = parsed.items.find((c) => c.externalId === '1004093');
    const reply303 = parsed.items.find((c) => c.externalId === '1004303');
    const reply325 = parsed.items.find((c) => c.externalId === '1004325');

    expect(root?.commentKind).toBe('article_comment');
    expect(root?.parentCommentExternalId).toBeNull();
    expect(root?.articleExternalId).toBe('2875544');
    expect(root?.publishedAt).toBe(new Date(1798448616 * 1000).toISOString());

    expect(reply?.commentKind).toBe('reply');
    expect(reply?.parentCommentExternalId).toBe('1004084');
    expect(reply?.content).toBe('Thuận đồng ý với góc nhìn này');

    expect(reply303?.parentCommentExternalId).toBe('1004290');
    expect(reply325?.parentCommentExternalId).toBe('1004290');

    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('SECRET_DEVICE_ID_1');
    expect(serialized).not.toContain('SECRET_DEVICE_ID_2');
  });

  it('accepts fallback data.comments envelope and throws structured error on invalid schema', () => {
    const parsed = parseMoney24hArticleCommentsResponse(
      {
        status: 200,
        message: 'success',
        data: {
          comments: VERIFIED_LIVE_ARTICLE_COMMENTS.data,
        },
      },
      '2875544',
    );
    expect(parsed.items).toHaveLength(5);

    expect(() =>
      parseMoney24hArticleCommentsResponse({ status: 200, data: 'bad' }, '1'),
    ).toThrow(/does not match expected schema/);
  });

  it('persists article comments and replies idempotently, preserves parentId in export, and computes UI breakdown', async () => {
    const adapter = new Money24hSourceAdapter({
      fetchImpl: async () =>
        new Response(JSON.stringify(VERIFIED_LIVE_ARTICLE_COMMENTS), {
          status: 200,
        }),
      now: () => '2026-12-29T04:00:00Z',
    });

    const db = new FinancialCollectorDatabase(
      `test-m24-article-comments-${(dbCounter += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T04:00:00Z',
    });
    const pipeline = new ProcessingPipeline(persistence);

    const page = await adapter.collect({
      scopeId: 'article-comments:2875544',
      checkpoint: null,
      cursor: null,
      limit: 10,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    expect(page.rawRecords).toHaveLength(5);

    const checkpoint = {
      schemaVersion: 1,
      sourceId: '24hmoney',
      scopeId: 'article-comments:2875544',
      cursor: null,
      highWatermark: null,
      lastSeenExternalId: null,
      lastSuccessfulCollectedAt: null,
    };

    const first = await pipeline.processBatch({
      rawRecords: page.rawRecords,
      adapter,
      collectedAt: '2026-12-29T04:00:00Z',
      checkpoint,
    });
    expect(first.insertedCount).toBe(5);

    const second = await pipeline.processBatch({
      rawRecords: page.rawRecords,
      adapter,
      collectedAt: '2026-12-29T04:05:00Z',
      checkpoint,
    });
    expect(second.insertedCount).toBe(0);
    expect(second.unchangedCount).toBe(5);

    const recordRepo = new DexieFinancialRecordRepository(db);
    const saved = await recordRepo.query({
      sourceId: '24hmoney',
      type: 'comment',
    });
    expect(saved.total).toBe(5);

    const replyRecord = saved.items.find((r) => r.externalId === '1004093');
    const rootRecord = saved.items.find((r) => r.externalId === '1004084');
    expect(rootRecord?.parentId).toBe('24hmoney:news:2875544');
    expect(replyRecord?.parentId).toBe('24hmoney:comment:1004084');
    expect(getCommentSubtype(rootRecord!)).toBe('article_comment');
    expect(getCommentSubtype(replyRecord!)).toBe('reply');

    const breakdown = computeRecordBreakdown(saved.items);
    expect(breakdown.articleComments).toBe(2);
    expect(breakdown.replies).toBe(3);
    expect(breakdown.stockComments).toBe(0);

    const related = getRelatedArticleComments(
      {
        ...rootRecord!,
        type: 'news',
        externalId: '2875544',
      },
      saved.items,
    );
    expect(related).toHaveLength(5);

    const downloader = new MemoryDownloader();
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: new DexieOutboxRepository(db),
      deliveryStateRepository: new DexieDeliveryStateRepository(db),
      exportBatchRepository: new DexieExportBatchRepository(db),
      recordRepository: recordRepo,
      fileSink: new FileExportSink({ downloader, format: 'jsonl' }),
      downloader,
      now: () => Date.parse('2026-12-29T04:10:00Z'),
    });
    const exported = await dispatcher.exportIncremental({
      format: 'jsonl',
      filter: { sourceId: '24hmoney', contentType: 'comment' },
    });
    expect(exported.exportedCount).toBe(5);
    expect(downloader.lastContent).toContain('"parentId":"24hmoney:comment:1004084"');
    expect(downloader.lastContent).toContain('"articleExternalId":"2875544"');
    expect(downloader.lastContent).toContain('"commentKind":"reply"');
  });

  it('isolates article comments failure from article discovery', async () => {
    const adapter = new Money24hSourceAdapter({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('get_list_comment')) {
          return new Response('server error', { status: 500 });
        }
        if (url.includes('enterprise.24hmoney.vn')) {
          return new Response(
            JSON.stringify({
              status: 200,
              data: [
                {
                  news_id: 2875544,
                  news_title: 'Bài kiểm thử cô lập lỗi',
                  publish_time: 1798446312,
                  comment_count: 5,
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ status: 200, data: [] }), {
          status: 200,
        });
      },
      now: () => '2026-12-29T04:00:00Z',
    });

    const refs = await adapter.discover({
      scopeId: 'all',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    expect(refs.some((ref) => ref.type === 'news' && ref.externalId === '2875544')).toBe(
      true,
    );
  });
});
