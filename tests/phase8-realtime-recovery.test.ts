import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_COLLECTION_CONFIG } from '@/collectors/policies';
import { SourceRateLimiter } from '@/collectors/rate-limit';
import { SourceRegistry } from '@/collectors/registry';
import { SourceWorker } from '@/collectors/workers';
import { createStructuredError } from '@/core/errors';
import {
  RECORD_SCHEMA_VERSION,
  financialRecordSchema,
  type FinancialRecord,
  type RawSourceRecord,
  type SourceItemReference,
} from '@/core/contracts';
import type {
  CollectionContext,
  CollectionPageResult,
  DetailFetchableSourceAdapter,
  DiscoverableSourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '@/collectors/contracts';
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

class ControlledAdapter
  implements DiscoverableSourceAdapter, DetailFetchableSourceAdapter
{
  readonly id: string;
  readonly name: string;
  readonly capabilities: SourceCapabilities = {
    strategies: ['api'],
    contentTypes: ['news'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: true,
    supportsPagination: false,
    supportsDiscovery: true,
    supportsDetailFetch: true,
  };

  private readonly items: readonly SourceItemReference[];
  private readonly onDiscover: (() => void) | undefined;
  private readonly errorToThrow: unknown;

  constructor(options: {
    readonly id: string;
    readonly items: readonly SourceItemReference[];
    readonly onDiscover?: () => void;
    readonly errorToThrow?: unknown;
  }) {
    this.id = options.id;
    this.name = `Controlled ${options.id}`;
    this.items = options.items;
    this.onDiscover = options.onDiscover;
    this.errorToThrow = options.errorToThrow;
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: new Date(1_700_000_000_000).toISOString(),
      message: 'ok',
    };
  }

  async collect(context: CollectionContext): Promise<CollectionPageResult> {
    const refs = await this.discover();
    const rawRecords: RawSourceRecord[] = [];
    for (const ref of refs) {
      rawRecords.push(await this.fetchDetail(ref, context));
    }
    return { rawRecords, nextCursor: null, hasMore: false };
  }

  async discover(): Promise<readonly SourceItemReference[]> {
    this.onDiscover?.();
    if (this.errorToThrow !== undefined) {
      throw this.errorToThrow;
    }
    return this.items;
  }

  async fetchDetail(
    reference: SourceItemReference,
    context: CollectionContext,
  ): Promise<RawSourceRecord> {
    const extId = reference.externalId ?? 'item';
    return {
      sourceId: this.id,
      scopeId: context.scopeId,
      collectedAt: '2026-12-29T04:00:00.000Z',
      collectionMode: context.mode,
      reference,
      rawPayload: {
        externalId: extId,
        title: `Title ${extId}`,
        content: `Content ${extId}`,
      },
    };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    const refId = rawRecord.reference.externalId ?? 'item';
    return financialRecordSchema.parse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: `${this.id}:news:${refId}`,
      sourceId: this.id,
      externalId: refId,
      type: 'news',
      title: `Title ${refId}`,
      content: `Content ${refId}`,
      canonicalUrl: rawRecord.reference.canonicalUrl,
      author: null,
      parentId: null,
      publishedAt: rawRecord.reference.publishedAt,
      sourceUpdatedAt: null,
      firstCollectedAt: rawRecord.collectedAt,
      lastCollectedAt: rawRecord.collectedAt,
      contentHash: `pending-${refId}`,
      version: 1,
      metadata: { isMock: true },
    });
  }
}

const makeRefs = (
  sourceId: string,
  count: number,
): readonly SourceItemReference[] =>
  Array.from({ length: count }, (_, idx) => ({
    sourceId,
    scopeId: 'default',
    externalId: `ext-${idx + 1}`,
    type: 'news' as const,
    canonicalUrl: `https://example.com/${sourceId}/${idx + 1}`,
    publishedAt: '2026-12-29T03:00:00.000Z',
    sourceUpdatedAt: null,
    revision: '1',
  }));

let testSeq = 0;

