import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CollectionCheckpoint,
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
import {
  ProcessingPipeline,
  evaluatePrefetchDecision,
  normalizeAndValidateRecord,
} from '@/collectors/pipeline';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository,
  DexieFinancialRecordRepository,
  DexieRecordVersionRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

class TestPipelineAdapter implements SourceAdapter {
  readonly capabilities: SourceCapabilities = {
    strategies: ['mock'],
    contentTypes: ['news'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: false,
    supportsPagination: false,
    supportsDiscovery: false,
    supportsDetailFetch: false,
  };

  constructor(
    readonly id: string,
    private readonly normalizer: (raw: RawSourceRecord) => FinancialRecord,
  ) {}

  get name(): string {
    return `Test ${this.id}`;
  }

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: '2026-01-15T10:00:00Z',
      message: 'Ready',
    };
  }

  async collect(_context: CollectionContext): Promise<CollectionPageResult> {
    return { rawRecords: [], nextCursor: null, hasMore: false };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    return this.normalizer(rawRecord);
  }
}

const makeRaw = (
  sourceId: string,
  externalId: string,
  canonicalUrl: string,
  payload: Record<string, string | null> = {},
): RawSourceRecord => ({
  sourceId,
  scopeId: 'default',
  collectedAt: '2026-01-15T10:00:00Z',
  collectionMode: 'initial',
  reference: {
    sourceId,
    scopeId: 'default',
    externalId,
    type: 'news',
    canonicalUrl,
    publishedAt: '2026-01-15T08:00:00Z',
    sourceUpdatedAt: payload['sourceUpdatedAt'] ?? null,
    revision: 'r1',
  },
  rawPayload: payload,
});

const defaultNormalizer = (raw: RawSourceRecord): FinancialRecord => {
  const payload = raw.rawPayload as {
    title?: string;
    content?: string;
    sourceUpdatedAt?: string | null;
    secretKey?: string;
  };
  return {
    schemaVersion: 1,
    id: `temp-${raw.reference.externalId ?? 'unknown'}`,
    sourceId: raw.sourceId,
    externalId: raw.reference.externalId,
    type: raw.reference.type,
    title: payload.title ?? '[MOCK] Title',
    content: payload.content ?? '[MOCK] Body',
    canonicalUrl: raw.reference.canonicalUrl,
    author: null,
    parentId: null,
    publishedAt: raw.reference.publishedAt,
    sourceUpdatedAt: payload.sourceUpdatedAt ?? null,
    firstCollectedAt: raw.collectedAt,
    lastCollectedAt: raw.collectedAt,
    contentHash: 'placeholder',
    version: 1,
    metadata: payload.secretKey
      ? { isMock: true, accessToken: payload.secretKey }
      : { isMock: true },
  };
};

let pipelineDbCounter = 0;

const createHarness = async () => {
  const db = new FinancialCollectorDatabase(
    `test-pipeline-db-${(pipelineDbCounter += 1)}`,
  );
  await initializeDatabase(db);
  const hashService = new WebCryptoHashService();
  const persistence = new RecordPersistenceService({
    db,
    hashService,
    now: () => '2026-01-15T12:00:00Z',
  });
  const pipeline = new ProcessingPipeline(persistence);
  return {
    db,
    persistence,
    pipeline,
    recordRepo: new DexieFinancialRecordRepository(db),
    versionRepo: new DexieRecordVersionRepository(db),
    checkpointRepo: new DexieCheckpointRepository(db),
  };
};

const baseCheckpoint = (sourceId: string): CollectionCheckpoint => ({
  schemaVersion: 1,
  sourceId,
  scopeId: 'default',
  cursor: null,
  highWatermark: null,
  lastSeenExternalId: null,
  lastSuccessfulCollectedAt: null,
});

describe('ProcessingPipeline normalization & pre-fetch policy', () => {
  it('normalizes URL, preserves provenance, and rejects sensitive metadata and provenance mismatch', () => {
    const adapter = new TestPipelineAdapter('mock', defaultNormalizer);
    const okResult = normalizeAndValidateRecord(
      makeRaw('mock', 'ext-1', 'https://EXAMPLE.com/news/1?utm_source=fb&id=9#top'),
      adapter,
      '2026-01-15T10:00:00Z',
    );
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.record.canonicalUrl).toBe(
        'https://example.com/news/1?id=9',
      );
      expect(okResult.input.sourceId).toBe('mock');
    }

    const sensitiveResult = normalizeAndValidateRecord(
      makeRaw('mock', 'ext-2', 'https://example.com/news/2', {
        secretKey: 'should-be-rejected',
      }),
      adapter,
      '2026-01-15T10:00:00Z',
    );
    expect(sensitiveResult.ok).toBe(false);
    if (!sensitiveResult.ok) {
      expect(sensitiveResult.error.code).toBe('SENSITIVE_DATA_REJECTED');
    }

    const mismatchAdapter = new TestPipelineAdapter('mock', (raw) => ({
      ...defaultNormalizer(raw),
      sourceId: 'other-source',
    }));
    const mismatchResult = normalizeAndValidateRecord(
      makeRaw('mock', 'ext-3', 'https://example.com/news/3'),
      mismatchAdapter,
      '2026-01-15T10:00:00Z',
    );
    expect(mismatchResult.ok).toBe(false);
    if (!mismatchResult.ok) {
      expect(mismatchResult.error.code).toBe('PROVENANCE_MISMATCH');
    }
  });

  it('evaluates pre-fetch decisions including periodic revalidation and conflict', () => {
    expect(
      evaluatePrefetchDecision({
        status: 'unknown',
        recordId: null,
        currentVersion: null,
      }),
    ).toBe('fetch');
    expect(
      evaluatePrefetchDecision({
        status: 'potentially-updated',
        recordId: 'id-1',
        currentVersion: 1,
      }),
    ).toBe('fetch');
    expect(
      evaluatePrefetchDecision({
        status: 'identity-conflict',
        recordId: null,
        currentVersion: null,
      }),
    ).toBe('conflict');
    expect(
      evaluatePrefetchDecision(
        { status: 'known', recordId: 'id-1', currentVersion: 1 },
        {
          revalidationIntervalMs: 60_000,
          lastCollectedAt: '2026-01-15T10:00:00Z',
          nowMs: Date.parse('2026-01-15T10:00:30Z'),
        },
      ),
    ).toBe('skip');
    expect(
      evaluatePrefetchDecision(
        { status: 'known', recordId: 'id-1', currentVersion: 1 },
        {
          revalidationIntervalMs: 60_000,
          lastCollectedAt: '2026-01-15T10:00:00Z',
          nowMs: Date.parse('2026-01-15T10:02:00Z'),
        },
      ),
    ).toBe('fetch');
  });
});

