import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SOCIAL_INGESTION_VERIFICATION_VERSION } from '@/core/contracts';
import { filterAndSortRecords, getRelatedArticleComments } from '@/features/dashboard/models/ui-models';
import { buildMockScenarioRecords } from '@/collectors/adapters/mock';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieCheckpointRepository,
  DexieFinancialRecordRepository,
  DexieRecordIdentityRepository,
  DexieRecordVersionRepository,
  DexieSettingsRepository,
  DexieSourceRepository,
  FinancialCollectorDatabase,
  PersistenceError,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
  type PersistRecordInput,
} from '@/persistence';

const hashService = new WebCryptoHashService();

let dbCounter = 0;

const createTestContext = async (dbName?: string) => {
  const name = dbName ?? `test-fdc-db-${(dbCounter += 1)}`;
  const db = new FinancialCollectorDatabase(name);
  await initializeDatabase(db);
  const service = new RecordPersistenceService({
    db,
    hashService,
    now: () => '2026-01-15T12:00:00Z',
  });
  return {
    name,
    db,
    service,
    recordRepo: new DexieFinancialRecordRepository(db),
    identityRepo: new DexieRecordIdentityRepository(db),
    versionRepo: new DexieRecordVersionRepository(db),
    checkpointRepo: new DexieCheckpointRepository(
      db,
      () => '2026-01-15T12:00:00Z',
    ),
    sourceRepo: new DexieSourceRepository(db, () => '2026-01-15T12:00:00Z'),
    settingsRepo: new DexieSettingsRepository(
      db,
      () => '2026-01-15T12:00:00Z',
    ),
  };
};