describe('Phase 8 realtime & recovery regressions', () => {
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

  it('does not trigger false 5s catch-up loop when exact maxRecordsPerRun latest items finish cleanly', async () => {
    const nowMs = Date.parse('2026-12-29T04:00:00.000Z');
    const db = new FinancialCollectorDatabase(
      `test-p8-exact-${(testSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const registry = new SourceRegistry();
    registry.register(
      new ControlledAdapter({ id: 'cafef', items: makeRefs('cafef', 4) }),
    );
    const config = {
      ...DEFAULT_COLLECTION_CONFIG,
      maxRecordsPerRun: 4,
      microBatchSize: 2,
      minRequestIntervalMs: 0,
      defaultPollingIntervalMs: 60_000,
    };
    const stateRepo = new DexieSourceStateRepository(db);
    const runRepo = new DexieCollectionRunRepository(db);
    const worker = new SourceWorker({
      registry,
      persistence: new RecordPersistenceService({
        db,
        hashService: new WebCryptoHashService(),
        now: () => new Date(nowMs).toISOString(),
      }),
      checkpointRepository: new DexieCheckpointRepository(db),
      sourceStateRepository: stateRepo,
      runRepository: runRepo,
      rateLimiter: new SourceRateLimiter(config, () => nowMs),
      config,
      now: () => nowMs,
    });

    const result = await worker.execute({
      sourceId: 'cafef',
      scopeId: 'default',
      mode: 'initial',
      trigger: 'user_start',
      signal: new AbortController().signal,
    });

    expect(result.status).toBe('completed');
    expect(result.metrics.insertedCount).toBe(4);
    expect(result.metrics.catchUpIncomplete).toBe(false);

    const state = await stateRepo.get('cafef', 'default');
    expect(state?.catchUpIncomplete).toBe(false);
    expect(Date.parse(state?.nextRunAt ?? '')).toBe(nowMs + 60_000);

    const savedRun = (await runRepo.listRecent(1))[0];
    expect(savedRun?.metrics.insertedCount).toBe(4);
  });

  it('marks PERMISSION_DENIED (401/403) as permission_required with maxBackoffMs and no retry storm', async () => {
    const nowMs = Date.parse('2026-12-29T04:00:00.000Z');
    const db = new FinancialCollectorDatabase(
      `test-p8-auth-${(testSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const registry = new SourceRegistry();
    registry.register(
      new ControlledAdapter({
        id: 'fireant',
        items: [],
        errorToThrow: createStructuredError({
          code: 'HTTP_403',
          category: 'PERMISSION_DENIED',
          message: 'Forbidden',
          sourceId: 'fireant',
          retryable: false,
        }),
      }),
    );
    const config = {
      ...DEFAULT_COLLECTION_CONFIG,
      maxBackoffMs: 300_000,
      minRequestIntervalMs: 0,
    };
    const stateRepo = new DexieSourceStateRepository(db);
    const worker = new SourceWorker({
      registry,
      persistence: new RecordPersistenceService({
        db,
        hashService: new WebCryptoHashService(),
        now: () => new Date(nowMs).toISOString(),
      }),
      checkpointRepository: new DexieCheckpointRepository(db),
      sourceStateRepository: stateRepo,
      runRepository: new DexieCollectionRunRepository(db),
      rateLimiter: new SourceRateLimiter(config, () => nowMs),
      config,
      now: () => nowMs,
    });

    const result = await worker.execute({
      sourceId: 'fireant',
      scopeId: 'default',
      mode: 'incremental',
      trigger: 'scheduled_alarm',
      signal: new AbortController().signal,
    });

    expect(result.status).toBe('failed');
    expect(result.metrics.retryCount).toBe(0);
    const state = await stateRepo.get('fireant', 'default');
    expect(state?.status).toBe('permission_required');
    expect(state?.retryAttempt).toBe(0);
    expect(Date.parse(state?.nextRunAt ?? '')).toBe(nowMs + 300_000);
  });

  it('preserves already-persisted micro-batches and keeps enabled=false when disabled mid-run', async () => {
    const nowMs = Date.parse('2026-12-29T04:00:00.000Z');
    const db = new FinancialCollectorDatabase(
      `test-p8-cancel-${(testSeq += 1)}`,
    );
    await initializeDatabase(db);
    dbs.push(db);

    const stateRepo = new DexieSourceStateRepository(db);
    const controller = new AbortController();
    const registry = new SourceRegistry();
    registry.register(
      new ControlledAdapter({
        id: '24hmoney',
        items: makeRefs('24hmoney', 4),
      }),
    );

    const config = {
      ...DEFAULT_COLLECTION_CONFIG,
      microBatchSize: 2,
      minRequestIntervalMs: 0,
    };
    const recordRepo = new DexieFinancialRecordRepository(db);
    const runRepo = new DexieCollectionRunRepository(db);
    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => new Date(nowMs).toISOString(),
    });
    const worker = new SourceWorker({
      registry,
      persistence,
      checkpointRepository: new DexieCheckpointRepository(db),
      sourceStateRepository: stateRepo,
      runRepository: runRepo,
      rateLimiter: new SourceRateLimiter(config, () => nowMs),
      config,
      now: () => nowMs,
    });

    const originalSave = runRepo.save.bind(runRepo);
    let midRunDisabled = false;
    runRepo.save = async (entity) => {
      await originalSave(entity);
      if (entity.metrics.insertedCount === 2 && !midRunDisabled) {
        midRunDisabled = true;
        const current = await stateRepo.get('24hmoney', 'default');
        if (current) {
          await stateRepo.save({ ...current, enabled: false });
        }
        controller.abort(new DOMException('Disabled by user.', 'AbortError'));
      }
    };

    const result = await worker.execute({
      sourceId: '24hmoney',
      scopeId: 'default',
      mode: 'initial',
      trigger: 'manual_run',
      signal: controller.signal,
    });

    expect(result.status).toBe('cancelled');
    expect(result.metrics.insertedCount).toBe(2);
    expect(await recordRepo.count('24hmoney')).toBe(2);
    const finalState = await stateRepo.get('24hmoney', 'default');
    expect(finalState?.enabled).toBe(false);
  });
});
