import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CafefSourceAdapter,
  CafefSymbolRegistry,
  parseCafefPriceResponse,
  parseCafefRatiosResponse,
  parseMicrosoftJsonDate,
} from '@/collectors/adapters/cafef';
import { ProcessingPipeline } from '@/collectors/pipeline';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import {
  FileExportSink,
  type DownloadExecutionResult,
  type FileDownloadPort,
} from '@/delivery/sinks';
import {
  getMarketDataSubtype,
  getRecordTypeDisplayLabel,
  getRelatedCompanies,
  getTaggedSymbols,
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

const LIVE_MWG_PRICE_RESPONSE = {
  Data: {
    MaSan: 1,
    Gia: 63.4,
    GiaThamChieu: 64,
    ThoiGian: '/Date(1798515011603)/',
    KhoiLuong: 657000,
    CompanySatus: { StatusText: '', StatusCode: 5 },
  },
  Message: null,
  Success: true,
};

const LIVE_MWG_RATIOS_RESPONSE = {
  Data: [
    {
      Text: 'EPS cơ bản * <span>(nghìn đồng)</span>',
      Code: 'EPScoBan',
      Value: '7.57',
      Number: 1,
    },
    {
      Text: 'EPS pha loãng <span>(nghìn đồng)</span>',
      Code: 'EPSphaLoang',
      Value: '7.57',
      Number: 2,
    },
    { Text: 'P/E', Code: 'P/E', Value: '8.38', Number: 3 },
    {
      Text: 'Giá trị sổ sách/ cp <span>(nghìn đồng)</span>',
      Code: 'GiaTriSoSach',
      Value: '31.99',
      Number: 4,
    },
    { Text: 'P/B', Code: 'Beta', Value: '1.98', Number: 5 },
    {
      Text: 'Vốn hóa thị trường  <span>(tỷ đồng)</span>',
      Code: 'VonHoaThiTruong',
      Value: '93,559.01',
      Number: 6,
    },
    {
      Text: 'KLGD khớp lệnh TB 10 phiên',
      Code: 'KhopLenh10Phien',
      Value: '2,679,530',
      Number: 7,
    },
    {
      Text: 'KLCP đang niêm yết',
      Code: 'KlcpNY',
      Value: '1,477,035,294',
      Number: 8,
    },
    {
      Text: 'KLCP lưu hành',
      Code: 'KlcpLuuHanh',
      Value: '1,475,694,086',
      Number: 9,
    },
    {
      Text: null,
      Code: 'ThoiGian',
      Value: 'Số liệu EPS tính tới Quý III năm 2026',
      Number: 10,
    },
  ],
  Message: null,
  Success: true,
};

const SAMPLE_RSS_ONE = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title><![CDATA[MWG công bố kết quả mới]]></title>
      <link>https://cafef.vn/mwg-moi-188261229100000001.chn</link>
      <pubDate>Tue, 29 Dec 2026 03:00:00 +0000</pubDate>
    </item>
  </channel>
</rss>`;

const SAMPLE_ARTICLE_MWG = `<!doctype html>
<html>
  <head>
    <meta property="og:title" content="MWG công bố kết quả mới" />
    <meta property="article:author" content="CafeF" />
    <meta property="article:section" content="Doanh nghiệp" />
  </head>
  <body>
    <div class="detail-content">
      <p>Doanh nghiệp <a class="s-datacafef" href="/du-lieu/hose/mwg-cong-ty-co-phan-dau-tu-the-gioi-di-dong.chn">Thế Giới Di Động</a>.</p>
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
      downloadId: 901,
      filename: input.filename,
      state: 'complete',
      errorMessage: null,
    };
  }
}

let dbSeq = 0;

