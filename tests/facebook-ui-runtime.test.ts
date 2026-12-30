import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthorizedSocialTargetRegistry } from '@/collectors/social';
import { createFacebookMessageHandler } from '@/infrastructure/browser/facebook-handlers';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import {
  DexieFinancialRecordRepository,
  DexieSettingsRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const TEST_EXT_ID = 'fb-test-ext-id';
const TRUSTED_SENDER = {
  id: TEST_EXT_ID,
  url: `chrome-extension://${TEST_EXT_ID}/sidepanel.html`,
};

let dbSeq = 0;

describe('Phase 9.4 Facebook monitoring & configuration runtime handlers', () => {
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

  it('rejects untrusted senders and reports officialApiStatus unavailable', async () => {
    const db = new FinancialCollectorDatabase(`test-fb-ui-${(dbSeq += 1)}`);
    await initializeDatabase(db);
    dbs.push(db);

    const handler = createFacebookMessageHandler({
      extensionId: TEST_EXT_ID,
      targetRegistry: new AuthorizedSocialTargetRegistry(),
      settingsRepository: new DexieSettingsRepository(db),
      recordRepository: new DexieFinancialRecordRepository(db),
      ensureDatabaseReady: () => initializeDatabase(db),
    });

    const untrusted = await handler(
      { type: 'facebook.get_status' },
      { id: 'evil-ext', url: 'https://evil.example' },
    );
    expect(untrusted).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED_SENDER' },
    });

    const status = await handler(
      { type: 'facebook.get_status' },
      TRUSTED_SENDER,
    );
    expect(status).toMatchObject({
      ok: true,
      data: {
        enabled: true,
        officialApiStatus: 'unavailable',
        recordCount: 0,
        targets: [],
      },
    });
  });

  it('persists target configuration safely and keeps collected records when removing targets', async () => {
    const db = new FinancialCollectorDatabase(`test-fb-ui-${(dbSeq += 1)}`);
    await initializeDatabase(db);
    dbs.push(db);

    const persistence = new RecordPersistenceService({
      db,
      hashService: new WebCryptoHashService(),
      now: () => '2026-12-29T08:43:00.000Z',
    });
    const recordRepo = new DexieFinancialRecordRepository(db);
    const handler = createFacebookMessageHandler({
      extensionId: TEST_EXT_ID,
      targetRegistry: new AuthorizedSocialTargetRegistry(),
      settingsRepository: new DexieSettingsRepository(db),
      recordRepository: recordRepo,
      ensureDatabaseReady: () => initializeDatabase(db),
    });

    const added = await handler(
      {
        type: 'facebook.upsert_target',
        payload: {
          containerId: 'group-123',
          containerType: 'group',
          displayName: 'Nhóm Chứng Khoán',
          enabled: false,
        },
      },
      TRUSTED_SENDER,
    );
    expect(added).toMatchObject({
      ok: true,
      data: {
        targets: [
          {
            containerId: 'group-123',
            permissionStatus: 'authorized',
            scopeVerified: true,
          },
        ],
      },
    });

    await persistence.persist({
      sourceId: 'facebook',
      externalId: 'pfbid02Test',
      identityScope: 'group-123',
      type: 'post',
      title: 'Nhóm Chứng Khoán',
      content: 'Fixture post persisted in DB',
      canonicalUrl: null,
      author: null,
      parentId: null,
      publishedAt: null,
      sourceUpdatedAt: null,
      collectedAt: '2026-12-29T08:43:00.000Z',
      metadata: {},
    });

    const removed = await handler(
      {
        type: 'facebook.remove_target',
        payload: { containerId: 'group-123' },
      },
      TRUSTED_SENDER,
    );
    expect(removed).toMatchObject({
      ok: true,
      data: {
        recordCount: 1,
      },
    });
    expect(await recordRepo.count('facebook')).toBe(1);
  });
});