describe('ProcessingPipeline end-to-end integrity', () => {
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

  it('handles 100 replays idempotently, updates content preserving ID, and blocks out-of-order stale revisions', async () => {
    const h = await createHarness();
    dbs.push(h.db);
    const adapter = new TestPipelineAdapter('mock', defaultNormalizer);

    const initialRaw = makeRaw('mock', 'item-1', 'https://example.com/item-1', {
      title: 'v1',
      content: 'body v1',
      sourceUpdatedAt: '2026-01-15T09:00:00Z',
    });

    const first = await h.pipeline.processBatch({
      rawRecords: [initialRaw],
      adapter,
      collectedAt: '2026-01-15T10:00:00Z',
      checkpoint: baseCheckpoint('mock'),
    });
    expect(first.insertedCount).toBe(1);
    expect(first.checkpointCommitted).toBe(true);

    for (let i = 0; i < 99; i += 1) {
      const replay = await h.pipeline.processBatch({
        rawRecords: [initialRaw],
        adapter,
        collectedAt: '2026-01-15T10:05:00Z',
        checkpoint: baseCheckpoint('mock'),
      });
      expect(replay.unchangedCount).toBe(1);
    }
    expect(await h.recordRepo.count()).toBe(1);
    expect(await h.versionRepo.count()).toBe(1);

    const editedRaw = makeRaw('mock', 'item-1', 'https://example.com/item-1', {
      title: 'v2',
      content: 'body v2',
      sourceUpdatedAt: '2026-01-15T11:00:00Z',
    });
    const updated = await h.pipeline.processBatch({
      rawRecords: [editedRaw],
      adapter,
      collectedAt: '2026-01-15T11:05:00Z',
      checkpoint: baseCheckpoint('mock'),
    });
    expect(updated.updatedCount).toBe(1);
    expect(await h.recordRepo.count()).toBe(1);
    expect(await h.versionRepo.count()).toBe(2);

    const staleRaw = makeRaw('mock', 'item-1', 'https://example.com/item-1', {
      title: 'stale',
      content: 'stale body',
      sourceUpdatedAt: '2026-01-15T08:30:00Z',
    });
    const staleResult = await h.pipeline.processBatch({
      rawRecords: [staleRaw],
      adapter,
      collectedAt: '2026-01-15T11:10:00Z',
      checkpoint: baseCheckpoint('mock'),
    });
    expect(staleResult.unchangedCount).toBe(1);
    expect(await h.versionRepo.count()).toBe(2);
  });

  it('does not advance checkpoint when batch contains invalid records', async () => {
    const h = await createHarness();
    dbs.push(h.db);
    const adapter = new TestPipelineAdapter('mock', defaultNormalizer);

    const result = await h.pipeline.processBatch({
      rawRecords: [
        makeRaw('mock', 'ok-1', 'https://example.com/ok-1'),
        makeRaw('mock', 'bad-1', 'https://example.com/bad-1', {
          secretKey: 'leaked-token',
        }),
      ],
      adapter,
      collectedAt: '2026-01-15T10:00:00Z',
      checkpoint: baseCheckpoint('mock'),
    });

    expect(result.invalidCount).toBe(1);
    expect(result.checkpointCommitted).toBe(false);
    expect(result.errors[0]?.code).toBe('SENSITIVE_DATA_REJECTED');
    expect(await h.recordRepo.count()).toBe(0);
    expect(await h.checkpointRepo.get('mock', 'default')).toBeNull();
  });

  it('preserves separate provenance across different sources', async () => {
    const h = await createHarness();
    dbs.push(h.db);

    const sourceA = new TestPipelineAdapter('cafef', defaultNormalizer);
    const sourceB = new TestPipelineAdapter('fireant', defaultNormalizer);

    await h.pipeline.processBatch({
      rawRecords: [makeRaw('cafef', 'same', 'https://example.com/shared')],
      adapter: sourceA,
      collectedAt: '2026-01-15T10:00:00Z',
      checkpoint: baseCheckpoint('cafef'),
    });
    await h.pipeline.processBatch({
      rawRecords: [makeRaw('fireant', 'same', 'https://example.com/shared')],
      adapter: sourceB,
      collectedAt: '2026-01-15T10:00:00Z',
      checkpoint: baseCheckpoint('fireant'),
    });

    expect(await h.recordRepo.count()).toBe(2);
    const bySource = await h.recordRepo.countBySource();
    expect(bySource['cafef']).toBe(1);
    expect(bySource['fireant']).toBe(1);
  });
});
