import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CafefSourceAdapter,
  extractCafefArticleId,
  extractCafefRelatedCompanies,
  parseCafefArticleHtml,
  parseCafefRss,
  toIsoUtcTimestamp,
} from '@/collectors/adapters/cafef';
import { ProcessingPipeline } from '@/collectors/pipeline';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import {
  FileExportSink,
  type DownloadExecutionResult,
  type FileDownloadPort,
} from '@/delivery/sinks';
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

const SAMPLE_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <title>Thị trường chứng khoán | cafef</title>
    <item>
      <title><![CDATA[Tin chứng khoán mẫu &amp; cập nhật]]></title>
      <link>https://cafef.vn/tin-chung-khoan-mau-188261228142619006.chn</link>
      <description><![CDATA[<a href="https://cafef.vn/tin-chung-khoan-mau-188261228142619006.chn"><img src="https://cafefcdn.com/zoom/600_315/sample.jpg" /></a>Tóm tắt bài viết mẫu.]]></description>
      <pubDate>Mon, 28 Dec 2026 14:27:00 +0700</pubDate>
    </item>
    <item>
      <title><![CDATA[Tin chứng khoán mẫu (trùng)]]></title>
      <link>https://cafef.vn/tin-chung-khoan-mau-188261228142619006.chn?utm_source=rss</link>
      <description><![CDATA[Bản trùng lặp trong cùng feed.]]></description>
      <pubDate>Mon, 28 Dec 2026 14:27:00 +0700</pubDate>
    </item>
  </channel>
</rss>`;

const buildArticleHtml = (bodyText: string, dateModified: string): string => `<!doctype html>
<html>
  <head>
    <meta name="keywords" content="chứng khoán, VN-Index, doanh nghiệp" />
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      "mainEntityOfPage": {
        "@type": "WebPage",
        "@id": "https://cafef.vn/tin-chung-khoan-mau-188261228142619006.chn"
      },
      "headline": "Tin chứng khoán mẫu & cập nhật",
      "description": "Tóm tắt bài viết mẫu.",
      "image": {
        "@type": "ImageObject",
        "url": "https://cafefcdn.com/zoom/1200_630/sample.jpg"
      },
      "datePublished": "2026-12-28T14:27:00+07:00",
      "dateModified": "${dateModified}",
      "author": {
        "@type": "Person",
        "name": "Mai Chi"
      }
    }
    </script>
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "position": 1, "item": { "name": "Trang chủ" } },
        { "position": 2, "item": { "name": "Thị trường chứng khoán" } }
      ]
    }
    </script>
  </head>
  <body>
    <div class="detail-content afcbc-body" data-role="content">
      <p>${bodyText}</p>
      <p>Đoạn thứ hai của bài viết.</p>
    </div>
  </body>
