import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TELEGRAM_PUBLIC_CHANNELS,
  TelegramPublicSourceAdapter,
  parseTelegramPublicChannelHtml,
  parseTelegramViewCount,
} from '@/collectors/adapters/telegram';
import { ProcessingPipeline } from '@/collectors/pipeline';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieFinancialRecordRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const SAMPLE_CHANNEL_HTML = `<!doctype html>
<html>
  <head>
    <meta property="og:title" content="Chứng khoán Underground" />
  </head>
  <body>
    <div class="tgme_widget_message_wrap js-widget_message_wrap">
      <div class="tgme_widget_message" data-post="chungkhoanUG/3448">
        <div class="tgme_widget_message_bubble">
          <div class="tgme_widget_message_text js-message_text">Nhận định phiên sáng.<br/>Theo dõi mã VCB &amp; MWG.</div>
          <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn5.telesco.pe/file/sample.jpg')"></a>
          <span class="tgme_widget_message_views">1.2K</span>
          <time datetime="2026-12-29T02:00:00+00:00">09:00</time>
        </div>
      </div>
    </div>
  </body>
</html>`;

let dbSeq = 0;

describe('Telegram public channel preview collector', () => {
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

  it('includes all 10 user-configured public channels and parses view counts accurately', () => {
    expect(TELEGRAM_PUBLIC_CHANNELS).toHaveLength(10);
    expect(TELEGRAM_PUBLIC_CHANNELS).toContain('Richkidtradings');
    expect(TELEGRAM_PUBLIC_CHANNELS).toContain('chungkhoanUG');
    expect(TELEGRAM_PUBLIC_CHANNELS).toContain('LucyZubuUG');

    expect(parseTelegramViewCount('703')).toBe(703);
    expect(parseTelegramViewCount('1.2K')).toBe(1200);
    expect(parseTelegramViewCount('2.5M')).toBe(2500000);
    expect(parseTelegramViewCount('')).toBeNull();
  });

  it('parses real t.me/s HTML structure cleanly', () => {
    const posts = parseTelegramPublicChannelHtml(
      SAMPLE_CHANNEL_HTML,
      'chungkhoanUG',
    );
    expect(posts).toHaveLength(1);
    const post = posts[0]!;
    expect(post.externalId).toBe('chungkhoanUG/3448');
    expect(post.channelTitle).toBe('Chứng khoán Underground');
    expect(post.content).toBe('Nhận định phiên sáng.\nTheo dõi mã VCB & MWG.');
    expect(post.publishedAt).toBe('2026-12-29T02:00:00.000Z');
    expect(post.viewCount).toBe(1200);
    expect(post.imageUrls).toEqual(['https://cdn5.telesco.pe/file/sample.jpg']);
    expect(post.canonicalUrl).toBe('https://t.me/chungkhoanUG/3448');
  });

  it('isolates failing channels and persists posts idempotently into IndexedDB', async () => {
    const adapter = new TelegramPublicSourceAdapter({
      channels: ['chungkhoanUG', 'brokenChannel'],
      perChannelLimit: 5,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('brokenChannel')) {
          return new Response('error', { status: 500 });
        }
        return new Response(SAMPLE_CHANNEL_HTML, { status: 200 });
      },
      now: () => '2026-12-29T07:32:00.000Z',
    });

    const db = new FinancialCollectorDatabase(
      `test-tg-public-${(dbSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T07:32:00.000Z',
    });
    const pipeline = new ProcessingPipeline(persistence);

    const page = await adapter.collect({
      scopeId: 'default',
      checkpoint: null,
      cursor: null,
      limit: 10,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    expect(page.rawRecords).toHaveLength(1);

    const cp = {
      schemaVersion: 1,
      sourceId: 'telegram',
      scopeId: 'default',
      cursor: null,
      highWatermark: null,
      lastSeenExternalId: null,
      lastSuccessfulCollectedAt: null,
    };

    const run1 = await pipeline.processBatch({
      rawRecords: page.rawRecords,
      adapter,
      collectedAt: '2026-12-29T07:32:00.000Z',
      checkpoint: cp,
    });
    const run2 = await pipeline.processBatch({
      rawRecords: page.rawRecords,
      adapter,
      collectedAt: '2026-12-29T07:33:00.000Z',
      checkpoint: cp,
    });
    expect(run1.insertedCount).toBe(1);
    expect(run2.unchangedCount).toBe(1);

    const repo = new DexieFinancialRecordRepository(db);
    expect(await repo.count('telegram')).toBe(1);
  });
});
