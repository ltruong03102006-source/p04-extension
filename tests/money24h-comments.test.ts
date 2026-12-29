import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  Money24hSourceAdapter,
  normalizeStockTicker,
  parseMoney24hCommentsResponse,
  unixSecondsToIsoUtc,
} from '@/collectors/adapters/money24h';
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

const REAL_COMMENTS_RESPONSE = {
  status: 200,
  message: 'success',
  data: {
    total: 0,
    comments: [
      {
        id: 71030,
        c_app_user_id: '722101',
        device_id: 'SECRET_DEVICE_ID',
        user_name: 'Tuan',
        content: 'Nhận định cổ phiếu VIC hôm nay',
        like_qtty: 3,
        published_at: 1798510911,
        profile_code: 'VIC',
        new_id: 1267,
        fk_profile: '1267',
      },
      {
        id: 71027,
        c_app_user_id: '742510',
        device_id: 'SHOULD_NOT_BE_SAVED',
        user_name: 'Soi cổ phiếu',
        content:
          'NAB <a href="https://cdn.24hmoney.vn/sample.jpg" class="c_be_editor_href">ảnh</a>',
        like_qtty: 0,
        published_at: 1798480710,
        profile_code: '10',
        new_id: 1727937,
        fk_profile: '1727937',
      },
    ],
  },
};

class MemoryDownloader implements FileDownloadPort {
  lastContent = '';

  async saveFile(input: {
    readonly filename: string;
    readonly content: string;
  }): Promise<DownloadExecutionResult> {
    this.lastContent = input.content;
    return {
      downloadId: 501,
      filename: input.filename,
      state: 'complete',
      errorMessage: null,
    };
  }
}

let cmtDbCounter = 0;

describe('24HMoney stock comments parser & pipeline', () => {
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

  it('normalizes valid stock tickers, rejects numeric profile_code, and converts Unix seconds to UTC', () => {
    expect(normalizeStockTicker('vic')).toBe('VIC');
    expect(normalizeStockTicker('HPG')).toBe('HPG');
    expect(normalizeStockTicker('10')).toBeNull();
    expect(normalizeStockTicker('')).toBeNull();
    expect(unixSecondsToIsoUtc(1798510911)).toBe(
      new Date(1798510911 * 1000).toISOString(),
    );
    expect(unixSecondsToIsoUtc(0)).toBeNull();
  });

  it('parses comments even when data.total is 0, strips HTML safely, and drops device_id', () => {
    const parsed = parseMoney24hCommentsResponse(REAL_COMMENTS_RESPONSE);
    expect(parsed.invalidCount).toBe(0);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]?.externalId).toBe('71030');
    expect(parsed.items[0]?.ticker).toBe('VIC');
    expect(parsed.items[0]?.likeCount).toBe(3);
    expect(parsed.items[1]?.ticker).toBeNull();
    expect(parsed.items[1]?.rawProfileCode).toBe('10');
    expect(parsed.items[1]?.content).toBe('NAB ảnh');
    expect(JSON.stringify(parsed)).not.toContain('SECRET_DEVICE_ID');
    expect(JSON.stringify(parsed)).not.toContain('SHOULD_NOT_BE_SAVED');
  });

  it('persists stock comments idempotently, keeps parentId null, and exports JSON', async () => {
    const adapter = new Money24hSourceAdapter({
      fetchImpl: async () =>
        new Response(JSON.stringify(REAL_COMMENTS_RESPONSE), { status: 200 }),
      now: () => '2026-12-29T02:30:00Z',
    });

    const db = new FinancialCollectorDatabase(
      `test-m24-comments-${(cmtDbCounter += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T02:30:00Z',
    });
    const pipeline = new ProcessingPipeline(persistence);

    const page = await adapter.collect({
      scopeId: 'stock-comments',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'incremental',
      signal: new AbortController().signal,
    });

    const firstRun = await pipeline.processBatch({
      rawRecords: page.rawRecords,
      adapter,
      collectedAt: '2026-12-29T02:30:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: '24hmoney',
        scopeId: 'stock-comments',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });
    expect(firstRun.insertedCount).toBe(2);

    const secondRun = await pipeline.processBatch({
      rawRecords: page.rawRecords,
      adapter,
      collectedAt: '2026-12-29T02:35:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: '24hmoney',
        scopeId: 'stock-comments',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });
    expect(secondRun.insertedCount).toBe(0);
    expect(secondRun.unchangedCount).toBe(2);

    const recordRepo = new DexieFinancialRecordRepository(db);
    const saved = await recordRepo.query({
      sourceId: '24hmoney',
      type: 'comment',
    });
    expect(saved.total).toBe(2);
    expect(saved.items.every((r) => r.parentId === null)).toBe(true);
    expect(
      saved.items.every(
        (r) => !JSON.stringify(r).includes('SECRET_DEVICE_ID'),
      ),
    ).toBe(true);

    const downloader = new MemoryDownloader();
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: new DexieOutboxRepository(db),
      deliveryStateRepository: new DexieDeliveryStateRepository(db),
      exportBatchRepository: new DexieExportBatchRepository(db),
      recordRepository: recordRepo,
      fileSink: new FileExportSink({ downloader, format: 'json' }),
      downloader,
      now: () => Date.parse('2026-12-29T02:40:00Z'),
    });
    const exported = await dispatcher.exportIncremental({
      format: 'json',
      filter: { sourceId: '24hmoney', contentType: 'comment' },
    });
    expect(exported.exportedCount).toBe(2);
    expect(downloader.lastContent).toContain('"ticker": "VIC"');
    expect(downloader.lastContent).toContain('"likeCount": 3');
  });
});
