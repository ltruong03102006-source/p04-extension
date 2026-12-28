import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { MockSourceAdapter } from '@/collectors/adapters/mock';
import { SourceRegistry } from '@/collectors/registry';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import { createMessageRouter } from '@/infrastructure/browser/background-handlers';
import {
  DATABASE_NAME,
  DATABASE_SCHEMA_VERSION,
  DexieFinancialRecordRepository,
  DexieRecordVersionRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  initializeDatabase,
} from '@/persistence';

export default defineBackground(() => {
  const registry = new SourceRegistry();
  registry.register(new MockSourceAdapter());

  const database = new FinancialCollectorDatabase(DATABASE_NAME);
  const hashService = new WebCryptoHashService();
  const recordRepository = new DexieFinancialRecordRepository(database);
  const versionRepository = new DexieRecordVersionRepository(database);
  const persistenceService = new RecordPersistenceService({
    db: database,
    hashService,
  });

  const routeMessage = createMessageRouter({
    registry,
    extensionId: browser.runtime.id,
    persistence: {
      databaseName: DATABASE_NAME,
      schemaVersion: DATABASE_SCHEMA_VERSION,
      ensureReady: () => initializeDatabase(database),
      service: persistenceService,
      recordRepository,
      versionRepository,
    },
  });

  browser.runtime.onInstalled.addListener(() => {
    return;
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void routeMessage(message, {
      id: sender.id,
      url: sender.url,
      tab: sender.tab ? { id: sender.tab.id } : undefined,
    }).then((response) => {
      sendResponse(response);
    });
    return true;
  });
});
