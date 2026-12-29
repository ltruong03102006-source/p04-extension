import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { FireantSourceAdapter } from '@/collectors/adapters/fireant';
import { Money24hSourceAdapter } from '@/collectors/adapters/money24h';
import { ConcurrencyManager } from '@/collectors/concurrency';
import type {
  CollectionContext,
  CollectionPageResult,
  SourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '@/collectors/contracts';
import {
  CollectionLifecycleManager,
  CollectionOrchestrator,
} from '@/collectors/orchestrator';
import { DEFAULT_COLLECTION_CONFIG } from '@/collectors/policies';
import { SourceRateLimiter } from '@/collectors/rate-limit';
import { SourceRegistry } from '@/collectors/registry';
import { CollectionScheduler } from '@/collectors/scheduler';
import { SourceWorker } from '@/collectors/workers';
import type { FinancialRecord, RawSourceRecord } from '@/core/contracts';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository,
  DexieCollectionRunRepository,
  DexieSettingsRepository,
  DexieSourceStateRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const SITEMAP_V1 = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
  <url>
    <loc>https://fireant.vn/bai-viet/tin-1/43329320</loc>
    <news:news>
      <news:publication_date>2026-12-28T14:22:00+07:00</news:publication_date>
      <news:title>Tin 1</news:title>
    </news:news>
  </url>
</urlset>`;

const SITEMAP_V2 = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
  <url>
    <loc>https://fireant.vn/bai-viet/tin-1/43329320</loc>
    <news:news>
      <news:publication_date>2026-12-28T14:22:00+07:00</news:publication_date>
      <news:title>Tin 1</news:title>
    </news:news>
  </url>
  <url>
    <loc>https://fireant.vn/bai-viet/tin-2/43329321</loc>
    <news:news>
      <news:publication_date>2026-12-28T14:30:00+07:00</news:publication_date>
      <news:title>Tin 2</news:title>
    </news:news>
  </url>
</urlset>`;

class RestrictedAdapter implements SourceAdapter {
  readonly id = 'restricted-source';
  readonly name = 'Restricted Source';
  readonly capabilities: SourceCapabilities = {
    strategies: ['dom'],
    contentTypes: ['post'],
    supportsInitial: true,
    supportsIncremental: false,
    supportsCatchUp: false,
    supportsPagination: false,
    supportsDiscovery: false,
    supportsDetailFetch: false,
    access: {
      backgroundCollection: false,
      requiresAuth: true,
      accessStatus: 'permission_required',
      unsupportedReasons: {
        background: 'Requires interactive user permission.',
      },
    },
  };
  called = false;

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'permission_required',
      checkedAt: '2026-12-28T07:00:00Z',
      message: 'Permission required',
    };
  }

  async collect(_context: CollectionContext): Promise<CollectionPageResult> {
    this.called = true;
    return { rawRecords: [], nextCursor: null, hasMore: false };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    return rawRecord.rawPayload as unknown as FinancialRecord;
  }
}

let optDbCounter = 0;

