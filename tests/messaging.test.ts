import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { MockSourceAdapter } from '@/collectors/adapters/mock';
import { SourceRegistry } from '@/collectors/registry';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import { createMessageRouter } from '@/infrastructure/browser/background-handlers';
import {
  listRecordVersionsDataSchema,
  listRecordsDataSchema,
  listSourcesDataSchema,
  mockCollectionDataSchema,
  storageStatisticsDataSchema,
  storageStatusDataSchema,
  systemStatusDataSchema,
} from '@/infrastructure/messaging';
import {
  DexieFinancialRecordRepository,
  DexieRecordVersionRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  closeDatabase,
  initializeDatabase,
} from '@/persistence';

const TEST_EXTENSION_ID = 'test-extension-id';

let msgDbCounter = 0;

const createTestRouter = async () => {
  const registry = new SourceRegistry();
  registry.register(new MockSourceAdapter());
  const database = new FinancialCollectorDatabase(
    `test-msg-db-${(msgDbCounter += 1)}`,
  );
  const hashService = new WebCryptoHashService();
  const service = new RecordPersistenceService({
    db: database,
    hashService,
    now: () => '2026-01-15T10:00:00Z',
  });
  const route = createMessageRouter({
    registry,
    extensionId: TEST_EXTENSION_ID,
    now: () => '2026-01-15T10:00:00Z',
    persistence: {
      databaseName: database.name,
      schemaVersion: 1,
      ensureReady: () => initializeDatabase(database),
      service,
      recordRepository: new DexieFinancialRecordRepository(database),
      versionRepository: new DexieRecordVersionRepository(database),
    },
  });
  return { route, database };
};

describe('Runtime messaging router', () => {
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

  it('handles system.get_status and sources.list', async () => {
    const { route, database } = await createTestRouter();
    dbs.push(database);

    const statusResp = await route(
      { type: 'system.get_status' },
      { id: TEST_EXTENSION_ID },
    );
    expect(statusResp.ok).toBe(true);
    if (statusResp.ok) {
      const parsed = systemStatusDataSchema.parse(statusResp.data);
      expect(parsed.collectionMode).toBe('mock');
      expect(parsed.environment).toBe('local');
      expect(parsed.registeredSourceCount).toBe(1);
    }

    const sourcesResp = await route(
      { type: 'sources.list' },
      { id: TEST_EXTENSION_ID },
    );
    expect(sourcesResp.ok).toBe(true);
    if (sourcesResp.ok) {
      const parsed = listSourcesDataSchema.parse(sourcesResp.data);
      expect(parsed.sources).toHaveLength(1);
      expect(parsed.sources[0]?.id).toBe('mock');
    }
  });

  it('handles storage status, mock persistence, records query, and version history', async () => {
    const { route, database } = await createTestRouter();
    dbs.push(database);

    const storageStatusResp = await route(
      { type: 'storage.get_status' },
      { id: TEST_EXTENSION_ID },
    );
    expect(storageStatusResp.ok).toBe(true);
    if (storageStatusResp.ok) {
      const parsed = storageStatusDataSchema.parse(storageStatusResp.data);
      expect(parsed.ready).toBe(true);
      expect(parsed.schemaVersion).toBe(1);
    }

    const runResp = await route(
      {
        type: 'collection.mock_run',
        payload: { scenario: 'initial', persist: true },
      },
      { id: TEST_EXTENSION_ID },
    );
    expect(runResp.ok).toBe(true);
    let recordId = '';
    if (runResp.ok) {
      const parsed = mockCollectionDataSchema.parse(runResp.data);
      expect(parsed.persistence?.inserted).toBe(3);
      recordId = parsed.records[0]?.id ?? '';
    }

    const statsResp = await route(
      { type: 'storage.get_statistics' },
      { id: TEST_EXTENSION_ID },
    );
    expect(statsResp.ok).toBe(true);
    if (statsResp.ok) {
      const parsed = storageStatisticsDataSchema.parse(statsResp.data);
      expect(parsed.totalRecords).toBe(3);
      expect(parsed.totalVersions).toBe(3);
    }

    const listResp = await route(
      { type: 'records.list', payload: { offset: 0, limit: 10, order: 'published_desc', verifiedOnly: true } },
      { id: TEST_EXTENSION_ID },
    );
    expect(listResp.ok).toBe(true);
    if (listResp.ok) {
      const parsed = listRecordsDataSchema.parse(listResp.data);
      expect(parsed.total).toBe(3);
      expect(parsed.items).toHaveLength(3);
    }

    const versionsResp = await route(
      { type: 'records.list_versions', payload: { recordId } },
      { id: TEST_EXTENSION_ID },
    );
    expect(versionsResp.ok).toBe(true);
    if (versionsResp.ok) {
      const parsed = listRecordVersionsDataSchema.parse(versionsResp.data);
      expect(parsed.versions).toHaveLength(1);
    }
  });

  it('rejects unknown message type, invalid payload, and unauthorized sender', async () => {
    const { route, database } = await createTestRouter();
    dbs.push(database);

    const unknownResponse = await route(
      { type: 'unknown.action' },
      { id: TEST_EXTENSION_ID },
    );
    expect(unknownResponse.ok).toBe(false);
    if (!unknownResponse.ok) {
      expect(unknownResponse.error.category).toBe('VALIDATION_ERROR');
    }

    const invalidPayloadResponse = await route(
      { type: 'collection.mock_run', payload: { limit: -5 } },
      { id: TEST_EXTENSION_ID },
    );
    expect(invalidPayloadResponse.ok).toBe(false);
    if (!invalidPayloadResponse.ok) {
      expect(invalidPayloadResponse.error.category).toBe('VALIDATION_ERROR');
    }

    const wrongExtension = await route(
      { type: 'system.get_status' },
      { id: 'other-extension-id' },
    );
    expect(wrongExtension.ok).toBe(false);
    if (!wrongExtension.ok) {
      expect(wrongExtension.error.category).toBe('PERMISSION_DENIED');
    }

    const webTabSender = await route(
      { type: 'collection.mock_run' },
      {
        id: TEST_EXTENSION_ID,
        tab: { id: 10 },
        url: 'https://example.com/untrusted',
      },
    );
    expect(webTabSender.ok).toBe(false);
    if (!webTabSender.ok) {
      expect(webTabSender.error.category).toBe('PERMISSION_DENIED');
    }
  });
});
