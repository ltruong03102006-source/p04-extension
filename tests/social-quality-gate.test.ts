import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { z } from 'zod';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
  SocialDataQualityGate,
} from '@/collectors/social';
import { buildSocialStableKey, socialRecordSchema, type SocialRecord } from '@/core/contracts';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieSocialQuarantineRepository,
  DexieSettingsRepository,
  FinancialCollectorDatabase,
  closeDatabase,
  initializeDatabase,
  RecordPersistenceService,
} from '@/persistence';

const evaluatedAt = '2026-12-30T00:00:00.000Z';
const context = {
  source: 'telegram' as const,
  scopeId: '-1001',
  runId: 'run-1',
  evaluatedAt,
};

const makeRecord = (changes: Partial<SocialRecord> = {}): SocialRecord => {
  const identity = {
    source: 'telegram' as const,
    type: 'message' as const,
    containerId: '-1001',
    externalId: '42',
  };
  return socialRecordSchema.parse({
    id: buildSocialStableKey(identity),
    schemaVersion: 1,
    source: 'telegram',
    type: 'message',
    externalId: '42',
    containerId: '-1001',
    containerName: 'Test channel',
    content: 'VCB',
    parentId: null,
    rootId: '42',
    publishedAt: null,
    updatedAt: null,
    collectedAt: evaluatedAt,
    sourceUrl: null,
    collectionMethod: 'official-api',
    identityConfidence: 'high',
    metadata: {},
    ...changes,
  });
};

