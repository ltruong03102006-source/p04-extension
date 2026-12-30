import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TelegramPublicSourceAdapter,
  telegramPublicPayloadSchema,
  parseTelegramPublicChannelHtml,
  parseTelegramViewCount,
} from '@/collectors/adapters/telegram';
import { ProcessingPipeline } from '@/collectors/pipeline';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieFinancialRecordRepository,
  DexieSocialQuarantineRepository,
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

  it('does not collect channels outside the active configured scope', async () => {
    let requestCount = 0;
    const adapter = new TelegramPublicSourceAdapter({
      channels: ['allowed'],
      fetchImpl: async () => {
        requestCount += 1;
        return new Response(SAMPLE_CHANNEL_HTML, { status: 200 });
      },
    });
    const page = await adapter.collect({
      scopeId: 'other',
      checkpoint: null,
      cursor: null,
      limit: 10,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    expect(page.rawRecords).toEqual([]);
    expect(requestCount).toBe(0);
  });

  it('rejects a public preview response redirected outside t.me', async () => {
    const redirected = new Response(SAMPLE_CHANNEL_HTML, { status: 200 });
    Object.defineProperty(redirected, 'redirected', { value: true });
    Object.defineProperty(redirected, 'url', { value: 'https://example.invalid/preview' });
    const adapter = new TelegramPublicSourceAdapter({
      channels: ['chungkhoanUG'],
      fetchImpl: async () => redirected,
    });
    await expect(adapter.collect({
      scopeId: 'chungkhoanUG', checkpoint: null, cursor: null, limit: 20,
      mode: 'incremental', signal: new AbortController().signal,
    })).rejects.toBeDefined();
  });

  it('rejects mismatched channel evidence before persistence', async () => {
    const adapter = new TelegramPublicSourceAdapter({
      channels: ['chungkhoanUG'],
      fetchImpl: async () => new Response(SAMPLE_CHANNEL_HTML),
      now: () => '2026-12-29T07:32:00.000Z',
    });
    const page = await adapter.collect({
      scopeId: 'chungkhoanUG', checkpoint: null, cursor: null, limit: 10,
      mode: 'incremental', signal: new AbortController().signal,
    });
    const original = page.rawRecords[0];
    if (!original) throw new Error('Expected synthetic post');
    const payload = telegramPublicPayloadSchema.parse(original.rawPayload);
    const evaluate = (raw: typeof original) => adapter.evaluateQuality(raw, 'fixture-run', original.collectedAt);
    expect(evaluate(original).decision).toBe('accepted');
    const wrongUrl = 'https://t.me/another/3448';
    const candidates = [
      { ...original, rawPayload: { ...payload, externalId: 'another/3448', canonicalUrl: wrongUrl },
        reference: { ...original.reference, externalId: 'another/3448', canonicalUrl: wrongUrl } },
      { ...original, rawPayload: { ...payload, canonicalUrl: wrongUrl } },
      { ...original, rawPayload: { ...payload, postId: '999' } },
      { ...original, reference: { ...original.reference, scopeId: 'another' } },
      { ...original, reference: { ...original.reference, canonicalUrl: wrongUrl } },
    ];
    for (const candidate of candidates) {
      const result = evaluate(candidate);
      expect(result.decision).toBe('rejected');
      expect(result.reasons).toContain('INVALID_SOURCE_PROVENANCE');
    }
    const db = new FinancialCollectorDatabase(`test-tg-public-${(dbSeq += 1)}`);
    await initializeDatabase(db);
    dbs.push(db);
    const hashService = new WebCryptoHashService();
    const pipeline = new ProcessingPipeline(new RecordPersistenceService({ db, hashService }));
    const result = await pipeline.processBatch({
      rawRecords: candidates,
      adapter,
      collectedAt: original.collectedAt,
      checkpoint: {
        schemaVersion: 1, sourceId: 'telegram', scopeId: 'chungkhoanUG',
        cursor: null, highWatermark: null, lastSeenExternalId: null, lastSuccessfulCollectedAt: null,
      },
    });
    expect(result.rejectedCount).toBe(candidates.length);
    expect(await db.records.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.socialQuarantine.count()).toBe(0);
  });

  it('parses Telegram view counts accurately', () => {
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

  it('collects only the explicitly configured channel scope and persists idempotently', async () => {
    const adapter = new TelegramPublicSourceAdapter({
      channels: ['chungkhoanUG'],
      perChannelLimit: 5,
      fetchImpl: async () => new Response(SAMPLE_CHANNEL_HTML, { status: 200 }),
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
      scopeId: 'chungkhoanUG',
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
      scopeId: 'chungkhoanUG',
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

    const original = page.rawRecords[0];
    expect(original).toBeDefined();
    if (!original) return;
    const payload = telegramPublicPayloadSchema.parse(original.rawPayload);
    const empty = {
      ...original,
      rawPayload: { ...payload, content: null, imageUrls: [] },
    };
    const rejected = await pipeline.processBatch({
      rawRecords: [empty],
      adapter,
      collectedAt: '2026-12-29T07:40:00.000Z',
      checkpoint: cp,
    });
    expect(rejected.rejectedCount).toBe(1);
    expect(rejected.insertedCount).toBe(0);

    const quarantine = new DexieSocialQuarantineRepository(db, new WebCryptoHashService());
    const future = {
      ...original,
      rawPayload: { ...payload, publishedAt: '2027-01-05T07:40:00.000Z' },
    };
    const quarantined = await new ProcessingPipeline(persistence, quarantine).processBatch({
      rawRecords: [future],
      adapter,
      collectedAt: '2026-12-29T07:40:00.000Z',
      checkpoint: cp,
    });
    expect(quarantined.quarantinedCount).toBe(1);
    expect(await quarantine.count()).toBe(1);
    expect(await repo.count('telegram')).toBe(1);
    expect(await db.outbox.count()).toBe(1);
  });
});
