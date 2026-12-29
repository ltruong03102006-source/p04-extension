import { z } from 'zod';
import {
  RECORD_SCHEMA_VERSION,
  financialRecordSchema,
  type FinancialRecord,
  type RawSourceRecord,
  type SourceItemReference,
} from '@/core/contracts';
import { createStructuredError, createValidationError } from '@/core/errors';
import { isoUtcTimestampSchema, safeHttpUrlSchema } from '@/core/validation';
import type {
  CollectionContext,
  CollectionPageResult,
  DetailFetchableSourceAdapter,
  DiscoverableSourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '../../contracts';
import { parseCafefArticleHtml } from './cafef-article-parser';
import {
  CAFEF_BASE_URL,
  CAFEF_SOURCE_ID,
  resolveCafefFeed,
} from './cafef-config';
import {
  CAFEF_PRICE_API_URL,
  CAFEF_RATIOS_API_URL,
  parseCafefPriceResponse,
  parseCafefRatiosResponse,
} from './cafef-market-data-parser';
import { parseCafefRss } from './cafef-rss-parser';
import { CafefSymbolRegistry } from './cafef-symbol-registry';

export const cafefRelatedCompanySchema = z
  .object({
    symbol: z.string().min(1),
    exchange: z.enum(['HOSE', 'HNX', 'UPCOM']),
    companyName: z.string().min(1).nullable(),
    companyUrl: safeHttpUrlSchema,
  })
  .strict();

export const cafefRawPayloadSchema = z
  .object({
    externalId: z.string().min(1).nullable(),
    canonicalUrl: safeHttpUrlSchema,
    title: z.string().min(1),
    summary: z.string().nullable(),
    content: z.string().nullable(),
    contentCompleteness: z.enum(['full', 'summary_only']),
    authorName: z.string().min(1).nullable(),
    publishedAt: isoUtcTimestampSchema.nullable(),
    sourceUpdatedAt: isoUtcTimestampSchema.nullable(),
    category: z.string().min(1).nullable(),
    tags: z.array(z.string().min(1)),
    taggedSymbols: z.array(z.string().min(1)),
    relatedCompanies: z.array(cafefRelatedCompanySchema),
    imageUrls: z.array(safeHttpUrlSchema),
  })
  .strict();

export const cafefPricePayloadSchema = z
  .object({
    recordKind: z.literal('stock_price'),
    symbol: z.string().min(1),
    exchange: z.enum(['HOSE', 'HNX', 'UPCOM']).nullable(),
    rawExchangeCode: z.number().int().nullable(),
    price: z.number().finite().nullable(),
    referencePrice: z.number().finite().nullable(),
    priceChange: z.number().finite().nullable(),
    priceChangePercent: z.number().finite().nullable(),
    volume: z.number().finite().nonnegative().nullable(),
    marketTimestamp: isoUtcTimestampSchema.nullable(),
    currency: z.literal('VND'),
    priceUnit: z.literal('thousand_vnd'),
    canonicalUrl: safeHttpUrlSchema,
  })
  .strict();

export const cafefRatiosPayloadSchema = z
  .object({
    recordKind: z.literal('financial_ratios'),
    symbol: z.string().min(1),
    exchange: z.enum(['HOSE', 'HNX', 'UPCOM']).nullable(),
    periodLabel: z.string().nullable(),
    periodKey: z.string().min(1),
    epsBasic: z.number().finite().nullable(),
    epsDiluted: z.number().finite().nullable(),
    pe: z.number().finite().nullable(),
    pb: z.number().finite().nullable(),
    bookValuePerShare: z.number().finite().nullable(),
    marketCapBillionVnd: z.number().finite().nullable(),
    avgVolume10d: z.number().finite().nullable(),
    listedShares: z.number().finite().nullable(),
    outstandingShares: z.number().finite().nullable(),
    roe: z.number().finite().nullable(),
    roa: z.number().finite().nullable(),
    entries: z.array(
      z.object({
        code: z.string().min(1),
        label: z.string().nullable(),
        rawValue: z.string().nullable(),
        numericValue: z.number().finite().nullable(),
        unit: z.string().nullable(),
      }),
    ),
    canonicalUrl: safeHttpUrlSchema,
  })
  .strict();

export type CafefRawPayload = z.infer<typeof cafefRawPayloadSchema>;
export type CafefPricePayload = z.infer<typeof cafefPricePayloadSchema>;
export type CafefRatiosPayload = z.infer<typeof cafefRatiosPayloadSchema>;

export interface CafefSourceAdapterOptions {
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => string;
  readonly symbolRegistry?: CafefSymbolRegistry;
  readonly maxTrackedSymbols?: number;
  readonly seedSymbols?: readonly string[];
}

const checkHttpResponse = async (
  response: Response,
  url: string,
): Promise<string> => {
  if (response.status === 429) {
    const retryAfterHeader = response.headers.get('Retry-After');
    const parsedSeconds = retryAfterHeader
      ? Number.parseInt(retryAfterHeader, 10)
      : Number.NaN;
    const retryAfterMs = Number.isFinite(parsedSeconds)
      ? parsedSeconds * 1000
      : 60_000;
    throw createStructuredError({
      code: 'CAFEF_RATE_LIMITED',
      category: 'RATE_LIMITED',
      message: `CafeF returned HTTP 429 for ${url}.`,
      sourceId: CAFEF_SOURCE_ID,
      retryable: true,
      context: { retryAfterMs },
    });
  }
  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 408;
    throw createStructuredError({
      code: `CAFEF_HTTP_${response.status}`,
      category: retryable ? 'SOURCE_UNAVAILABLE' : 'PERMISSION_DENIED',
      message: `CafeF request failed with HTTP ${response.status}.`,
      sourceId: CAFEF_SOURCE_ID,
      retryable,
    });
  }
  return response.text();
};

