import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FireantSourceAdapter,
  extractFireantArticleId,
  parseFireantArticleHtml,
  parseFireantNewsSitemap,
} from '@/collectors/adapters/fireant';
import {
  Money24hSourceAdapter,
  extractMoney24hArticleId,
  parseMoney24hArticleHtml,
  parseMoney24hListingHtml,
} from '@/collectors/adapters/money24h';
import { ConcurrencyManager } from '@/collectors/concurrency';
import {
  CollectionLifecycleManager,
  CollectionOrchestrator,
} from '@/collectors/orchestrator';
import { DEFAULT_COLLECTION_CONFIG } from '@/collectors/policies';
import { SourceRateLimiter } from '@/collectors/rate-limit';
import { SourceRegistry } from '@/collectors/registry';
import { CollectionScheduler } from '@/collectors/scheduler';
import { SourceWorker } from '@/collectors/workers';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import {
  FileExportSink,
  type DownloadExecutionResult,
  type FileDownloadPort,
} from '@/delivery/sinks';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository,
  DexieCollectionRunRepository,
  DexieDeliveryStateRepository,
  DexieExportBatchRepository,
  DexieFinancialRecordRepository,
  DexieOutboxRepository,
  DexieSettingsRepository,
  DexieSourceStateRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const FIREANT_SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
  <url>
    <loc>https://fireant.vn/bai-viet/kinh-te-2026-du-bao-2027/43329320</loc>
    <news:news>
      <news:publication><news:name>FireAnt</news:name><news:language>vi</news:language></news:publication>
      <news:publication_date>2026-12-28T14:22:00+07:00</news:publication_date>
      <news:title>Kinh tế 2026, dự báo 2027</news:title>
    </news:news>
  </url>
  <url>
    <loc>https://fireant.vn/bai-viet/kinh-te-2026-du-bao-2027/43329320?utm_source=test</loc>
    <news:news>
      <news:publication_date>2026-12-28T14:22:00+07:00</news:publication_date>
      <news:title>Kinh tế 2026, dự báo 2027 (dup)</news:title>
    </news:news>
  </url>
</urlset>`;

const FIREANT_ARTICLE_HTML = `<!doctype html>
<html>
  <head>
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      "headline": "Kinh tế 2026, dự báo 2027",
      "description": "Tóm tắt FireAnt.",
      "articleBody": "<p>Nội dung đầy đủ bài FireAnt.</p>",
      "datePublished": "2026-12-28T14:22:00+07:00",
      "dateModified": "2026-12-28T14:25:00+07:00",
      "author": { "@type": "Person", "name": "FireAnt Desk" },
      "image": "https://fireant.vn/images/sample.jpg"
    }
    </script>
  </head>
  <body></body>
</html>`;

const MONEY24H_LISTING_HTML = `<!doctype html>
<html>
  <body>
    <a href="/news/nvl-cho-doi-hach-toan-lon-du-an-c30a2875508.html?from_source=social">Bài NVL</a>
    <a href="/news/nvl-cho-doi-hach-toan-lon-du-an-c30a2875508.html#comments">Comments</a>
  </body>
</html>`;

const MONEY24H_ARTICLE_HTML = `<!doctype html>
<html>
  <head>
    <meta name="keywords" content="NVL, bất động sản" />
    <script type="application/ld+json">
    {
      "@context": "http://schema.org",
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "position": 1, "item": { "name": "Trang chủ" } },
        { "position": 2, "item": { "name": "Chuyên gia" } }
      ]
    }
    </script>
    <script type="application/ld+json">
    {
      "@context": "http://schema.org",
      "@type": "NewsArticle",
      "mainEntityOfPage": {
        "@type": "WebPage",
        "@id": "https://24hmoney.vn/news/nvl-cho-doi-hach-toan-lon-du-an-c30a2875508.html"
      },
      "headline": "NVL: Chờ đợi hạch toán lớn dự án",
      "description": "Tóm tắt bài viết NVL từ 24HMoney.",
      "datePublished": "2026-12-28T11:00:00+07:00",
      "author": { "@type": "Person", "name": "24HMoney" }
    }
    </script>
  </head>
  <body></body>