describe('Persistent storage & identity integration', () => {
  let activeDb: FinancialCollectorDatabase | null = null;

  beforeEach(() => {
    activeDb = null;
  });

  afterEach(async () => {
    if (activeDb) {
      const name = activeDb.name;
      closeDatabase(activeDb);
      await FinancialCollectorDatabase.delete(name);
      activeDb = null;
    }
  });

  it('notifies after committed inserts or updates and never for duplicate records',async()=>{
    const ctx=await createTestContext();
    activeDb=ctx.db;
    const changed=vi.fn();
    const service=new RecordPersistenceService({db:ctx.db,hashService,onCommittedChange:changed});
    const input=buildMockScenarioRecords('initial','2026-01-15T10:00:00Z');
    await service.persistBatch(input);
    expect(changed).toHaveBeenCalledTimes(1);
    await service.persistBatch(input);
    expect(changed).toHaveBeenCalledTimes(1);
    const newInput=buildMockScenarioRecords('additional','2026-01-15T11:00:00Z');
    await service.persistBatch(newInput);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await ctx.recordRepo.count()).toBe(4);
  });

  it('handles scenarios A, B, C, and D (initial, duplicate, additional, updated)', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;

    const initialResult = await ctx.service.persistBatch(
      buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'),
    );
    expect(initialResult.inserted).toBe(3);
    expect(initialResult.unchanged).toBe(0);
    expect(initialResult.updated).toBe(0);
    expect(await ctx.recordRepo.count()).toBe(3);
    expect(await ctx.versionRepo.count()).toBe(3);

    const duplicateResult = await ctx.service.persistBatch(
      buildMockScenarioRecords('duplicate', '2026-01-15T10:05:00Z'),
    );
    expect(duplicateResult.inserted).toBe(0);
    expect(duplicateResult.unchanged).toBe(3);
    expect(duplicateResult.updated).toBe(0);
    expect(await ctx.recordRepo.count()).toBe(3);
    expect(await ctx.versionRepo.count()).toBe(3);

    const additionalResult = await ctx.service.persistBatch(
      buildMockScenarioRecords('additional', '2026-01-15T10:10:00Z'),
    );
    expect(additionalResult.inserted).toBe(1);
    expect(additionalResult.unchanged).toBe(3);
    expect(additionalResult.updated).toBe(0);
    expect(await ctx.recordRepo.count()).toBe(4);
    expect(await ctx.versionRepo.count()).toBe(4);

    const updatedResult = await ctx.service.persistBatch(
      buildMockScenarioRecords('updated', '2026-01-15T10:15:00Z'),
    );
    expect(updatedResult.inserted).toBe(0);
    expect(updatedResult.unchanged).toBe(3);
    expect(updatedResult.updated).toBe(1);
    expect(await ctx.recordRepo.count()).toBe(4);
    expect(await ctx.versionRepo.count()).toBe(5);

    const recordAId = initialResult.results[0]?.recordId;
    expect(recordAId).toBeDefined();
    if (recordAId) {
      const recordA = await ctx.recordRepo.getById(recordAId);
      expect(recordA?.version).toBe(2);
      expect(recordA?.firstCollectedAt).toBe('2026-01-15T10:00:00Z');
      expect(recordA?.lastCollectedAt).toBe('2026-01-15T10:15:00Z');

      const versions = await ctx.versionRepo.listByRecordId(recordAId);
      expect(versions).toHaveLength(2);
      expect(versions[0]?.snapshot.title).toBe('[MOCK] Scenario Record A');
      expect(versions[1]?.snapshot.title).toBe(
        '[MOCK] Scenario Record A (Revised)',
      );
    }
  });

  it('orders collection time before paging and filters verified social records across the full database', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;
    await ctx.service.persistBatch(buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'));
    const base = (await ctx.db.records.toArray())[0];
    if (!base) throw new Error('Missing fixture');
    const oldRows = Array.from({ length: 206 }, (_, index) => ({
      ...base,
      id: 'legacy-' + String(index).padStart(3, '0'),
      sourceId: 'telegram',
      externalId: String(index),
      type: 'post' as const,
      metadata: {},
      publishedAt: '2026-01-15T09:00:00Z',
      firstCollectedAt: '2026-01-15T10:00:00Z',
      lastCollectedAt: '2026-01-15T12:00:00Z',
    }));
    const newest = {
      ...base,
      id: 'zz-new',
      sourceId: 'telegram',
      externalId: '207',
      type: 'post' as const,
      metadata: {
        socialVerificationVersion: SOCIAL_INGESTION_VERIFICATION_VERSION,
        identityConfidence: 'high',
        socialQualityDecision: 'accepted',
        socialQualityPolicyVersion: 2,
      },
      publishedAt: '2026-01-01T08:00:00Z',
      firstCollectedAt: '2026-01-15T11:00:00Z',
      lastCollectedAt: '2026-01-15T11:00:00Z',
    };
    await ctx.db.records.bulkAdd([...oldRows, newest]);

    const query = { sourceId: 'telegram', order: 'collected_desc' as const, limit: 100 };
    const first = await ctx.recordRepo.query(query);
    const second = await ctx.recordRepo.query({ ...query, offset: 100 });
    const third = await ctx.recordRepo.query({ ...query, offset: 200 });
    expect(first.total).toBe(207);
    expect(first.items[0]?.id).toBe(newest.id);
    expect(new Set([...first.items, ...second.items, ...third.items].map((record) => record.id)).size).toBe(207);
    expect(third.hasMore).toBe(false);
    const verified = await ctx.recordRepo.query({ ...query, type: 'post', verifiedOnly: true });
    expect(verified.total).toBe(1);
    expect(verified.items.map((record) => record.id)).toEqual([newest.id]);
    expect((await ctx.recordRepo.query({ order: 'collected_desc', verifiedOnly: true, excludeMock: true })).total).toBe(1);
    expect(filterAndSortRecords(first.items, {
      search: '', sourceId: 'telegram', contentType: 'all', timeRange: 'all', includeMock: false,
    })[0]?.id).not.toBe(newest.id);
  });

  it('orders actual publication across all pages and puts unknown publication dates last', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;
    await ctx.service.persistBatch(buildMockScenarioRecords('initial','2026-12-30T13:00:00Z'));
    const base=(await ctx.db.records.toArray())[0];
    if(!base) throw new Error('Missing fixture');
    const make=(id:string,publishedAt:string|null,firstCollectedAt:string,type:'post'|'comment'='post')=>({
      ...base,id,externalId:id,sourceId:'telegram',type,publishedAt,firstCollectedAt,
      lastCollectedAt:firstCollectedAt,
      metadata:{containerId:'-1001234567890',rootId:'old-archive',collectionMethod:'official-api',
        socialVerificationVersion:SOCIAL_INGESTION_VERIFICATION_VERSION,
        identityConfidence:'high',socialQualityDecision:'accepted',socialQualityPolicyVersion:2},
    });
    const historical=Array.from({length:206},(_,index)=>make('archive-'+String(index).padStart(3,'0'),'2026-11-12T13:35:00Z','2026-12-30T14:00:00Z'));
    const older=make('old-archive','2026-11-12T13:35:44Z','2026-12-30T14:50:00Z');
    const newPost=make('recent-post','2026-12-30T13:50:00Z','2026-12-30T13:50:05Z');
    const sameSecondEarlier=make('earlier-comment','2026-12-30T13:50:00.000Z','2026-12-30T13:50:01Z','comment');
    const newComment=make('recent-comment','2026-12-30T13:50:00.120Z','2026-12-30T13:50:01Z','comment');
    const unknown=make('unknown-publication',null,'2026-12-30T15:00:00Z','comment');
    const other={...newComment,id:'other-channel',metadata:{...newComment.metadata,containerId:'-1009876543210'}};
    await ctx.db.records.bulkAdd([...historical,older,newPost,sameSecondEarlier,newComment,unknown,other]);
    const query={sourceId:'telegram',containerId:'-1001234567890',verifiedOnly:true,order:'published_desc' as const,limit:100};
    const first=await ctx.recordRepo.query(query);
    const second=await ctx.recordRepo.query({...query,offset:100});
    const third=await ctx.recordRepo.query({...query,offset:200});
    expect(first.total).toBe(211);
    expect(first.items.slice(0,4).map(record=>record.id)).toEqual(['recent-comment','recent-post','earlier-comment','old-archive']);
    expect(third.items.at(-1)?.id).toBe('unknown-publication');
    expect(third.hasMore).toBe(false);
    const combined=[...first.items,...second.items,...third.items];
    expect(new Set(combined.map(record=>record.id)).size).toBe(211);
    expect(filterAndSortRecords([...combined].reverse(),{
      search:'',sourceId:'telegram',contentType:'all',timeRange:'all',includeMock:false,
    }).map(record=>record.id)).toEqual(combined.map(record=>record.id));
    expect((await ctx.recordRepo.query({...query,type:'comment'})).items.map(record=>record.id)).toEqual(['recent-comment','earlier-comment','unknown-publication']);
    expect(getRelatedArticleComments(older,[unknown,sameSecondEarlier,newComment,other]).map(record=>record.id)).toEqual(['recent-comment','earlier-comment','unknown-publication']);
  });

  it('registers identity alias without creating duplicate record (Scenario E)', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;

    const first = await ctx.service.persist({
      sourceId: 'mock',
      externalId: null,
      identityScope: null,
      type: 'news',
      title: '[MOCK] Alias Article',
      content: '[MOCK] Initial content.',
      canonicalUrl: 'https://example.com/news/alias-1?utm_source=test',
      author: null,
      parentId: null,
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: null,
      collectedAt: '2026-01-15T10:00:00Z',
      metadata: { isMock: true },
    });

    const second = await ctx.service.persist({
      sourceId: 'mock',
      externalId: 'alias-ext-1',
      identityScope: null,
      type: 'news',
      title: '[MOCK] Alias Article',
      content: '[MOCK] Initial content.',
      canonicalUrl: 'https://example.com/news/alias-1',
      author: null,
      parentId: null,
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: null,
      collectedAt: '2026-01-15T10:05:00Z',
      metadata: { isMock: true },
    });

    expect(first.action).toBe('inserted');
    expect(second.action).toBe('unchanged');
    expect(second.recordId).toBe(first.recordId);
    expect(await ctx.recordRepo.count()).toBe(1);

    const aliases = await ctx.identityRepo.listByRecordId(first.recordId);
    expect(aliases.map((a) => a.identityKind).sort()).toEqual([
      'canonical-url',
      'external-id',
    ]);
  });

  it('safely handles 100 concurrent inserts for the same record (Scenario F)', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;

    const input: PersistRecordInput = {
      sourceId: 'mock',
      externalId: 'concurrent-001',
      identityScope: null,
      type: 'news',
      title: '[MOCK] Concurrent Item',
      content: '[MOCK] Same payload submitted 100 times.',
      canonicalUrl: 'https://example.com/mock/concurrent-001',
      author: null,
      parentId: null,
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: null,
      collectedAt: '2026-01-15T10:00:00Z',
      metadata: { isMock: true },
    };

    const results = await Promise.all(
      Array.from({ length: 100 }, () => ctx.service.persist(input)),
    );

    const insertedCount = results.filter((r) => r.action === 'inserted').length;
    const unchangedCount = results.filter(
      (r) => r.action === 'unchanged',
    ).length;

    expect(insertedCount).toBe(1);
    expect(unchangedCount).toBe(99);
    expect(await ctx.recordRepo.count()).toBe(1);
    expect(await ctx.versionRepo.count()).toBe(1);
  });

  it('recovers records, identities, versions, and checkpoints after close/reopen (Scenario G)', async () => {
    const dbName = `test-reopen-${(dbCounter += 1)}`;
    const firstCtx = await createTestContext(dbName);
    await firstCtx.service.persistWithCheckpoint(
      buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'),
      {
        schemaVersion: 1,
        sourceId: 'mock',
        scopeId: 'mock-default',
        cursor: 'opaque-cursor-v1',
        highWatermark: '2026-01-15T08:20:00Z',
        lastSeenExternalId: 'mock-record-c',
        lastSuccessfulCollectedAt: '2026-01-15T10:00:00Z',
      },
    );
    closeDatabase(firstCtx.db);

    const reopenedCtx = await createTestContext(dbName);
    activeDb = reopenedCtx.db;

    expect(await reopenedCtx.recordRepo.count()).toBe(3);
    expect(await reopenedCtx.versionRepo.count()).toBe(3);
    const checkpoint = await reopenedCtx.checkpointRepo.get(
      'mock',
      'mock-default',
    );
    expect(checkpoint?.cursor).toBe('opaque-cursor-v1');

    const replay = await reopenedCtx.service.persistBatch(
      buildMockScenarioRecords('duplicate', '2026-01-15T10:30:00Z'),
    );
    expect(replay.inserted).toBe(0);
    expect(replay.unchanged).toBe(3);
  });

  it('rolls back entire transaction and does not advance checkpoint on failure (Scenario H)', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;

    const spy = vi
      .spyOn(ctx.db.recordVersions, 'add')
      .mockRejectedValueOnce(new Error('Simulated version write failure'));

    await expect(
      ctx.service.persistWithCheckpoint(
        buildMockScenarioRecords('initial', '2026-01-15T10:00:00Z'),
        {
          schemaVersion: 1,
          sourceId: 'mock',
          scopeId: 'mock-default',
          cursor: 'should-not-commit',
          highWatermark: '2026-01-15T08:20:00Z',
          lastSeenExternalId: 'mock-record-c',
          lastSuccessfulCollectedAt: '2026-01-15T10:00:00Z',
        },
      ),
    ).rejects.toThrowError(PersistenceError);

    spy.mockRestore();

    expect(await ctx.recordRepo.count()).toBe(0);
    expect(await ctx.identityRepo.count()).toBe(0);
    expect(await ctx.versionRepo.count()).toBe(0);
    expect(await ctx.checkpointRepo.get('mock', 'mock-default')).toBeNull();
  });

  it('protects against stale updates and supports pre-fetch deduplication lookup', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;

    const unknownStatus = await ctx.service.lookupPrefetchStatus({
      sourceId: 'mock',
      scopeId: 'mock-default',
      externalId: 'stale-test-1',
      type: 'news',
      canonicalUrl: 'https://example.com/mock/stale-1',
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: '2026-01-15T10:00:00Z',
      revision: 'r1',
    });
    expect(unknownStatus.status).toBe('unknown');

    await ctx.service.persist({
      sourceId: 'mock',
      externalId: 'stale-test-1',
      identityScope: null,
      type: 'news',
      title: 'Newer Title',
      content: 'Newer content.',
      canonicalUrl: 'https://example.com/mock/stale-1',
      author: null,
      parentId: null,
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: '2026-01-15T10:00:00Z',
      collectedAt: '2026-01-15T10:05:00Z',
      metadata: { isMock: true },
    });

    const staleAttempt = await ctx.service.persist({
      sourceId: 'mock',
      externalId: 'stale-test-1',
      identityScope: null,
      type: 'news',
      title: 'Older Title',
      content: 'Older content.',
      canonicalUrl: 'https://example.com/mock/stale-1',
      author: null,
      parentId: null,
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: '2026-01-15T09:00:00Z',
      collectedAt: '2026-01-15T10:10:00Z',
      metadata: { isMock: true },
    });
    expect(staleAttempt.action).toBe('unchanged');
    expect(staleAttempt.version).toBe(1);

    const knownStatus = await ctx.service.lookupPrefetchStatus({
      sourceId: 'mock',
      scopeId: 'mock-default',
      externalId: 'stale-test-1',
      type: 'news',
      canonicalUrl: 'https://example.com/mock/stale-1',
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: '2026-01-15T10:00:00Z',
      revision: 'r1',
    });
    expect(knownStatus.status).toBe('known');

    const updatedHint = await ctx.service.lookupPrefetchStatus({
      sourceId: 'mock',
      scopeId: 'mock-default',
      externalId: 'stale-test-1',
      type: 'news',
      canonicalUrl: 'https://example.com/mock/stale-1',
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: '2026-01-15T12:00:00Z',
      revision: 'r2',
    });
    expect(updatedHint.status).toBe('potentially-updated');
  });

  it('persists source configurations and validated settings', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;

    await ctx.sourceRepo.upsert({
      sourceId: 'mock',
      enabled: true,
      configuration: { batchSize: 10 },
    });
    const updatedSource = await ctx.sourceRepo.setEnabled('mock', false);
    expect(updatedSource.enabled).toBe(false);

    await ctx.settingsRepo.set('collection.enabled', true);
    expect(
      await ctx.settingsRepo.get('collection.enabled', z.boolean()),
    ).toBe(true);
    expect(
      await ctx.settingsRepo.getOrDefault('missing.key', z.number(), 25),
    ).toBe(25);
  });

  it('keeps distinct source provenance for identical content across sources', async () => {
    const ctx = await createTestContext();
    activeDb = ctx.db;

    const first = await ctx.service.persist({
      sourceId: 'cafef',
      externalId: 'same-1',
      identityScope: null,
      type: 'news',
      title: 'Shared Title',
      content: 'Same body text.',
      canonicalUrl: 'https://example.com/cafef/same-1',
      author: null,
      parentId: null,
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: null,
      collectedAt: '2026-01-15T10:00:00Z',
      metadata: {},
    });

    const second = await ctx.service.persist({
      sourceId: 'fireant',
      externalId: 'same-1',
      identityScope: null,
      type: 'news',
      title: 'Shared Title',
      content: 'Same body text.',
      canonicalUrl: 'https://example.com/fireant/same-1',
      author: null,
      parentId: null,
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: null,
      collectedAt: '2026-01-15T10:00:00Z',
      metadata: {},
    });

    expect(first.recordId).not.toBe(second.recordId);
    expect(await ctx.recordRepo.count()).toBe(2);
    const bySource = await ctx.recordRepo.countBySource();
    expect(bySource['cafef']).toBe(1);
    expect(bySource['fireant']).toBe(1);
  });
});