export class CafefSourceAdapter
  implements DiscoverableSourceAdapter, DetailFetchableSourceAdapter
{
  readonly id = CAFEF_SOURCE_ID;
  readonly name = 'CafeF News Adapter';
  readonly capabilities: SourceCapabilities = {
    strategies: ['rss', 'http', 'api'],
    contentTypes: ['news', 'market_data'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: true,
    supportsPagination: false,
    supportsDiscovery: true,
    supportsDetailFetch: true,
    access: {
      backgroundCollection: true,
      requiresAuth: false,
      accessStatus: 'supported',
      unsupportedReasons: {},
    },
  };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;
  private readonly symbolRegistry: CafefSymbolRegistry;
  private readonly cachedMarketData = new Map<string, RawSourceRecord>();

  constructor(options: CafefSourceAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => new Date().toISOString());
    this.symbolRegistry =
      options.symbolRegistry ??
      new CafefSymbolRegistry({
        ...(options.maxTrackedSymbols !== undefined
          ? { maxSymbols: options.maxTrackedSymbols }
          : {}),
        ...(options.seedSymbols !== undefined
          ? { seedSymbols: options.seedSymbols }
          : {}),
      });
  }

  getSymbolRegistry(): CafefSymbolRegistry {
    return this.symbolRegistry;
  }

  async collectStockPrice(
    rawSymbol: string,
    options: { readonly scopeId?: string; readonly signal: AbortSignal },
  ): Promise<RawSourceRecord> {
    const symbol = rawSymbol.trim().toUpperCase();
    const url = `${CAFEF_PRICE_API_URL}?Symbol=${encodeURIComponent(symbol.toLowerCase())}`;
    const response = await this.fetchImpl(url, { signal: options.signal });
    const text = await checkHttpResponse(response, url);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw createStructuredError({
        code: 'CAFEF_INVALID_PRICE_JSON',
        category: 'INVALID_PAYLOAD',
        message: `CafeF price endpoint returned invalid JSON for ${symbol}.`,
        sourceId: this.id,
        retryable: false,
      });
    }
    const parsed = parseCafefPriceResponse(json, symbol);
    const tracked = this.symbolRegistry.get(symbol);
    const payload = cafefPricePayloadSchema.parse({
      recordKind: 'stock_price',
      symbol: parsed.symbol,
      exchange: tracked?.exchange ?? null,
      rawExchangeCode: parsed.rawExchangeCode,
      price: parsed.price,
      referencePrice: parsed.referencePrice,
      priceChange: parsed.priceChange,
      priceChangePercent: parsed.priceChangePercent,
      volume: parsed.volume,
      marketTimestamp: parsed.marketTimestamp,
      currency: parsed.currency,
      priceUnit: parsed.priceUnit,
      canonicalUrl: url,
    });
    const externalId = `price:${payload.symbol}:${payload.marketTimestamp ?? 'latest'}`;
    const scopeId = options.scopeId ?? 'stock-price';
    return {
      sourceId: this.id,
      scopeId,
      collectedAt: this.now(),
      collectionMode: 'incremental',
      reference: {
        sourceId: this.id,
        scopeId,
        externalId,
        type: 'market_data',
        canonicalUrl: url,
        publishedAt: payload.marketTimestamp,
        sourceUpdatedAt: payload.marketTimestamp,
        revision: payload.marketTimestamp,
      },
      rawPayload: payload,
    };
  }

  async collectFinancialRatios(
    rawSymbol: string,
    options: { readonly scopeId?: string; readonly signal: AbortSignal },
  ): Promise<RawSourceRecord> {
    const symbol = rawSymbol.trim().toUpperCase();
    const url = `${CAFEF_RATIOS_API_URL}?Symbol=${encodeURIComponent(symbol.toLowerCase())}`;
    const response = await this.fetchImpl(url, { signal: options.signal });
    const text = await checkHttpResponse(response, url);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw createStructuredError({
        code: 'CAFEF_INVALID_RATIOS_JSON',
        category: 'INVALID_PAYLOAD',
        message: `CafeF financial ratios endpoint returned invalid JSON for ${symbol}.`,
        sourceId: this.id,
        retryable: false,
      });
    }
    const parsed = parseCafefRatiosResponse(json, symbol);
    const tracked = this.symbolRegistry.get(symbol);
    const payload = cafefRatiosPayloadSchema.parse({
      recordKind: 'financial_ratios',
      symbol: parsed.symbol,
      exchange: tracked?.exchange ?? null,
      periodLabel: parsed.periodLabel,
      periodKey: parsed.periodKey,
      epsBasic: parsed.epsBasic,
      epsDiluted: parsed.epsDiluted,
      pe: parsed.pe,
      pb: parsed.pb,
      bookValuePerShare: parsed.bookValuePerShare,
      marketCapBillionVnd: parsed.marketCapBillionVnd,
      avgVolume10d: parsed.avgVolume10d,
      listedShares: parsed.listedShares,
      outstandingShares: parsed.outstandingShares,
      roe: parsed.roe,
      roa: parsed.roa,
      entries: parsed.entries,
      canonicalUrl: url,
    });
    const externalId = `ratios:${payload.symbol}:${payload.periodKey}`;
    const scopeId = options.scopeId ?? 'financial-ratios';
    return {
      sourceId: this.id,
      scopeId,
      collectedAt: this.now(),
      collectionMode: 'incremental',
      reference: {
        sourceId: this.id,
        scopeId,
        externalId,
        type: 'market_data',
        canonicalUrl: url,
        publishedAt: null,
        sourceUpdatedAt: null,
        revision: payload.periodKey,
      },
      rawPayload: payload,
    };
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: this.now(),
      message: 'CafeF RSS + JSON-LD article adapter ready.',
    };
  }

  async discover(
    context: CollectionContext,
  ): Promise<readonly SourceItemReference[]> {
    if (
      context.scopeId === 'stock-price' ||
      context.scopeId === 'financial-ratios'
    ) {
      this.cachedMarketData.clear();
      const limit =
        context.limit !== null && context.limit >= 0 ? context.limit : undefined;
      const symbols = this.symbolRegistry.listSymbols(limit);
      const refs: SourceItemReference[] = [];
      let lastError: unknown = null;

      for (const entry of symbols) {
        if (context.signal.aborted) {
          break;
        }
        try {
          const record =
            context.scopeId === 'stock-price'
              ? await this.collectStockPrice(entry.symbol, {
                  scopeId: context.scopeId,
                  signal: context.signal,
                })
              : await this.collectFinancialRatios(entry.symbol, {
                  scopeId: context.scopeId,
                  signal: context.signal,
                });
          const extId = record.reference.externalId;
          if (extId) {
            this.cachedMarketData.set(extId, record);
            refs.push(record.reference);
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            throw error;
          }
          lastError = error;
        }
      }

      if (refs.length === 0 && symbols.length > 0 && lastError !== null) {
        throw lastError;
      }
      return refs;
    }

    const feed = resolveCafefFeed(context.scopeId);
    const response = await this.fetchImpl(feed.rssUrl, {
      signal: context.signal,
    });
    const xml = await checkHttpResponse(response, feed.rssUrl);
    const items = parseCafefRss(xml, feed.scopeId);
    const totalLimit =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : items.length;

    const trackedSymbols = this.symbolRegistry.listSymbols(3);
    const marketRefs: SourceItemReference[] = [];
    if (trackedSymbols.length > 0) {
      this.cachedMarketData.clear();
      for (const entry of trackedSymbols) {
        if (context.signal.aborted) {
          break;
        }
        try {
          const priceRecord = await this.collectStockPrice(entry.symbol, {
            scopeId: 'stock-price',
            signal: context.signal,
          });
          if (priceRecord.reference.externalId) {
            this.cachedMarketData.set(
              priceRecord.reference.externalId,
              priceRecord,
            );
            marketRefs.push(priceRecord.reference);
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            throw error;
          }
        }
        try {
          const ratiosRecord = await this.collectFinancialRatios(entry.symbol, {
            scopeId: 'financial-ratios',
            signal: context.signal,
          });
          if (ratiosRecord.reference.externalId) {
            this.cachedMarketData.set(
              ratiosRecord.reference.externalId,
              ratiosRecord,
            );
            marketRefs.push(ratiosRecord.reference);
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            throw error;
          }
        }
      }
    }

    const reservedMarket = Math.min(
      marketRefs.length,
      Math.max(0, Math.floor(totalLimit * 0.3)),
    );
    const newsBudget = Math.max(0, totalLimit - reservedMarket);
    const newsRefs: SourceItemReference[] = items
      .slice(0, newsBudget)
      .map((item) => ({
        sourceId: this.id,
        scopeId: context.scopeId,
        externalId: item.externalId,
        type: 'news',
        canonicalUrl: item.canonicalUrl,
        publishedAt: item.publishedAt,
        sourceUpdatedAt: null,
        revision: item.publishedAt,
      }));

    return [...newsRefs, ...marketRefs.slice(0, reservedMarket)];
  }

  async fetchDetail(
    reference: SourceItemReference,
    context: CollectionContext,
  ): Promise<RawSourceRecord> {
    if (reference.type === 'market_data' && reference.externalId) {
      const cached = this.cachedMarketData.get(reference.externalId);
      if (cached) {
        return cached;
      }
      throw createStructuredError({
        code: 'CAFEF_MARKET_DATA_NOT_CACHED',
        category: 'SOURCE_UNAVAILABLE',
        message: `CafeF market data "${reference.externalId}" is not in discovery cache.`,
        sourceId: this.id,
        retryable: true,
      });
    }

    if (!reference.canonicalUrl) {
      throw createStructuredError({
        code: 'CAFEF_MISSING_URL',
        category: 'INVALID_PAYLOAD',
        message: 'CafeF item reference is missing canonicalUrl.',
        sourceId: this.id,
        retryable: false,
      });
    }

    const feed = resolveCafefFeed(context.scopeId);
    const response = await this.fetchImpl(reference.canonicalUrl, {
      signal: context.signal,
    });
    const html = await checkHttpResponse(response, reference.canonicalUrl);
    const parsed = parseCafefArticleHtml(html, {
      externalId: reference.externalId,
      canonicalUrl: reference.canonicalUrl,
      publishedAt: reference.publishedAt,
      category: feed.category,
    });

    if (parsed.relatedCompanies.length > 0) {
      this.symbolRegistry.registerCompanies(
        parsed.relatedCompanies,
        this.now(),
      );
    }

    const payload: CafefRawPayload = cafefRawPayloadSchema.parse(parsed);
    return {
      sourceId: this.id,
      scopeId: context.scopeId,
      collectedAt: this.now(),
      collectionMode: context.mode,
      reference: {
        ...reference,
        externalId: payload.externalId,
        canonicalUrl: payload.canonicalUrl,
        publishedAt: payload.publishedAt,
        sourceUpdatedAt: payload.sourceUpdatedAt,
        revision: payload.sourceUpdatedAt ?? payload.publishedAt,
      },
      rawPayload: payload,
    };
  }

  async collect(context: CollectionContext): Promise<CollectionPageResult> {
    const refs = await this.discover(context);
    const rawRecords: RawSourceRecord[] = [];
    for (const ref of refs) {
      rawRecords.push(await this.fetchDetail(ref, context));
    }
    return {
      rawRecords,
      nextCursor: null,
      hasMore: false,
    };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    const priceParsed = cafefPricePayloadSchema.safeParse(rawRecord.rawPayload);
    if (priceParsed.success) {
      const p = priceParsed.data;
      const extId = `price:${p.symbol}:${p.marketTimestamp ?? 'latest'}`;
      return financialRecordSchema.parse({
        schemaVersion: RECORD_SCHEMA_VERSION,
        id: `${this.id}:market_data:${extId}`,
        sourceId: this.id,
        externalId: extId,
        type: 'market_data',
        title: `Giá cổ phiếu ${p.symbol}`,
        content:
          p.price !== null
            ? `${p.symbol}: ${p.price} nghìn đồng (tham chiếu: ${p.referencePrice ?? 'N/A'}, khối lượng: ${p.volume ?? 'N/A'})`
            : `Giá cổ phiếu ${p.symbol}`,
        canonicalUrl: p.canonicalUrl,
        author: null,
        parentId: null,
        publishedAt: p.marketTimestamp,
        sourceUpdatedAt: p.marketTimestamp,
        firstCollectedAt: rawRecord.collectedAt,
        lastCollectedAt: rawRecord.collectedAt,
        contentHash: `pending-${extId}`,
        version: 1,
        metadata: {
          sourceBaseUrl: CAFEF_BASE_URL,
          recordKind: p.recordKind,
          symbol: p.symbol,
          taggedSymbols: [p.symbol],
          exchange: p.exchange,
          rawExchangeCode: p.rawExchangeCode,
          price: p.price,
          referencePrice: p.referencePrice,
          priceChange: p.priceChange,
          priceChangePercent: p.priceChangePercent,
          volume: p.volume,
          marketTimestamp: p.marketTimestamp,
          currency: p.currency,
          priceUnit: p.priceUnit,
          isMock: false,
        },
      });
    }

    const ratiosParsed = cafefRatiosPayloadSchema.safeParse(
      rawRecord.rawPayload,
    );
    if (ratiosParsed.success) {
      const r = ratiosParsed.data;
      const extId = `ratios:${r.symbol}:${r.periodKey}`;
      return financialRecordSchema.parse({
        schemaVersion: RECORD_SCHEMA_VERSION,
        id: `${this.id}:market_data:${extId}`,
        sourceId: this.id,
        externalId: extId,
        type: 'market_data',
        title: `Chỉ số tài chính ${r.symbol}`,
        content: r.periodLabel ?? `Chỉ số tài chính ${r.symbol}`,
        canonicalUrl: r.canonicalUrl,
        author: null,
        parentId: null,
        publishedAt: null,
        sourceUpdatedAt: null,
        firstCollectedAt: rawRecord.collectedAt,
        lastCollectedAt: rawRecord.collectedAt,
        contentHash: `pending-${extId}`,
        version: 1,
        metadata: {
          sourceBaseUrl: CAFEF_BASE_URL,
          recordKind: r.recordKind,
          symbol: r.symbol,
          taggedSymbols: [r.symbol],
          exchange: r.exchange,
          periodLabel: r.periodLabel,
          periodKey: r.periodKey,
          epsBasic: r.epsBasic,
          epsDiluted: r.epsDiluted,
          pe: r.pe,
          pb: r.pb,
          bookValuePerShare: r.bookValuePerShare,
          marketCapBillionVnd: r.marketCapBillionVnd,
          avgVolume10d: r.avgVolume10d,
          listedShares: r.listedShares,
          outstandingShares: r.outstandingShares,
          roe: r.roe,
          roa: r.roa,
          entries: r.entries.map((entry) => ({
            code: entry.code,
            label: entry.label,
            rawValue: entry.rawValue,
            numericValue: entry.numericValue,
            unit: entry.unit,
          })),
          isMock: false,
        },
      });
    }

    const parsed = cafefRawPayloadSchema.safeParse(rawRecord.rawPayload);
    if (!parsed.success) {
      throw createValidationError(
        'Invalid CafeF raw payload.',
        parsed.error,
        this.id,
      );
    }

    const payload = parsed.data;
    const identityToken = payload.externalId ?? payload.canonicalUrl;
    const temporaryId = `${this.id}:news:${identityToken}`;

    return financialRecordSchema.parse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: temporaryId,
      sourceId: this.id,
      externalId: payload.externalId,
      type: 'news',
      title: payload.title,
      content: payload.content,
      canonicalUrl: payload.canonicalUrl,
      author: payload.authorName
        ? {
            externalId: null,
            displayName: payload.authorName,
            profileUrl: null,
          }
        : null,
      parentId: null,
      publishedAt: payload.publishedAt,
      sourceUpdatedAt: payload.sourceUpdatedAt,
      firstCollectedAt: rawRecord.collectedAt,
      lastCollectedAt: rawRecord.collectedAt,
      contentHash: `pending-${identityToken}`,
      version: 1,
      metadata: {
        sourceBaseUrl: CAFEF_BASE_URL,
        summary: payload.summary,
        contentCompleteness: payload.contentCompleteness,
        category: payload.category,
        tags: [...payload.tags],
        taggedSymbols: [...payload.taggedSymbols],
        relatedCompanies: payload.relatedCompanies.map((company) => ({
          symbol: company.symbol,
          exchange: company.exchange,
          companyName: company.companyName,
          companyUrl: company.companyUrl,
        })),
        imageUrls: [...payload.imageUrls],
        isMock: false,
      },
    });
  }
}
