import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  FinancialRecord,
  RawSourceRecord,
  SourceItemReference,
} from '@/core/contracts';
import type {
  CollectionContext,
  CollectionPageResult,
  DetailFetchableSourceAdapter,
  DiscoverableSourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '@/collectors/contracts';
import { DEFAULT_COLLECTION_CONFIG } from '@/collectors/policies';
import { SourceRateLimiter } from '@/collectors/rate-limit';
import { SourceRegistry } from '@/collectors/registry';
import { SourceWorker } from '@/collectors/workers';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository,
  DexieCollectionRunRepository,
  DexieFinancialRecordRepository,
  DexieSourceStateRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

class ManyItemDiscoverAdapter
  implements DiscoverableSourceAdapter, DetailFetchableSourceAdapter
{
  readonly id = 'fireant-sim';
  readonly name = 'Simulated Large FireAnt';
  readonly capabilities: SourceCapabilities = {
    strategies: ['http'],
    contentTypes: ['news'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: true,
    supportsPagination: false,
    supportsDiscovery: true,
    supportsDetailFetch: true,
  };

  constructor(
    private readonly totalItems: number,
    private readonly onFetchDetail?: (index: number) => void,
  ) {}

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: '2026-12-28T10:00:00Z',
      message: 'Ready',
    };
  }

  async discover(
    context: CollectionContext,
  ): Promise<readonly SourceItemReference[]> {
    const refs: SourceItemReference[] = [];
    for (let i = 0; i < this.totalItems; i += 1) {
      refs.push({
        sourceId: this.id,
        scopeId: context.scopeId,
        externalId: `art-${String(i).padStart(3, '0')}`,
        type: 'news',
        canonicalUrl: `https://example.com/art/${i}`,
        publishedAt: '2026-12-28T10:00:00Z',
        sourceUpdatedAt: null,
        revision: 'r1',
      });
    }
    return refs;
  }

  async fetchDetail(
    reference: SourceItemReference,
    context: CollectionContext,
  ): Promise<RawSourceRecord> {
    const index = Number(reference.externalId?.split('-')[1] ?? 0);
    this.onFetchDetail?.(index);
    return {
      sourceId: this.id,
      scopeId: context.scopeId,
      collectedAt: '2026-12-28T10:00:00Z',
      collectionMode: context.mode,
      reference,
      rawPayload: {
        externalId: reference.externalId,
        title: `Article ${reference.externalId}`,
        content: `Full content for ${reference.externalId}`,
      },
    };
  }

  async collect(_context: CollectionContext): Promise<CollectionPageResult> {
    return { rawRecords: [], nextCursor: null, hasMore: false };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    const payload = rawRecord.rawPayload as {
      externalId: string;
      title: string;
      content: string;
    };
    return {
      schemaVersion: 1,
      id: `${this.id}:news:${payload.externalId}`,
      sourceId: this.id,
      externalId: payload.externalId,
      type: 'news',
      title: payload.title,
      content: payload.content,
      canonicalUrl: rawRecord.reference.canonicalUrl,
      author: null,
      parentId: null,
      publishedAt: rawRecord.reference.publishedAt,
      sourceUpdatedAt: null,
      firstCollectedAt: rawRecord.collectedAt,
      lastCollectedAt: rawRecord.collectedAt,
      contentHash: `h-${payload.externalId}`,
      version: 1,
      metadata: { isMock: false, contentCompleteness: 'full' },
    };
  }
}

let mbDbCounter = 0;

describe('Micro-batch persistence & execution budget safety', () => {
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

  it('persists micro-batches of 5 and stops cleanly before deadline with 100 discovered items', async () => {
    const clock = { now: Date.parse('2026-12-28T10:00:00Z') };
    const db = new FinancialCollectorDatabase(
      `test-microbatch-db-${(mbDbCounter += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const adapter = new ManyItemDiscoverAdapter(100, () => {
      clock.now += 5_000;
    });
    const registry = new SourceRegistry();
    registry.register(adapter);

    const config = {
      ...DEFAULT_COLLECTION_CONFIG,
      maxRecordsPerRun: 100,
      microBatchSize: 5,
      maxJobDurationMs: 60_000,
      maxRequestsPerWindow: 60,
      minRequestIntervalMs: 0,
    };

    const worker = new SourceWorker({
      registry,
      persistence: new RecordPersistenceService({
        db,
        hashService: new WebCryptoHashService(),
        now: () => new Date(clock.now).toISOString(),
      }),
      checkpointRepository: new DexieCheckpointRepository(
        db,
        () => new Date(clock.now).toISOString(),
      ),
      sourceStateRepository: new DexieSourceStateRepository(db),
      runRepository: new DexieCollectionRunRepository(db),
      rateLimiter: new SourceRateLimiter(config, () => clock.now),
      config,
      now: () => clock.now,
    });

    const result = await worker.execute({
      sourceId: adapter.id,
      scopeId: 'default',
      mode: 'initial',
      trigger: 'manual_run',
      signal: new AbortController().signal,
    });

    const recordRepo = new DexieFinancialRecordRepository(db);
    const savedCount = await recordRepo.count(adapter.id);

    expect(result.status).toBe('completed');
    expect(result.error).toBeNull();
    expect(result.metrics.discoveredCount).toBe(100);
    expect(result.metrics.fetchedCount).toBe(11);
    expect(result.metrics.insertedCount).toBe(11);
    expect(result.metrics.catchUpIncomplete).toBe(true);
    expect(savedCount).toBe(11);
  });

  it('persists default 20 latest records without hitting 60-request limit and skips duplicates on rerun', async () => {
    const clock = { now: Date.parse('2026-12-28T10:00:00Z') };
    const db = new FinancialCollectorDatabase(
      `test-microbatch-db-${(mbDbCounter += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const adapter = new ManyItemDiscoverAdapter(100);
    const registry = new SourceRegistry();
    registry.register(adapter);

    const config = {
      ...DEFAULT_COLLECTION_CONFIG,
      minRequestIntervalMs: 0,
    };

    const worker = new SourceWorker({
      registry,
      persistence: new RecordPersistenceService({
        db,
        hashService: new WebCryptoHashService(),
        now: () => new Date(clock.now).toISOString(),
      }),
      checkpointRepository: new DexieCheckpointRepository(
        db,
        () => new Date(clock.now).toISOString(),
      ),
      sourceStateRepository: new DexieSourceStateRepository(db),
      runRepository: new DexieCollectionRunRepository(db),
      rateLimiter: new SourceRateLimiter(config, () => clock.now),
      config,
      now: () => clock.now,
    });

    const first = await worker.execute({
      sourceId: adapter.id,
      scopeId: 'default',
      mode: 'initial',
      trigger: 'user_start',
      signal: new AbortController().signal,
    });
    expect(first.status).toBe('completed');
    expect(first.metrics.insertedCount).toBe(20);
    expect(first.metrics.requestCount).toBe(21);

    clock.now += 60_000;
    const second = await worker.execute({
      sourceId: adapter.id,
      scopeId: 'default',
      mode: 'incremental',
      trigger: 'scheduled_alarm',
      signal: new AbortController().signal,
    });
    expect(second.status).toBe('completed');
    expect(second.metrics.insertedCount).toBe(0);
    expect(second.metrics.prefetchSkippedCount).toBe(20);

    const recordRepo = new DexieFinancialRecordRepository(db);
    expect(await recordRepo.count(adapter.id)).toBe(20);
  });
});
