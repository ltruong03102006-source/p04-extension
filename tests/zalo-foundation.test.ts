import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ZALO_SOCIAL_CAPABILITIES,
  ZaloDomGroupCollector,
  isZaloWebUrl,
  normalizeZaloGroupMessage,
} from '@/collectors/adapters/zalo';
import {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
} from '@/collectors/social';
import { createZaloMessageHandler } from '@/infrastructure/browser/zalo-handlers';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieFinancialRecordRepository,
  DexieSettingsRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const TEST_EXT_ID = 'zalo-test-ext-id';
const TRUSTED_SENDER = {
  id: TEST_EXT_ID,
  url: `chrome-extension://${TEST_EXT_ID}/sidepanel.html`,
};
const COLLECTED_AT = '2026-12-29T09:21:00.000Z';

let dbSeq = 0;

describe('Phase 9.6 Zalo group collection foundation', () => {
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

  it('allows only HTTPS chat.zalo.me URLs and rejects missing groupId or messageId', () => {
    expect(isZaloWebUrl('https://chat.zalo.me/')).toBe(true);
    expect(isZaloWebUrl('http://chat.zalo.me/')).toBe(false);
    expect(isZaloWebUrl('https://evil.example/chat.zalo.me')).toBe(false);

    expect(
      normalizeZaloGroupMessage(
        {
          externalMessageId: null,
          groupId: 'grp-1',
          groupName: 'Nhóm Zalo',
          content: 'Missing message ID',
          publishedAt: null,
          updatedAt: null,
          replyToMessageId: null,
          sharedLinks: [],
          hasMedia: false,
        },
        { collectedAt: COLLECTED_AT, selectorProfile: 'fixture-unverified' },
      ),
    ).toBeNull();

    expect(
      normalizeZaloGroupMessage(
        {
          externalMessageId: 'msg-1',
          groupId: null,
          groupName: 'Nhóm Zalo',
          content: 'Missing group ID',
          publishedAt: null,
          updatedAt: null,
          replyToMessageId: null,
          sharedLinks: [],
          hasMedia: false,
        },
        { collectedAt: COLLECTED_AT, selectorProfile: 'fixture-unverified' },
      ),
    ).toBeNull();
  });

  it('persists messages for explicitly authorized group targets', async () => {
    expect(ZALO_SOCIAL_CAPABILITIES.recordTypes).toEqual(['message']);

    const db = new FinancialCollectorDatabase(`test-zalo-${(dbSeq += 1)}`);
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => COLLECTED_AT,
    });
    const registry = new AuthorizedSocialTargetRegistry();
    for (const grp of ['grp-1', 'grp-2']) {
      registry.register({
        source: 'zalo',
        containerId: grp,
        containerType: 'group',
        displayName: `Group ${grp}`,
        enabled: true,
        scopeVerified: true,
        preferredMethod: 'dom',
        permissionStatus: 'authorized',
        collectionStatus: 'ready',
      });
    }

    const ingestor = new BoundedSocialEventIngestor({
      targetRegistry: registry,
      persistence,
    });

    const msgA = normalizeZaloGroupMessage(
      {
        externalMessageId: '100',
        groupId: 'grp-1',
        groupName: 'Group 1',
        content: 'Cùng nội dung',
        publishedAt: null,
        updatedAt: null,
        replyToMessageId: null,
        sharedLinks: [],
        hasMedia: false,
      },
      { collectedAt: COLLECTED_AT, selectorProfile: 'fixture-unverified' },
    )!;
    const msgB = normalizeZaloGroupMessage(
      {
        externalMessageId: '100',
        groupId: 'grp-2',
        groupName: 'Group 2',
        content: 'Cùng nội dung',
        publishedAt: null,
        updatedAt: null,
        replyToMessageId: null,
        sharedLinks: [],
        hasMedia: false,
      },
      { collectedAt: COLLECTED_AT, selectorProfile: 'fixture-unverified' },
    )!;
    const msgC = normalizeZaloGroupMessage(
      {
        externalMessageId: '101',
        groupId: 'grp-1',
        groupName: 'Group 1',
        content: 'Cùng nội dung',
        publishedAt: null,
        updatedAt: null,
        replyToMessageId: '100',
        sharedLinks: [],
        hasMedia: false,
      },
      { collectedAt: COLLECTED_AT, selectorProfile: 'fixture-unverified' },
    )!;

    expect(msgA.id).not.toBe(msgB.id);
    expect(msgA.id).not.toBe(msgC.id);
    expect(msgC.parentId).toBe(msgA.id);

    const res = await ingestor.ingest(
      [msgA, msgB, msgC],
      'zalo',
      'dom',
      COLLECTED_AT,
    );
    expect(res.insertedCount).toBe(3);
    expect(res.rejectedCount).toBe(0);

    const repo = new DexieFinancialRecordRepository(db);
    expect(await repo.count('zalo')).toBe(3);
  });

  it('keeps Zalo scope unverified by default and rejects untrusted senders', async () => {
    const db = new FinancialCollectorDatabase(`test-zalo-ui-${(dbSeq += 1)}`);
    await initializeDatabase(db);
    dbs.push(db);

    const registry = new AuthorizedSocialTargetRegistry();
    const disabledTarget = registry.register({
      source: 'zalo',
      containerId: 'grp-1',
      containerType: 'group',
      displayName: 'Nhóm 1',
      enabled: false,
      preferredMethod: 'dom',
      permissionStatus: 'authorization_required',
      collectionStatus: 'disabled',
    });

    const collector = new ZaloDomGroupCollector({
      targetRegistry: registry,
      readVisibleMessages: async () => {
        throw new Error('should not read when disabled');
      },
    });
    expect(await collector.collectVisible(disabledTarget)).toEqual([]);

    const handler = createZaloMessageHandler({
      extensionId: TEST_EXT_ID,
      targetRegistry: registry,
      settingsRepository: new DexieSettingsRepository(db),
      recordRepository: new DexieFinancialRecordRepository(db),
      ensureDatabaseReady: () => initializeDatabase(db),
    });

    const untrusted = await handler(
      { type: 'zalo.get_status' },
      { id: 'evil-ext', url: 'https://evil.example' },
    );
    expect(untrusted).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED_SENDER' },
    });

    const status = await handler({ type: 'zalo.get_status' }, TRUSTED_SENDER);
    expect(status).toMatchObject({
      ok: true,
      data: {
        enabled: true,
        officialApiStatus: 'unavailable',
        domParserStatus: 'available',
        recordCount: 0,
      },
    });
  });
});