</html>`;

class MemoryDownloader implements FileDownloadPort {
  lastContent = '';

  async saveFile(input: {
    readonly filename: string;
    readonly content: string;
  }): Promise<DownloadExecutionResult> {
    this.lastContent = input.content;
    return {
      downloadId: 77,
      filename: input.filename,
      state: 'complete',
      errorMessage: null,
    };
  }
}

let cafefDbCounter = 0;

describe('CafeF parsers', () => {
  it('extracts article ID and converts timestamps to ISO UTC', () => {
    expect(
      extractCafefArticleId(
        'https://cafef.vn/bai-viet-188261228142619006.chn?utm_source=zalo',
      ),
    ).toBe('188261228142619006');
    expect(toIsoUtcTimestamp('2026-12-28T14:27:00+07:00')).toBe(
      '2026-12-28T07:27:00.000Z',
    );
  });

  it('parses RSS 2.0 feed, deduplicates items, and rejects invalid XML', () => {
    const items = parseCafefRss(SAMPLE_RSS, 'thi-truong-chung-khoan');
    expect(items).toHaveLength(1);
    expect(items[0]?.externalId).toBe('188261228142619006');
    expect(items[0]?.title).toBe('Tin chứng khoán mẫu & cập nhật');
    expect(items[0]?.summary).toBe('Tóm tắt bài viết mẫu.');
    expect(items[0]?.publishedAt).toBe('2026-12-28T07:27:00.000Z');
    expect(items[0]?.imageUrl).toBe('https://cafefcdn.com/zoom/600_315/sample.jpg');

    expect(() =>
      parseCafefRss('<html><body>Error page</body></html>', 'home'),
    ).toThrow();
  });

  it('parses article HTML with JSON-LD metadata and falls back to summary_only when body is missing', () => {
    const full = parseCafefArticleHtml(
      buildArticleHtml('Nội dung đầy đủ.', '2026-12-28T14:27:34+07:00'),
      {
        externalId: '188261228142619006',
        canonicalUrl:
          'https://cafef.vn/tin-chung-khoan-mau-188261228142619006.chn',
      },
    );
    expect(full.contentCompleteness).toBe('full');
    expect(full.authorName).toBe('Mai Chi');
    expect(full.category).toBe('Thị trường chứng khoán');
    expect(full.tags).toEqual(['chứng khoán', 'VN-Index', 'doanh nghiệp']);
    expect(full.taggedSymbols).toEqual([]);
    expect(full.relatedCompanies).toEqual([]);
    expect(full.sourceUpdatedAt).toBe('2026-12-28T07:27:34.000Z');
    expect(full.content).toContain('Nội dung đầy đủ.');

    const summaryOnly = parseCafefArticleHtml(
      '<html><head><meta property="og:title" content="Chỉ có tóm tắt" /><meta property="og:description" content="Mô tả ngắn." /><meta property="article:author" content="Biên tập CafeF" /><meta property="article:section" content="Doanh nghiệp" /></head><body></body></html>',
      {
        externalId: '188261228142619999',
        canonicalUrl: 'https://cafef.vn/chi-co-tom-tat-188261228142619999.chn',
      },
    );
    expect(summaryOnly.contentCompleteness).toBe('summary_only');
    expect(summaryOnly.content).toBe('Mô tả ngắn.');
    expect(summaryOnly.authorName).toBe('Biên tập CafeF');
    expect(summaryOnly.category).toBe('Doanh nghiệp');
    expect(summaryOnly.taggedSymbols).toEqual([]);
    expect(summaryOnly.relatedCompanies).toEqual([]);

    expect(() =>
      parseCafefArticleHtml('', {
        externalId: null,
        canonicalUrl: 'https://cafef.vn/empty.chn',
      }),
    ).toThrow();
  });

  it('extracts and deduplicates HOSE, HNX, and UPCOM company links strictly from .detail-content', () => {
    const htmlWithCompanies = `<!doctype html>
<html>
  <head>
    <meta property="og:title" content="MWG tăng trưởng mạnh" />
    <meta property="article:author" content="Nguyễn An" />
    <meta property="article:section" content="Doanh nghiệp" />
  </head>
  <body>
    <a class="s-datacafef" href="/du-lieu/hose/outside-cong-ty-ngoai.chn">OUTSIDE</a>
    <div class="detail-content afcbc-body">
      <p>Cổ phiếu <a class="s-datacafef" href="/du-lieu/hose/mwg-cong-ty-co-phan-dau-tu-the-gioi-di-dong.chn">Thế Giới Di Động</a> dẫn đầu.</p>
      <p>Lặp lại <a class="s-datacafef" href="https://cafef.vn/du-lieu/hose/mwg-cong-ty-co-phan-dau-tu-the-gioi-di-dong.chn?utm_source=test">MWG</a> không được trùng.</p>
      <p>Cùng với <a class="s-datacafef" href="/du-lieu/hnx/shs-cong-ty-chung-khoan-sai-gon-ha-noi.chn">SHS</a> và <a class="s-datacafef" href="/du-lieu/upcom/bsr-loc-hoa-dau-binh-son.chn">BSR</a>.</p>
      <p>Link ngoài bị bỏ qua: <a class="s-datacafef" href="https://evil.example/du-lieu/hose/vcb-fake.chn">VCB</a>.</p>
      <p>Link sai sàn bị bỏ qua: <a class="s-datacafef" href="/du-lieu/otc/abc-fake.chn">ABC</a>.</p>
      <p>Link thường không class bị bỏ qua: <a href="/du-lieu/hose/fpt-cong-ty-fpt.chn">FPT</a>.</p>
      <p>Chữ viết hoa CEO, USD, GDP không bị suy đoán thành mã cổ phiếu.</p>
    </div>
  </body>