describe('Phase 7.1 source access optimization', () => {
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

  it('sends ETag/If-Modified-Since, handles HTTP 304, and short-circuits unchanged sitemap fingerprint', async () => {
    let callCount = 0;
    const seenHeaders: Array<HeadersInit | undefined> = [];

    const adapter = new FireantSourceAdapter({
      fetchImpl: async (_url, init) => {
        callCount += 1;
        seenHeaders.push(init?.headers);
        if (callCount === 1) {
          return new Response(SITEMAP_V1, {
            status: 200,
            headers: {
              ETag: '"etag-v1"',
              'Last-Modified': 'Mon, 28 Dec 2026 07:22:00 GMT',
            },
          });
        }
        if (callCount === 2) {
          return new Response(null, { status: 304 });
        }
        if (callCount === 3) {
          return new Response(SITEMAP_V1, { status: 200 });
        }
        return new Response(SITEMAP_V2, { status: 200 });
      },
      now: () => '2026-12-28T07:30:00Z',
    });

    const ctx: CollectionContext = {
      scopeId: 'news',
      checkpoint: null,
      cursor: null,
      limit: null,
      mode: 'incremental',
      signal: new AbortController().signal,
    };

    const first = await adapter.discover(ctx);
    expect(first).toHaveLength(1);
    expect(adapter.getSitemapCacheState().etag).toBeNull();
    adapter.commitSitemapCache();
    expect(adapter.getSitemapCacheState().etag).toBe('"etag-v1"');

    const second = await adapter.discover(ctx);
    expect(second).toHaveLength(0);
    const secondHeaders = seenHeaders[1] as Record<string, string> | undefined;
    expect(secondHeaders?.['If-None-Match']).toBe('"etag-v1"');
    expect(secondHeaders?.['If-Modified-Since']).toBe(
      'Mon, 28 Dec 2026 07:22:00 GMT',
    );

    const third = await adapter.discover(ctx);
    expect(third).toHaveLength(0);

    const fourth = await adapter.discover(ctx);
    expect(fourth).toHaveLength(2);
    expect(adapter.capabilities.access?.accessStatus).toBe('supported');
    expect(adapter.capabilities.access?.unsupportedReasons['comment']).toBeDefined();
  });

  it('merges and deduplicates 24HMoney discovery across categories before detail fetch', async () => {
    const adapter = new Money24hSourceAdapter({
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/chung-khoan')) {
          return new Response(
            '<html><body><a href="/news/shared-article-c30a111111.html?from_source=a">Shared</a><a href="/news/only-ck-c30a222222.html">CK</a></body></html>',
            { status: 200 },
          );
        }
        return new Response(
          '<html><body><a href="/news/shared-article-c30a111111.html#comments">Shared Dup</a><a href="/news/only-other-c30a333333.html">Other</a></body></html>',
          { status: 200 },
        );
      },
      now: () => '2026-12-28T07:30:00Z',
    });

    const merged = await adapter.discover({
      scopeId: 'all',
      checkpoint: null,
      cursor: null,
      limit: null,
      mode: 'incremental',
      signal: new AbortController().signal,
    });

    const ids = merged.map((r) => r.externalId).sort();
    expect(ids).toEqual(['111111', '222222', '333333']);
    expect(adapter.capabilities.access?.unsupportedReasons['rss']).toBeDefined();
  });

  it('skips sources whose access capability is permission_required or non-background', async () => {
    const db = new FinancialCollectorDatabase(
      `test-opt-db-${(optDbCounter += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const restricted = new RestrictedAdapter();
    const registry = new SourceRegistry();
    registry.register(restricted);

    const nowMs = Date.parse('2026-12-28T07:30:00Z');
    const config = { ...DEFAULT_COLLECTION_CONFIG, minRequestIntervalMs: 0 };
    const sourceStateRepo = new DexieSourceStateRepository(db);
    const runRepo = new DexieCollectionRunRepository(db);
    const checkpointRepo = new DexieCheckpointRepository(db);
    const settingsRepo = new DexieSettingsRepository(db);
    const scheduler = new CollectionScheduler({
      alarmScheduler: {
        scheduleAt: async () => undefined,
        clear: async () => undefined,
      },
      listStates: () => sourceStateRepo.list(),
      defaultPollingIntervalMs: config.defaultPollingIntervalMs,
      now: () => nowMs,
    });
    const orchestrator = new CollectionOrchestrator({
      registry,
      worker: new SourceWorker({
        registry,
        persistence: new RecordPersistenceService({
          db,
          hashService: new WebCryptoHashService(),
        }),
        checkpointRepository: checkpointRepo,
        sourceStateRepository: sourceStateRepo,
        runRepository: runRepo,
        rateLimiter: new SourceRateLimiter(config, () => nowMs),
        config,
        now: () => nowMs,
      }),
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

    const result = await lifecycle.start();
    expect(result.results).toHaveLength(0);
    expect(restricted.called).toBe(false);
  });
});