describe('social quality gate and isolated quarantine', () => {
  const databases: FinancialCollectorDatabase[] = [];
  afterEach(async () => {
    for (const database of databases.splice(0)) {
      const name = database.name;
      closeDatabase(database);
      await FinancialCollectorDatabase.delete(name);
    }
  });

  it('accepts short Vietnamese content with missing publishedAt and valid media-only content', () => {
    const gate = new SocialDataQualityGate();
    expect(gate.evaluate(makeRecord(), context).decision).toBe('accepted');
    expect(gate.evaluate(makeRecord({ content: null, metadata: { hasMedia: true } }), context).decision).toBe('accepted');
    expect(gate.evaluate(makeRecord({ content: 'Like' }), context).decision).toBe('accepted');
  });

  it.each([' ', '\u200b', '\t\n'])('quarantines an effectively blank external identity: %j', (externalId) => {
    const candidate = makeRecord({
      externalId,
      id: buildSocialStableKey({
        source: 'telegram', type: 'message', containerId: '-1001', externalId,
      }),
    });
    const result = new SocialDataQualityGate().evaluate(candidate, context);
    expect(result.decision).toBe('quarantined');
    expect(result.reasons).toContain('MISSING_IDENTITY');
  });

  it('rejects cross-scope parent keys even if the expected scope appears in the external ID', () => {
    const candidate = makeRecord({
      type: 'comment', id: 'telegram:comment:-1001:42',
      parentId: 'telegram:post:-9999:prefix:-1001:123',
    });
    const result = new SocialDataQualityGate().evaluate(candidate, context);
    expect(result.decision).toBe('rejected');
    expect(result.reasons).toContain('PARENT_MISMATCH');
  });

  it.each(['telegram:post:-1001:', 'telegram:post:-1001:  ', 'telegram:post:-1001:unresolved'])(
    'quarantines an incomplete parent identity: %s', (parentId) => {
      const candidate = makeRecord({ type: 'comment', id: 'telegram:comment:-1001:42', parentId });
      const result = new SocialDataQualityGate().evaluate(candidate, context);
      expect(result.decision).toBe('quarantined');
      expect(result.reasons).toContain('UNVERIFIED_PARENT');
    },
  );

  it.each(['https://', 'https://user:secret@example.test/image.jpg', 'javascript:alert(1)'])(
    'does not accept invalid media-only content: %s', (url) => {
      const gate = new SocialDataQualityGate();
      const result = gate.evaluate(makeRecord({ content: null, metadata: { imageUrls: [url], hasMedia: true } }), context);
      expect(result.decision).toBe('rejected');
      expect(result.reasons).toContain('EMPTY_CONTENT');
      expect(gate.evaluate(makeRecord({ content: null, metadata: { imageUrls: ['https://example.test/image.jpg'] } }), context).decision).toBe('accepted');
    },
  );

  it('rejects empty content and proven navigation labels', () => {
    const gate = new SocialDataQualityGate();
    expect(gate.evaluate(makeRecord({ content: '\u200b  ' }), context).reasons).toContain('EMPTY_CONTENT');
    expect(gate.evaluate(makeRecord({ content: 'Like', metadata: { elementRole: 'button' } }), context).reasons).toContain('UI_NOISE_DETECTED');
  });

  it('accepts valid Facebook and Zalo candidates while quarantining uncertain relationships', () => {
    const gate = new SocialDataQualityGate();
    const facebookPost = makeRecord({
      id: 'facebook:post:page-1:42',
      source: 'facebook',
      type: 'post',
      containerId: 'page-1',
      collectionMethod: 'dom',
      content: 'Cảm ơn',
    });
    const facebookContext = { ...context, source: 'facebook' as const, scopeId: 'page-1' };
    expect(gate.evaluate(facebookPost, facebookContext).decision).toBe('accepted');
    const facebookComment = makeRecord({
      ...facebookPost,
      id: 'facebook:comment:page-1:43',
      type: 'comment',
      externalId: '43',
      parentId: facebookPost.id,
      content: 'VCB',
    });
    expect(gate.evaluate(facebookComment, facebookContext).decision).toBe('accepted');
    expect(gate.evaluate({ ...facebookComment, parentId: null }, facebookContext).decision).toBe('quarantined');

    const zaloMessage = makeRecord({
      id: 'zalo:message:g1:42',
      source: 'zalo',
      containerId: 'g1',
      collectionMethod: 'dom',
      content: 'Xin chào',
    });
    expect(gate.evaluate(zaloMessage, { ...context, source: 'zalo', scopeId: 'g1' }).decision).toBe('accepted');
    expect(gate.evaluate(zaloMessage, context).decision).toBe('rejected');
  });

  it('quarantines unverified identity and deduplicates observations without production writes', async () => {
    const database = new FinancialCollectorDatabase('quality-quarantine-test');
    await initializeDatabase(database);
    databases.push(database);
    const gate = new SocialDataQualityGate();
    const record = makeRecord({ externalId: null, identityConfidence: 'low' });
    const result = gate.evaluate(record, context);
    expect(result.decision).toBe('quarantined');
    const repository = new DexieSocialQuarantineRepository(database, new WebCryptoHashService());
    await repository.store(record, result);
    await repository.store(record, result);
    expect(await repository.count()).toBe(1);
    expect((await database.socialQuarantine.toArray())[0]?.observationCount).toBe(2);
    expect(await database.records.count()).toBe(0);
    expect(await database.outbox.count()).toBe(0);
  });

  it('keeps quarantine identity distinct by record type while deduplicating repeated observations', async () => {
    const database = new FinancialCollectorDatabase('quality-quarantine-type-test');
    await initializeDatabase(database);
    databases.push(database);
    const gate = new SocialDataQualityGate();
    const repository = new DexieSocialQuarantineRepository(database, new WebCryptoHashService());
    for (const type of ['post', 'comment'] as const) {
      const candidate = makeRecord({ type, id: `telegram:${type}:-1001:42`, identityConfidence: 'low' });
      const result = gate.evaluate(candidate, context);
      expect(result.decision).toBe('quarantined');
      await repository.store(candidate, result);
      await repository.store(candidate, result);
    }
    expect(await repository.count()).toBe(2);
    const rows = await database.socialQuarantine.toArray();
    expect(rows.map((item) => item.observationCount)).toEqual([2, 2]);
    const row = rows[0];
    if (!row) throw new Error('Expected quarantine record');
    const legacy = { ...row, quarantineId: 'sq_v1_legacy-fixture', policyVersion: 1 };
    await database.socialQuarantine.put(legacy);
    await repository.store(makeRecord({ identityConfidence: 'low' }), gate.evaluate(makeRecord({ identityConfidence: 'low' }), context));
    expect(await database.socialQuarantine.get(legacy.quarantineId)).toEqual(legacy);
    expect(await repository.count()).toBe(4);
    expect(await database.records.count()).toBe(0);
    expect(await database.outbox.count()).toBe(0);
  });

  it('isolates accepted, rejected, quarantined and unauthorized records in one ingestion', async () => {
    const database = new FinancialCollectorDatabase('quality-mixed-batch-test');
    await initializeDatabase(database);
    databases.push(database);
    const registry = new AuthorizedSocialTargetRegistry();
    registry.register({
      source: 'telegram',
      containerId: '-1001',
      containerType: 'channel',
      displayName: 'Test channel',
      enabled: true,
      scopeVerified: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      collectionStatus: 'ready',
    });
    const hashService = new WebCryptoHashService();
    const quarantine = new DexieSocialQuarantineRepository(database, hashService);
    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry: registry, quarantine,
      persistence: new RecordPersistenceService({ db: database, hashService }),
    });
    const result = await ingestor.ingest([
      makeRecord(),
      makeRecord({ id: 'telegram:message:-1001:43', externalId: '43', content: '  ' }),
      makeRecord({ id: 'telegram:message:-1001:44', externalId: '44', identityConfidence: 'low' }),
      makeRecord({ id: 'telegram:message:-9999:45', externalId: '45', containerId: '-9999' }),
    ], 'telegram', 'official-api', evaluatedAt, '-1001');
    expect(result).toMatchObject({ acceptedCount: 1, rejectedCount: 2, quarantinedCount: 1, insertedCount: 1, failedCount: 0 });
    expect(await database.records.count()).toBe(1);
    expect(await database.outbox.count()).toBe(1);
    expect(await quarantine.count()).toBe(1);
  });

  it('routes authorized candidates through quarantine and never quarantines unauthorized candidates', async () => {
    const database = new FinancialCollectorDatabase('quality-ingestion-test');
    await initializeDatabase(database);
    databases.push(database);
    const registry = new AuthorizedSocialTargetRegistry();
    registry.register({
      source: 'telegram',
      containerId: '-1001',
      containerType: 'channel',
      displayName: 'Test channel',
      enabled: true,
      scopeVerified: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      collectionStatus: 'ready',
    });
    const quarantine = new DexieSocialQuarantineRepository(database, new WebCryptoHashService());
    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry: registry,
      quarantine,
      persistence: new RecordPersistenceService({
        db: database,
        hashService: new WebCryptoHashService(),
      }),
    });
    const candidate = makeRecord({ externalId: null, identityConfidence: 'low' });
    const first = await ingestor.ingest([candidate], 'telegram', 'official-api', evaluatedAt);
    const second = await ingestor.ingest([candidate], 'telegram', 'official-api', evaluatedAt);
    expect(first.quarantinedCount).toBe(1);
    expect(second.quarantinedCount).toBe(0);
    expect(second.duplicateCount).toBe(1);
    expect(first.insertedCount).toBe(0);
    expect(await quarantine.count()).toBe(1);
    expect(await database.records.count()).toBe(0);
    expect(await database.outbox.count()).toBe(0);

    registry.register({
      source: 'telegram',
      containerId: '-1001',
      containerType: 'channel',
      displayName: 'Test channel',
      enabled: false,
      scopeVerified: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      collectionStatus: 'disabled',
    });
    const denied = await ingestor.ingest([candidate], 'telegram', 'official-api', evaluatedAt);
    expect(denied.rejectedCount).toBe(1);
    expect(await quarantine.count()).toBe(1);
  });

  it('adds quarantine storage without removing existing database rows', async () => {
    const name = 'quality-migration-test';
    const legacy = new Dexie(name);
    legacy.version(3).stores({
      records: 'id',
      outbox: 'eventId',
      settings: 'key',
    });
    await legacy.open();
    await legacy.table('records').put({ id: 'legacy-record' });
    await legacy.table('outbox').put({ eventId: 'legacy-event' });
    legacy.close();

    const database = new FinancialCollectorDatabase(name);
    await initializeDatabase(database);
    databases.push(database);
    expect(await database.records.count()).toBe(1);
    expect(await database.outbox.count()).toBe(1);
    expect(await database.socialQuarantine.count()).toBe(0);
  });

  it('rejects a production write when authorization is revoked during validation', async () => {
    const database = new FinancialCollectorDatabase('quality-revocation-test');
    await initializeDatabase(database);
    databases.push(database);
    const settings = new DexieSettingsRepository(database);
    await settings.set('social.allowed', true);
    const registry = new AuthorizedSocialTargetRegistry();
    registry.register({
      source: 'telegram',
      containerId: '-1001',
      containerType: 'channel',
      displayName: 'Test channel',
      enabled: true,
      scopeVerified: true,
      preferredMethod: 'official-api',
      permissionStatus: 'authorized',
      collectionStatus: 'ready',
    });
    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry: registry,
      quarantine: new DexieSocialQuarantineRepository(database, new WebCryptoHashService()),
      persistence: new RecordPersistenceService({
        db: database,
        hashService: new WebCryptoHashService(),
      }),
      authorizeAtCommit: async () => {
        await settings.set('social.allowed', false);
        return true;
      },
      transactionalAuthorizationCheck: () => async () =>
        (await settings.get('social.allowed', z.boolean())) === true,
    });
    const result = await ingestor.ingest([makeRecord()], 'telegram', 'official-api', evaluatedAt);
    expect(result.failedCount).toBe(1);
    expect(result.insertedCount).toBe(0);
    expect(await database.records.count()).toBe(0);
    expect(await database.outbox.count()).toBe(0);
    await settings.set('social.allowed', true);
    const uncertain = makeRecord({ externalId: null, identityConfidence: 'low' });
    const quarantineAttempt = await ingestor.ingest([uncertain], 'telegram', 'official-api', evaluatedAt);
    expect(quarantineAttempt.failedCount).toBe(1);
    expect(await database.socialQuarantine.count()).toBe(0);
  });
});