</html>`;

    const parsed = parseCafefArticleHtml(htmlWithCompanies, {
      externalId: '188261229000000001',
      canonicalUrl: 'https://cafef.vn/mwg-tang-truong-188261229000000001.chn',
    });

    expect(parsed.authorName).toBe('Nguyễn An');
    expect(parsed.category).toBe('Doanh nghiệp');
    expect(parsed.taggedSymbols).toEqual(['MWG', 'SHS', 'BSR']);
    expect(parsed.relatedCompanies).toEqual([
      {
        symbol: 'MWG',
        exchange: 'HOSE',
        companyName: 'Thế Giới Di Động',
        companyUrl:
          'https://cafef.vn/du-lieu/hose/mwg-cong-ty-co-phan-dau-tu-the-gioi-di-dong.chn',
      },
      {
        symbol: 'SHS',
        exchange: 'HNX',
        companyName: 'SHS',
        companyUrl:
          'https://cafef.vn/du-lieu/hnx/shs-cong-ty-chung-khoan-sai-gon-ha-noi.chn',
      },
      {
        symbol: 'BSR',
        exchange: 'UPCOM',
        companyName: 'BSR',
        companyUrl:
          'https://cafef.vn/du-lieu/upcom/bsr-loc-hoa-dau-binh-son.chn',
      },
    ]);

    const direct = extractCafefRelatedCompanies(
      '<p>Không có liên kết doanh nghiệp, chỉ có HPG và VIC.</p>',
    );
    expect(direct.taggedSymbols).toEqual([]);
    expect(direct.relatedCompanies).toEqual([]);
  });
});

describe('CafeF adapter end-to-end pipeline', () => {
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

  it('deduplicates across categories, versions updates, writes outbox, and exports JSONL', async () => {
    let bodyVersion = 'Nội dung phiên bản 1.';
    let modified = '2026-12-28T14:27:34+07:00';

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('.rss')) {
        return new Response(SAMPLE_RSS, { status: 200 });
      }
      return new Response(buildArticleHtml(bodyVersion, modified), {
        status: 200,
      });
    };

    const adapter = new CafefSourceAdapter({
      fetchImpl: fakeFetch,
      now: () => '2026-12-28T07:30:00Z',
    });

    const db = new FinancialCollectorDatabase(
      `test-cafef-db-${(cafefDbCounter += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-28T07:30:00Z',
    });
    const pipeline = new ProcessingPipeline(persistence);
    const outboxRepo = new DexieOutboxRepository(db);
    const deliveryRepo = new DexieDeliveryStateRepository(db);
    const batchRepo = new DexieExportBatchRepository(db);
    const recordRepo = new DexieFinancialRecordRepository(db);
    const downloader = new MemoryDownloader();
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: outboxRepo,
      deliveryStateRepository: deliveryRepo,
      exportBatchRepository: batchRepo,
      recordRepository: recordRepo,
      fileSink: new FileExportSink({ downloader, format: 'jsonl' }),
      downloader,
      now: () => Date.parse('2026-12-28T07:35:00Z'),
    });

    const pageCat1 = await adapter.collect({
      scopeId: 'thi-truong-chung-khoan',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'initial',
      signal: new AbortController().signal,
    });
    const res1 = await pipeline.processBatch({
      rawRecords: pageCat1.rawRecords,
      adapter,
      collectedAt: '2026-12-28T07:30:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: 'cafef',
        scopeId: 'thi-truong-chung-khoan',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });
    expect(res1.insertedCount).toBe(1);

    const pageCat2 = await adapter.collect({
      scopeId: 'doanh-nghiep',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'initial',
      signal: new AbortController().signal,
    });
    const res2 = await pipeline.processBatch({
      rawRecords: pageCat2.rawRecords,
      adapter,
      collectedAt: '2026-12-28T07:31:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: 'cafef',
        scopeId: 'doanh-nghiep',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });
    expect(res2.unchangedCount).toBe(1);
    expect(await recordRepo.count('cafef')).toBe(1);

    bodyVersion = 'Nội dung đã chỉnh sửa phiên bản 2.';
    modified = '2026-12-28T14:40:00+07:00';
    const pageUpdated = await adapter.collect({
      scopeId: 'thi-truong-chung-khoan',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    const res3 = await pipeline.processBatch({
      rawRecords: pageUpdated.rawRecords,
      adapter,
      collectedAt: '2026-12-28T07:45:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: 'cafef',
        scopeId: 'thi-truong-chung-khoan',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });
    expect(res3.updatedCount).toBe(1);
    expect(await recordRepo.count('cafef')).toBe(1);
    expect(await outboxRepo.count()).toBe(2);

    const exported = await dispatcher.exportIncremental({
      format: 'jsonl',
      filter: { sourceId: 'cafef' },
    });
    expect(exported.exportedCount).toBe(2);
    expect(downloader.lastContent.split('\n')).toHaveLength(2);
    expect(downloader.lastContent).toContain('"taggedSymbols":[]');
    expect(downloader.lastContent).toContain('"relatedCompanies":[]');
  });

  it('persists CafeF taggedSymbols and relatedCompanies into IndexedDB and exports JSON', async () => {
    const mwgHtml = `<!doctype html>
<html>
  <head>
    <meta property="og:title" content="MWG báo lãi quý mới" />
    <meta property="article:author" content="Phóng viên CafeF" />
    <meta property="article:section" content="Thị trường chứng khoán" />
  </head>
  <body>
    <div class="detail-content afcbc-body">
      <p>Tin về <a class="s-datacafef" href="/du-lieu/hose/mwg-cong-ty-co-phan-dau-tu-the-gioi-di-dong.chn">CTCP Đầu tư Thế Giới Di Động</a>.</p>
    </div>
  </body>
</html>`;

    const adapter = new CafefSourceAdapter({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('.rss')) {
          return new Response(SAMPLE_RSS, { status: 200 });
        }
        return new Response(mwgHtml, { status: 200 });
      },
      now: () => '2026-12-29T03:20:00Z',
    });

    const db = new FinancialCollectorDatabase(
      `test-cafef-symbols-${(cafefDbCounter += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T03:20:00Z',
    });
    const pipeline = new ProcessingPipeline(persistence);
    const page = await adapter.collect({
      scopeId: 'thi-truong-chung-khoan',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'initial',
      signal: new AbortController().signal,
    });
    const res = await pipeline.processBatch({
      rawRecords: page.rawRecords,
      adapter,
      collectedAt: '2026-12-29T03:20:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: 'cafef',
        scopeId: 'thi-truong-chung-khoan',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });
    expect(res.insertedCount).toBe(1);

    const recordRepo = new DexieFinancialRecordRepository(db);
    const saved = await recordRepo.query({ sourceId: 'cafef' });
    expect(saved.items[0]?.metadata['taggedSymbols']).toEqual(['MWG']);
    expect(saved.items[0]?.metadata['relatedCompanies']).toEqual([
      {
        symbol: 'MWG',
        exchange: 'HOSE',
        companyName: 'CTCP Đầu tư Thế Giới Di Động',
        companyUrl:
          'https://cafef.vn/du-lieu/hose/mwg-cong-ty-co-phan-dau-tu-the-gioi-di-dong.chn',
      },
    ]);

    const downloader = new MemoryDownloader();
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: new DexieOutboxRepository(db),
      deliveryStateRepository: new DexieDeliveryStateRepository(db),
      exportBatchRepository: new DexieExportBatchRepository(db),
      recordRepository: recordRepo,
      fileSink: new FileExportSink({ downloader, format: 'json' }),
      downloader,
      now: () => Date.parse('2026-12-29T03:21:00Z'),
    });
    const exported = await dispatcher.exportIncremental({
      format: 'json',
      filter: { sourceId: 'cafef' },
    });
    expect(exported.exportedCount).toBe(1);
    expect(downloader.lastContent).toContain('"MWG"');
    expect(downloader.lastContent).toContain('"exchange": "HOSE"');
  });
});