describe('CafeF market data parsers & symbol registry', () => {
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

  it('normalizes Microsoft JSON date and live stock price without inventing exchange or multiplying price', () => {
    expect(parseMicrosoftJsonDate('/Date(1798515011603)/')).toBe(
      new Date(1798515011603).toISOString(),
    );
    expect(parseMicrosoftJsonDate('invalid')).toBeNull();

    const parsed = parseCafefPriceResponse(LIVE_MWG_PRICE_RESPONSE, 'mwg');
    expect(parsed.symbol).toBe('MWG');
    expect(parsed.rawExchangeCode).toBe(1);
    expect(parsed.price).toBe(63.4);
    expect(parsed.referencePrice).toBe(64);
    expect(parsed.priceChange).toBe(-0.6);
    expect(parsed.priceChangePercent).toBe(-0.9375);
    expect(parsed.volume).toBe(657000);
    expect(parsed.currency).toBe('VND');
    expect(parsed.priceUnit).toBe('thousand_vnd');
    expect(parsed.marketTimestamp).toBe(new Date(1798515011603).toISOString());

    expect(() =>
      parseCafefPriceResponse({ Success: false, Data: {} }, 'MWG'),
    ).toThrow(/expected schema/);
  });

  it('parses live 10-item financial ratios response, maps P/B quirk accurately, and keeps missing values null', () => {
    const parsed = parseCafefRatiosResponse(LIVE_MWG_RATIOS_RESPONSE, 'mwg');
    expect(parsed.symbol).toBe('MWG');
    expect(parsed.entries).toHaveLength(10);
    expect(parsed.epsBasic).toBe(7.57);
    expect(parsed.epsDiluted).toBe(7.57);
    expect(parsed.pe).toBe(8.38);
    expect(parsed.bookValuePerShare).toBe(31.99);
    expect(parsed.pb).toBe(1.98);
    expect(parsed.marketCapBillionVnd).toBe(93559.01);
    expect(parsed.avgVolume10d).toBe(2679530);
    expect(parsed.listedShares).toBe(1477035294);
    expect(parsed.outstandingShares).toBe(1475694086);
    expect(parsed.roe).toBeNull();
    expect(parsed.roa).toBeNull();
    expect(parsed.periodLabel).toBe('Số liệu EPS tính tới Quý III năm 2026');
    expect(parsed.periodKey).toBe('so-lieu-eps-tinh-toi-quy-iii-nam-2026');

    expect(() =>
      parseCafefRatiosResponse({ Success: true, Data: 'invalid' }, 'MWG'),
    ).toThrow(/expected schema/);
  });

  it('deduplicates, bounds, and prioritizes latest symbols in CafefSymbolRegistry', () => {
    const registry = new CafefSymbolRegistry({ maxSymbols: 2 });
    registry.registerSymbol('fpt', 'HOSE', '2026-12-29T01:00:00Z');
    registry.registerSymbol('vcb', 'HOSE', '2026-12-29T02:00:00Z');
    registry.registerSymbol('mwg', 'HOSE', '2026-12-29T03:00:00Z');
    expect(registry.size()).toBe(2);
    expect(registry.listSymbols().map((s) => s.symbol)).toEqual(['MWG', 'VCB']);
    registry.registerSymbol('VCB', 'HOSE', '2026-12-29T04:00:00Z');
    expect(registry.listSymbols().map((s) => s.symbol)).toEqual(['VCB', 'MWG']);
  });

  it('persists news, stock price, and financial ratios idempotently and isolates failures', async () => {
    let failMarket = true;
    const adapter = new CafefSourceAdapter({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('PriceRealTimeHeader.ashx')) {
          if (failMarket) {
            return new Response('error', { status: 500 });
          }
          return new Response(JSON.stringify(LIVE_MWG_PRICE_RESPONSE), {
            status: 200,
          });
        }
        if (url.includes('ChiSoTaiChinh.ashx')) {
          if (failMarket) {
            return new Response('error', { status: 500 });
          }
          return new Response(JSON.stringify(LIVE_MWG_RATIOS_RESPONSE), {
            status: 200,
          });
        }
        if (url.endsWith('.rss')) {
          return new Response(SAMPLE_RSS_ONE, { status: 200 });
        }
        return new Response(SAMPLE_ARTICLE_MWG, { status: 200 });
      },
      now: () => '2026-12-29T03:35:00Z',
    });

    const db = new FinancialCollectorDatabase(
      `test-cafef-market-${(dbSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T03:35:00Z',
    });
    const pipeline = new ProcessingPipeline(persistence);

    const newsPage = await adapter.collect({
      scopeId: 'doanh-nghiep',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'initial',
      signal: new AbortController().signal,
    });
    const newsRes = await pipeline.processBatch({
      rawRecords: newsPage.rawRecords,
      adapter,
      collectedAt: '2026-12-29T03:35:00Z',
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
    expect(newsRes.insertedCount).toBe(1);
    expect(adapter.getSymbolRegistry().get('MWG')?.exchange).toBe('HOSE');

    failMarket = false;
    const pricePage = await adapter.collect({
      scopeId: 'stock-price',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'incremental',
      signal: new AbortController().signal,
    });
    const ratiosPage = await adapter.collect({
      scopeId: 'financial-ratios',
      checkpoint: null,
      cursor: null,
      limit: 5,
      mode: 'incremental',
      signal: new AbortController().signal,
    });

    const priceRun1 = await pipeline.processBatch({
      rawRecords: pricePage.rawRecords,
      adapter,
      collectedAt: '2026-12-29T03:36:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: 'cafef',
        scopeId: 'stock-price',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });
    const priceRun2 = await pipeline.processBatch({
      rawRecords: pricePage.rawRecords,
      adapter,
      collectedAt: '2026-12-29T03:37:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: 'cafef',
        scopeId: 'stock-price',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });
    const ratiosRun1 = await pipeline.processBatch({
      rawRecords: ratiosPage.rawRecords,
      adapter,
      collectedAt: '2026-12-29T03:36:00Z',
      checkpoint: {
        schemaVersion: 1,
        sourceId: 'cafef',
        scopeId: 'financial-ratios',
        cursor: null,
        highWatermark: null,
        lastSeenExternalId: null,
        lastSuccessfulCollectedAt: null,
      },
    });

    expect(priceRun1.insertedCount).toBe(1);
    expect(priceRun2.insertedCount).toBe(0);
    expect(priceRun2.unchangedCount).toBe(1);
    expect(ratiosRun1.insertedCount).toBe(1);

    const recordRepo = new DexieFinancialRecordRepository(db);
    const allSaved = await recordRepo.query({ sourceId: 'cafef', limit: 10 });
    expect(allSaved.total).toBe(3);

    const newsRecord = allSaved.items.find((r) => r.type === 'news')!;
    const priceRecord = allSaved.items.find(
      (r) => r.metadata['recordKind'] === 'stock_price',
    )!;
    const ratiosRecord = allSaved.items.find(
      (r) => r.metadata['recordKind'] === 'financial_ratios',
    )!;

    expect(getTaggedSymbols(newsRecord)).toEqual(['MWG']);
    expect(getRelatedCompanies(newsRecord)).toHaveLength(1);
    expect(getMarketDataSubtype(priceRecord)).toBe('stock_price');
    expect(getRecordTypeDisplayLabel(priceRecord)).toBe('Giá cổ phiếu');
    expect(priceRecord.metadata['exchange']).toBe('HOSE');
    expect(getMarketDataSubtype(ratiosRecord)).toBe('financial_ratios');
    expect(getRecordTypeDisplayLabel(ratiosRecord)).toBe('Chỉ số tài chính');

    const downloader = new MemoryDownloader();
    const dispatcher = new DeliveryDispatcher({
      outboxRepository: new DexieOutboxRepository(db),
      deliveryStateRepository: new DexieDeliveryStateRepository(db),
      exportBatchRepository: new DexieExportBatchRepository(db),
      recordRepository: recordRepo,
      fileSink: new FileExportSink({ downloader, format: 'jsonl' }),
      downloader,
      now: () => Date.parse('2026-12-29T03:40:00Z'),
    });
    const exported = await dispatcher.exportIncremental({
      format: 'jsonl',
      filter: { sourceId: 'cafef' },
    });
    expect(exported.exportedCount).toBe(3);
    expect(downloader.lastContent).toContain('"recordKind":"stock_price"');
    expect(downloader.lastContent).toContain('"recordKind":"financial_ratios"');
    expect(downloader.lastContent).toContain('"pb":1.98');
  });
});
