import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  FinancialRecord,
  RawSourceRecord,
} from '@/core/contracts';
import type {
  CollectionContext,
  CollectionPageResult,
  SourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '@/collectors/contracts';
import { ConcurrencyManager } from '@/collectors/concurrency';
import {
  CollectionLifecycleManager,
  CollectionOrchestrator,
} from '@/collectors/orchestrator';
import {
  DEFAULT_COLLECTION_CONFIG,
  type CollectionConfig,
} from '@/collectors/policies';
import { RateLimitError, SourceRateLimiter } from '@/collectors/rate-limit';
import { SourceRegistry } from '@/collectors/registry';
import {
  CollectionScheduler,
  type AlarmScheduler,
} from '@/collectors/scheduler';
import {
  computeRetryDelayMs,
  isRetryableStructuredError,
} from '@/collectors/retry';
import { SourceWorker } from '@/collectors/workers';
import { createStructuredError } from '@/core/errors';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository,
  DexieCollectionRunRepository,
  DexieFinancialRecordRepository,
  DexieSettingsRepository,
  DexieSourceStateRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

class FakeAlarmScheduler implements AlarmScheduler {
  scheduledTimes: number[] = [];
  clearCount = 0;

  async scheduleAt(whenMs: number): Promise<void> {
    this.scheduledTimes.push(whenMs);
  }

  async clear(): Promise<void> {
    this.clearCount += 1;
  }
}

class CustomMockAdapter implements SourceAdapter {
  readonly capabilities: SourceCapabilities = {
    strategies: ['mock'],
    contentTypes: ['news'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: true,
    supportsPagination: true,
    supportsDiscovery: false,
    supportsDetailFetch: false,
  };

  constructor(
    readonly id: string,
    private readonly handler: (
      context: CollectionContext,
    ) => Promise<CollectionPageResult>,
  ) {}

  get name(): string {
    return `Mock ${this.id}`;
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: '2026-01-15T10:00:00Z',
      message: 'Ready',
    };
  }

  collect(context: CollectionContext): Promise<CollectionPageResult> {
    return this.handler(context);
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    const payload = rawRecord.rawPayload as {
      externalId: string;
      title: string;
      content: string;
    };
    return {
      schemaVersion: 1,
      id: `${this.id}:news:${rawRecord.scopeId}:${payload.externalId}`,
      sourceId: this.id,
      externalId: payload.externalId,
      type: 'news',
      title: payload.title,
      content: payload.content,
      canonicalUrl: `https://example.com/${this.id}/${payload.externalId}`,
      author: null,
      parentId: null,
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: null,
      firstCollectedAt: rawRecord.collectedAt,
      lastCollectedAt: rawRecord.collectedAt,
      contentHash: `hash-${payload.externalId}`,
      version: 1,
      metadata: { isMock: true },
    };
  }
}

const makeRawRecord = (
  sourceId: string,
  externalId: string,
  title: string,
): RawSourceRecord => ({
  sourceId,
  scopeId: 'default-scope',
  collectedAt: '2026-01-15T10:00:00Z',
  collectionMode: 'initial',
  reference: {
    sourceId,
    scopeId: 'default-scope',
    externalId,
    type: 'news',
    canonicalUrl: `https://example.com/${sourceId}/${externalId}`,
    publishedAt: '2026-01-15T08:00:00Z',
    sourceUpdatedAt: null,
    revision: 'r1',
  },
  rawPayload: {
    externalId,
    title,
    content: `[MOCK] Content for ${externalId}`,
  },
});

let engineDbCounter = 0;

const createEngineHarness = async (
  adapters: readonly SourceAdapter[],
  configOverrides: Partial<CollectionConfig> = {},
  clock: { now: number } = { now: Date.parse('2026-01-15T10:00:00Z') },
) => {
  const db = new FinancialCollectorDatabase(
    `test-engine-db-${(engineDbCounter += 1)}`,
  );
  await initializeDatabase(db);
  const hashService = new WebCryptoHashService();
  const registry = new SourceRegistry();
  for (const adapter of adapters) {
    registry.register(adapter);
  }
  const config: CollectionConfig = {
    ...DEFAULT_COLLECTION_CONFIG,
    minRequestIntervalMs: 0,
    ...configOverrides,
  };
  const persistence = new RecordPersistenceService({
    db,
    hashService,
    now: () => new Date(clock.now).toISOString(),
  });
  const checkpointRepository = new DexieCheckpointRepository(
    db,
    () => new Date(clock.now).toISOString(),
  );
  const sourceStateRepository = new DexieSourceStateRepository(db);
  const runRepository = new DexieCollectionRunRepository(db);
  const settingsRepository = new DexieSettingsRepository(
    db,
    () => new Date(clock.now).toISOString(),
  );
  const recordRepository = new DexieFinancialRecordRepository(db);
  const alarmScheduler = new FakeAlarmScheduler();
  const scheduler = new CollectionScheduler({
    alarmScheduler,
    listStates: () => sourceStateRepository.list(),
    defaultPollingIntervalMs: config.defaultPollingIntervalMs,
    now: () => clock.now,
  });
  const rateLimiter = new SourceRateLimiter(config, () => clock.now);
  const concurrency = new ConcurrencyManager(config);
  const worker = new SourceWorker({
    registry,
    persistence,
    checkpointRepository,
    sourceStateRepository,
    runRepository,
    rateLimiter,
    config,
    now: () => clock.now,
  });
  const orchestrator = new CollectionOrchestrator({
    registry,
    worker,
    concurrency,
    scheduler,
    checkpointRepository,
    sourceStateRepository,
    runRepository,
    config,
    defaultScopeId: 'default-scope',
    now: () => clock.now,
  });
  const lifecycle = new CollectionLifecycleManager({
    orchestrator,
    scheduler,
    settingsRepository,
    sourceStateRepository,
    runRepository,
    defaultScopeId: 'default-scope',
    now: () => clock.now,
  });

  return {
    db,
    registry,
    config,
    persistence,
    checkpointRepository,
    sourceStateRepository,
    runRepository,
    settingsRepository,
    recordRepository,
    alarmScheduler,
    scheduler,
    rateLimiter,
    concurrency,
    worker,
    orchestrator,
    lifecycle,
    clock,
  };
};

describe('Retry and rate limiter policies', () => {
  it('computes bounded exponential backoff and honors longer Retry-After', () => {
    const cfg = {
      maxRetries: 3,
      baseRetryDelayMs: 5_000,
      maxBackoffMs: 20_000,
    };
    expect(computeRetryDelayMs(1, cfg, null, 0.5)).toBe(5_000);
    expect(computeRetryDelayMs(3, cfg, null, 0.5)).toBe(20_000);
    expect(computeRetryDelayMs(1, cfg, 60_000, 0.5)).toBe(60_000);
  });

  it('classifies retryable vs non-retryable structured errors', () => {
    expect(
      isRetryableStructuredError(
        createStructuredError({
          code: 'NET',
          category: 'NETWORK_ERROR',
          message: 'Temporary failure',
          retryable: true,
        }),
      ),
    ).toBe(true);
    expect(
      isRetryableStructuredError(
        createStructuredError({
          code: 'CANCEL',
          category: 'CANCELLED',
          message: 'Cancelled',
          retryable: true,
        }),
      ),
    ).toBe(false);
    expect(
      isRetryableStructuredError(
        createStructuredError({
          code: 'AUTH',
          category: 'PERMISSION_DENIED',
          message: 'Denied',
          retryable: true,
        }),
      ),
    ).toBe(false);
  });

  it('enforces cooldown in SourceRateLimiter', async () => {
    const clock = Date.parse('2026-01-15T10:00:00Z');
    const limiter = new SourceRateLimiter(
      {
        minRequestIntervalMs: 0,
        maxRequestsPerWindow: 10,
        rateLimitWindowMs: 60_000,
      },
      () => clock,
    );
    limiter.applyCooldown('mock-a', 30_000);
    await expect(
      limiter.acquire('mock-a', new AbortController().signal),
    ).rejects.toThrowError(RateLimitError);
  });
});

describe('ConcurrencyManager', () => {
  it('enforces global and per-source concurrency limits', async () => {
    const manager = new ConcurrencyManager({
      globalConcurrency: 2,
      perSourceConcurrency: 1,
    });
    let activeGlobal = 0;
    let maxGlobal = 0;
    const activeBySource = new Map<string, number>();
    let maxPerSource = 0;

    const createTask = (sourceId: string) =>
      manager.schedule(sourceId, async () => {
        activeGlobal += 1;
        maxGlobal = Math.max(maxGlobal, activeGlobal);
        const cur = (activeBySource.get(sourceId) ?? 0) + 1;
        activeBySource.set(sourceId, cur);
        maxPerSource = Math.max(maxPerSource, cur);
        await new Promise((resolve) => setTimeout(resolve, 15));
        activeGlobal -= 1;
        activeBySource.set(sourceId, (activeBySource.get(sourceId) ?? 1) - 1);
      });

    await Promise.all([
      createTask('a'),
      createTask('a'),
      createTask('b'),
      createTask('c'),
    ]);

    expect(maxGlobal).toBeLessThanOrEqual(2);
    expect(maxPerSource).toBe(1);
  });
});

describe('Collector Engine integration', () => {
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

  it('starts immediately, persists records and checkpoint, schedules next alarm, and stops cleanly', async () => {
    const adapter = new CustomMockAdapter('mock-a', async () => ({
      rawRecords: [
        makeRawRecord('mock-a', 'item-1', '[MOCK] Item 1'),
        makeRawRecord('mock-a', 'item-2', '[MOCK] Item 2'),
      ],
      nextCursor: null,
      hasMore: false,
    }));
    const h = await createEngineHarness([adapter]);
    dbs.push(h.db);

    const startResult = await h.lifecycle.start();
    expect(startResult.status.desiredState).toBe('running');
    expect(startResult.results[0]?.status).toBe('completed');
    expect(startResult.results[0]?.metrics.insertedCount).toBe(2);
    expect(startResult.results[0]?.metrics.checkpointCommitted).toBe(true);
    expect(await h.recordRepository.count()).toBe(2);
    expect(h.alarmScheduler.scheduledTimes.length).toBeGreaterThan(0);

    const checkpoint = await h.checkpointRepository.get(
      'mock-a',
      'default-scope',
    );
    expect(checkpoint?.lastSeenExternalId).toBe('item-2');

    const stopResult = await h.lifecycle.stop();
    expect(stopResult.status.desiredState).toBe('stopped');
    expect(h.alarmScheduler.clearCount).toBeGreaterThan(0);

    const startupWhenStopped = await h.lifecycle.handleStartup();
    expect(startupWhenStopped.results).toHaveLength(0);
  });

  it('defaults global collection and newly registered source states on while preserving manual opt-out', async () => {
    const adapter = new CustomMockAdapter('future-production-source', async () => ({
      rawRecords: [],
      nextCursor: null,
      hasMore: false,
    }));
    const h = await createEngineHarness([adapter]);
    dbs.push(h.db);

    const initial = await h.lifecycle.getStatus();
    expect(initial.desiredState).toBe('running');
    expect(initial.sources).toEqual([
      expect.objectContaining({ sourceId: 'future-production-source', enabled: true }),
    ]);

    await h.lifecycle.setSourceEnabled('future-production-source', false);
    await h.lifecycle.pause();
    const paused = await h.lifecycle.getStatus();
    expect(paused.desiredState).toBe('paused');
    expect(paused.sources).toEqual([
      expect.objectContaining({ sourceId: 'future-production-source', enabled: false, status: 'disabled' }),
    ]);
  });

  it('isolates failing and rate-limited sources while healthy sources succeed', async () => {
    const healthy = new CustomMockAdapter('healthy', async () => ({
      rawRecords: [makeRawRecord('healthy', 'h-1', '[MOCK] Healthy')],
      nextCursor: null,
      hasMore: false,
    }));
    const rateLimited = new CustomMockAdapter('limited', async () => {
      throw new Error('HTTP 429 rate limit exceeded');
    });
    const failing = new CustomMockAdapter('broken', async () => {
      throw new Error('Temporary network timeout');
    });

    const h = await createEngineHarness([healthy, rateLimited, failing]);
    dbs.push(h.db);

    const res = await h.lifecycle.start();
    expect(res.results).toHaveLength(3);

    const healthyRun = res.results.find((r) => r.sourceId === 'healthy');
    const limitedRun = res.results.find((r) => r.sourceId === 'limited');
    const brokenRun = res.results.find((r) => r.sourceId === 'broken');

    expect(healthyRun?.status).toBe('completed');
    expect(healthyRun?.metrics.insertedCount).toBe(1);
    expect(limitedRun?.status).toBe('failed');
    expect(brokenRun?.status).toBe('failed');

    const limitedState = await h.sourceStateRepository.get(
      'limited',
      'default-scope',
    );
    expect(limitedState?.status).toBe('rate_limited');
    expect(limitedState?.cooldownUntil).not.toBeNull();

    const brokenState = await h.sourceStateRepository.get(
      'broken',
      'default-scope',
    );
    expect(brokenState?.retryAttempt).toBe(1);
    expect(brokenState?.lastError?.retryable).toBe(true);
  });

  it('prevents stale job from committing checkpoint when lease is lost', async () => {
    const adapter = new CustomMockAdapter('mock-lease', async () => ({
      rawRecords: [makeRawRecord('mock-lease', 'l-1', '[MOCK] Lease Item')],
      nextCursor: null,
      hasMore: false,
    }));
    const h = await createEngineHarness([adapter]);
    dbs.push(h.db);

    await h.sourceStateRepository.acquireLease({
      sourceId: 'mock-lease',
      scopeId: 'default-scope',
      ownerId: 'new-owner',
      nowIso: new Date(h.clock.now).toISOString(),
      leaseDurationMs: 60_000,
    });

    await expect(
      h.persistence.persistWithCheckpoint(
        [],
        {
          schemaVersion: 1,
          sourceId: 'mock-lease',
          scopeId: 'default-scope',
          cursor: 'stale-cursor',
          highWatermark: null,
          lastSeenExternalId: null,
          lastSuccessfulCollectedAt: new Date(h.clock.now).toISOString(),
        },
        { ownerId: 'old-owner', generation: 1 },
      ),
    ).rejects.toThrow(/ownership/i);

    expect(
      await h.checkpointRepository.get('mock-lease', 'default-scope'),
    ).toBeNull();
  });

  it('detects repeated pagination cursor and aborts without advancing checkpoint', async () => {
    const looping = new CustomMockAdapter('looping', async () => ({
      rawRecords: [makeRawRecord('looping', 'p-1', '[MOCK] Loop')],
      nextCursor: 'same-cursor',
      hasMore: true,
    }));
    const h = await createEngineHarness([looping]);
    dbs.push(h.db);

    await h.checkpointRepository.save({
      schemaVersion: 1,
      sourceId: 'looping',
      scopeId: 'default-scope',
      cursor: 'same-cursor',
      highWatermark: null,
      lastSeenExternalId: null,
      lastSuccessfulCollectedAt: '2026-01-15T09:00:00Z',
    });

    const res = await h.lifecycle.runNow('looping');
    expect(res.results[0]?.status).toBe('failed');
    expect(res.results[0]?.error?.code).toBe('REPEATED_CURSOR');
  });

  it('recovers interrupted runs and respects paused/manual run desired state', async () => {
    const adapter = new CustomMockAdapter('recover-src', async () => ({
      rawRecords: [makeRawRecord('recover-src', 'r-1', '[MOCK] Recovered')],
      nextCursor: null,
      hasMore: false,
    }));
    const h = await createEngineHarness([adapter]);
    dbs.push(h.db);

    await h.sourceStateRepository.save({
      sourceId: 'recover-src',
      scopeId: 'default-scope',
      enabled: true,
      status: 'collecting',
      nextRunAt: new Date(h.clock.now - 10_000).toISOString(),
      cooldownUntil: null,
      lastRunAt: new Date(h.clock.now - 120_000).toISOString(),
      lastSuccessfulRunAt: null,
      retryAttempt: 0,
      consecutiveFailures: 0,
      leaseOwnerId: 'dead-worker',
      leaseExpiresAt: new Date(h.clock.now - 1_000).toISOString(),
      leaseGeneration: 1,
      continuationCursor: null,
      catchUpIncomplete: false,
      lastError: null,
      updatedAt: new Date(h.clock.now - 120_000).toISOString(),
    });
    await h.runRepository.save({
      runId: 'dead-worker',
      sourceId: 'recover-src',
      scopeId: 'default-scope',
      mode: 'initial',
      trigger: 'scheduled_alarm',
      status: 'running',
      attempt: 1,
      startedAt: new Date(h.clock.now - 120_000).toISOString(),
      completedAt: null,
      metrics: {
        discoveredCount: 0,
        fetchedCount: 0,
        insertedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        prefetchSkippedCount: 0,
        invalidCount: 0,
        failedCount: 0,
        requestCount: 0,
        retryCount: 0,
        durationMs: 0,
        checkpointCommitted: false,
        catchUpIncomplete: false,
      },
      error: null,
      leaseGeneration: 1,
    });

    const manual = await h.lifecycle.runNow('recover-src');
    expect(manual.status.desiredState).toBe('running');
    expect(manual.results[0]?.status).toBe('completed');
    const oldRun = await h.runRepository.get('dead-worker');
    expect(oldRun?.status).toBe('interrupted');

    await h.lifecycle.pause();
    const afterStartup = await h.lifecycle.handleStartup();
    expect(afterStartup.status.desiredState).toBe('paused');
    expect(afterStartup.results).toHaveLength(0);
  });
});