</html>`;

class InMemoryDownloader implements FileDownloadPort {
  lastContent = '';

  async saveFile(input: {
    readonly filename: string;
    readonly content: string;
  }): Promise<DownloadExecutionResult> {
    this.lastContent = input.content;
    return {
      downloadId: 88,
      filename: input.filename,
      state: 'complete',
      errorMessage: null,
    };
  }
}

let multiDbCounter = 0;

describe('FireAnt & 24HMoney parsers', () => {
  it('parses FireAnt news sitemap and JSON-LD article HTML', () => {
    expect(
      extractFireantArticleId(
        'https://fireant.vn/bai-viet/kinh-te-2026-du-bao-2027/43329320',
      ),
    ).toBe('43329320');
    const entries = parseFireantNewsSitemap(FIREANT_SITEMAP);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.externalId).toBe('43329320');
    expect(entries[0]?.publishedAt).toBe('2026-12-28T07:22:00.000Z');

    const article = parseFireantArticleHtml(FIREANT_ARTICLE_HTML, {
      externalId: '43329320',
      canonicalUrl:
        'https://fireant.vn/bai-viet/kinh-te-2026-du-bao-2027/43329320',
    });
    expect(article.contentCompleteness).toBe('full');
    expect(article.authorName).toBe('FireAnt Desk');
    expect(article.sourceUpdatedAt).toBe('2026-12-28T07:25:00.000Z');
    expect(() => parseFireantNewsSitemap('<html />')).toThrow();
  });

  it('parses 24HMoney listing HTML and JSON-LD article HTML with summary_only flag', () => {
    expect(
      extractMoney24hArticleId(
        'https://24hmoney.vn/news/nvl-cho-doi-hach-toan-lon-du-an-c30a2875508.html',
      ),
    ).toBe('2875508');
    const entries = parseMoney24hListingHtml(MONEY24H_LISTING_HTML);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.externalId).toBe('2875508');

    const article = parseMoney24hArticleHtml(MONEY24H_ARTICLE_HTML, {
      externalId: '2875508',
      canonicalUrl:
        'https://24hmoney.vn/news/nvl-cho-doi-hach-toan-lon-du-an-c30a2875508.html',
    });
    expect(article.contentCompleteness).toBe('summary_only');
    expect(article.category).toBe('Chuyên gia');
    expect(article.tags).toEqual(['NVL', 'bất động sản']);
    expect(() => parseMoney24hListingHtml('')).toThrow();
  });
});

describe('Multi-source concurrent collection & fault isolation', () => {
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

  it('runs FireAnt and failing 24HMoney concurrently while isolating failure and exporting JSONL', async () => {
    const fireantAdapter = new FireantSourceAdapter({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('.xml')) {
          return new Response(FIREANT_SITEMAP, { status: 200 });
        }
        return new Response(FIREANT_ARTICLE_HTML, { status: 200 });
      },
      now: () => '2026-12-28T07:30:00Z',
    });

    const failingMoney24h = new Money24hSourceAdapter({
      fetchImpl: async () => new Response('Unavailable', { status: 503 }),
      now: () => '2026-12-28T07:30:00Z',
    });

    const db = new FinancialCollectorDatabase(
      `test-multisource-db-${(multiDbCounter += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const registry = new SourceRegistry();
    registry.register(fireantAdapter);
    registry.register(failingMoney24h);

    const nowMs = Date.parse('2026-12-28T07:30:00Z');
    const config = {
      ...DEFAULT_COLLECTION_CONFIG,
      minRequestIntervalMs: 0,
    };
    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => new Date(nowMs).toISOString(),
    });
    const checkpointRepo = new DexieCheckpointRepository(db);
    const sourceStateRepo = new DexieSourceStateRepository(db);
    const runRepo = new DexieCollectionRunRepository(db);
    const settingsRepo = new DexieSettingsRepository(db);
    const recordRepo = new DexieFinancialRecordRepository(db);
    const outboxRepo = new DexieOutboxRepository(db);
    const deliveryRepo = new DexieDeliveryStateRepository(db);
    const batchRepo = new DexieExportBatchRepository(db);

    const scheduler = new CollectionScheduler({
      alarmScheduler: {
        scheduleAt: async () => undefined,
        clear: async () => undefined,
      },
      listStates: () => sourceStateRepo.list(),
      defaultPollingIntervalMs: config.defaultPollingIntervalMs,
      now: () => nowMs,
    });
    const worker = new SourceWorker({
      registry,
      persistence,
      checkpointRepository: checkpointRepo,
      sourceStateRepository: sourceStateRepo,
      runRepository: runRepo,
      rateLimiter: new SourceRateLimiter(config, () => nowMs),
      config,
      now: () => nowMs,
    });
    const orchestrator = new CollectionOrchestrator({
      registry,
      worker,
      concurrency: new ConcurrencyManager(config),
      scheduler,
      checkpointRepository: checkpointRepo,
      sourceStateRepository: sourceStateRepo,
      runRepository: runRepo,
      config,
      defaultScopeId: 'default',
      now: () => nowMs,
    });
    const lifecycle = new CollectionLifecycleManager({
      orchestrator,
      scheduler,
      settingsRepository: settingsRepo,
      sourceStateRepository: sourceStateRepo,
      runRepository: runRepo,
      defaultScopeId: 'default',
      now: () => nowMs,
    });

    const startRes = await lifecycle.start();
    const faRun = startRes.results.find((r) => r.sourceId === 'fireant');
    const m24Run = startRes.results.find((r) => r.sourceId === '24hmoney');

    expect(faRun?.status).toBe('completed');
    expect(faRun?.metrics.insertedCount).toBe(1);
    expect(m24Run?.status).toBe('failed');
    expect(await recordRepo.count('fireant')).toBe(1);
    expect(await recordRepo.count('24hmoney')).toBe(0);
    expect(await checkpointRepo.get('24hmoney', 'default')).toBeNull();

    const downloader = new InMemoryDownloader();
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: outboxRepo,
      deliveryStateRepository: deliveryRepo,
      exportBatchRepository: batchRepo,
      recordRepository: recordRepo,
      fileSink: new FileExportSink({ downloader, format: 'jsonl' }),
      downloader,
      now: () => nowMs,
    });
    const exported = await dispatcher.exportIncremental({
      format: 'jsonl',
      filter: { sourceId: 'fireant' },
    });
    expect(exported.exportedCount).toBe(1);
    expect(downloader.lastContent.split('\n')).toHaveLength(1);
  });
});
