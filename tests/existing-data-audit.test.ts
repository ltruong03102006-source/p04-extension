import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSocialStableKey } from '@/core/contracts';
import { ExistingDataAuditEngine } from '@/audit/audit-engine';
import { FinancialCollectorDatabase, closeDatabase, initializeDatabase } from '@/persistence';

const stamp = '2026-12-30T00:00:00.000Z';
let sequence = 0;

describe('ExistingDataAuditEngine dry-run', () => {
  const databases: FinancialCollectorDatabase[] = [];
  afterEach(async () => {
    for (const db of databases.splice(0)) {
      closeDatabase(db);
      await FinancialCollectorDatabase.delete(db.name);
    }
  });

  it('classifies legacy social data for review without changing production stores', async () => {
    const db = new FinancialCollectorDatabase(`audit-dry-run-${++sequence}`);
    await initializeDatabase(db);
    databases.push(db);
    const socialId = buildSocialStableKey({ source: 'telegram', type: 'post', containerId: '-1001', externalId: '42' });
    await db.records.bulkPut([
      {
        schemaVersion: 1, id: socialId, sourceId: 'telegram', externalId: '42', type: 'post',
        title: 'Fixture', content: 'Synthetic record', canonicalUrl: null, author: null, parentId: null,
        publishedAt: null, sourceUpdatedAt: null, firstCollectedAt: stamp, lastCollectedAt: stamp,
        contentHash: 'hash-1', version: 1, metadata: { containerId: '-1001' }, identityScope: '-1001',
      },
      {
        schemaVersion: 1, id: 'cafef:article:1', sourceId: 'cafef', externalId: '1', type: 'news',
        title: 'Fixture news', content: 'Synthetic news', canonicalUrl: 'https://cafef.vn/article-1', author: null, parentId: null,
        publishedAt: stamp, sourceUpdatedAt: null, firstCollectedAt: stamp, lastCollectedAt: stamp,
        contentHash: 'hash-2', version: 1, metadata: {}, identityScope: null,
      },
    ]);
    const before = {
      records: await db.records.toArray(),
      identities: await db.recordIdentities.toArray(),
      versions: await db.recordVersions.toArray(),
      checkpoints: await db.checkpoints.toArray(),
      outbox: await db.outbox.toArray(),
    };
    const engine = new ExistingDataAuditEngine(db, () => stamp);
    const report = await engine.run();
    expect(report).toMatchObject({
      status: 'completed', scannedCount: 2, unscannedCount: 0,
      classifications: { verified: 1, 'needs-review': 1, invalid: 0, unauthorized: 0 },
      reasonCounts: { AUDIT_LEGACY_UNVERIFIED: 1 },
    });
    expect(await db.records.toArray()).toEqual(before.records);
    expect(await db.recordIdentities.toArray()).toEqual(before.identities);
    expect(await db.recordVersions.toArray()).toEqual(before.versions);
    expect(await db.checkpoints.toArray()).toEqual(before.checkpoints);
    expect(await db.outbox.toArray()).toEqual(before.outbox);
  });

  it('uses bounded scans and reports incomplete coverage', async () => {
    const db = new FinancialCollectorDatabase(`audit-bounded-${++sequence}`);
    await initializeDatabase(db);
    databases.push(db);
    for (const id of ['cafef:article:1', 'cafef:article:2']) {
      await db.records.put({
        schemaVersion: 1, id, sourceId: 'cafef', externalId: id, type: 'news',
        title: 'Fixture', content: 'Synthetic', canonicalUrl: `https://cafef.vn/${id}`, author: null,
        parentId: null, publishedAt: null, sourceUpdatedAt: null, firstCollectedAt: stamp,
        lastCollectedAt: stamp, contentHash: id, version: 1, metadata: {}, identityScope: null,
      });
    }
    const engine = new ExistingDataAuditEngine(db, () => stamp);
    expect(await engine.run({ maxRecords: 1 })).toMatchObject({ status: 'partial', scannedCount: 1, unscannedCount: 1 });
  });
});
