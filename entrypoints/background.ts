import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { CafefSourceAdapter } from '@/collectors/adapters/cafef';
import {
  FireAntAuthProvider,
  FireantSourceAdapter,
} from '@/collectors/adapters/fireant';
import { MockSourceAdapter } from '@/collectors/adapters/mock';
import { Money24hSourceAdapter } from '@/collectors/adapters/money24h';
import { ConcurrencyManager } from '@/collectors/concurrency';
import {
  CollectionLifecycleManager,
  CollectionOrchestrator,
} from '@/collectors/orchestrator';
import { DEFAULT_COLLECTION_CONFIG } from '@/collectors/policies';
import { SourceRateLimiter } from '@/collectors/rate-limit';
import { SourceRegistry } from '@/collectors/registry';
import { CollectionScheduler } from '@/collectors/scheduler';
import { SourceWorker } from '@/collectors/workers';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import { FileExportSink } from '@/delivery/sinks';
import {
  TelegramBotClient,
  TelegramPublicSourceAdapter,
  TelegramSourceAdapter,
} from '@/collectors/adapters/telegram';
import {
  ChromeSessionCredentialStore,
  TelegramSessionTokenStore,
} from '@/infrastructure/auth';
import { WebCryptoHashService } from '@/infrastructure/crypto';
import { ChromeFileDownloader } from '@/infrastructure/delivery';
import {
  AuthorizedSocialTargetRegistry,
  BoundedSocialEventIngestor,
} from '@/collectors/social';
import { createMessageRouter } from '@/infrastructure/browser/background-handlers';
import { createFacebookMessageHandler } from '@/infrastructure/browser/facebook-handlers';
import { createTelegramMessageHandler } from '@/infrastructure/browser/telegram-handlers';
import { createZaloMessageHandler } from '@/infrastructure/browser/zalo-handlers';
import { socialDomEventMessageSchema } from '@/infrastructure/messaging';
import {
  COLLECTION_ALARM_NAME,
  ChromeAlarmScheduler,
} from '@/infrastructure/scheduling';
import {
  DATABASE_NAME,
  DATABASE_SCHEMA_VERSION,
  DexieCheckpointRepository,
  DexieCollectionRunRepository,
  DexieDeliveryStateRepository,
  DexieExportBatchRepository,
  DexieFinancialRecordRepository,
  DexieOutboxRepository,
  DexieRecordVersionRepository,
  DexieSettingsRepository,
  DexieSourceStateRepository,
  FinancialCollectorDatabase,
  RecordPersistenceService,
  initializeDatabase,
} from '@/persistence';
import { MOCK_DEFAULT_SCOPE_ID } from '@/shared/constants/app';

export default defineBackground(() => {
  const downloader = new ChromeFileDownloader();
  const fireAntAuth = new FireAntAuthProvider({
    credentialStore: new ChromeSessionCredentialStore(),
  });

  const registry = new SourceRegistry();
  registry.register(new MockSourceAdapter());
  registry.register(new CafefSourceAdapter({ seedSymbols: ['MWG'] }));
  registry.register(new FireantSourceAdapter({ authProvider: fireAntAuth }));
  registry.register(new Money24hSourceAdapter());
  registry.register(new TelegramPublicSourceAdapter());

  const database = new FinancialCollectorDatabase(DATABASE_NAME);
  const hashService = new WebCryptoHashService();
  const recordRepository = new DexieFinancialRecordRepository(database);
  const versionRepository = new DexieRecordVersionRepository(database);
  const checkpointRepository = new DexieCheckpointRepository(database);
  const sourceStateRepository = new DexieSourceStateRepository(database);
  const runRepository = new DexieCollectionRunRepository(database);
  const settingsRepository = new DexieSettingsRepository(database);
  const outboxRepository = new DexieOutboxRepository(database);
  const deliveryStateRepository = new DexieDeliveryStateRepository(database);
  const exportBatchRepository = new DexieExportBatchRepository(database);
  const persistenceService = new RecordPersistenceService({
    db: database,
    hashService,
  });

  const fileSink = new FileExportSink({ downloader, format: 'json' });
  const dispatcher = new DeliveryDispatcher({
    outboxRepository,
    deliveryStateRepository,
    exportBatchRepository,
    recordRepository,
    fileSink,
    downloader,
  });

  const alarmScheduler = new ChromeAlarmScheduler(COLLECTION_ALARM_NAME);
  const scheduler = new CollectionScheduler({
    alarmScheduler,
    listStates: () => sourceStateRepository.list(),
    defaultPollingIntervalMs:
      DEFAULT_COLLECTION_CONFIG.defaultPollingIntervalMs,
  });
  const rateLimiter = new SourceRateLimiter(DEFAULT_COLLECTION_CONFIG);
  const concurrency = new ConcurrencyManager(DEFAULT_COLLECTION_CONFIG);
  const worker = new SourceWorker({
    registry,
    persistence: persistenceService,
    checkpointRepository,
    sourceStateRepository,
    runRepository,
    rateLimiter,
    config: DEFAULT_COLLECTION_CONFIG,
  });
  const orchestrator = new CollectionOrchestrator({
    registry,
    worker,
    concurrency,
    scheduler,
    checkpointRepository,
    sourceStateRepository,
    runRepository,
    config: DEFAULT_COLLECTION_CONFIG,
    defaultScopeId: MOCK_DEFAULT_SCOPE_ID,
  });
  const lifecycle = new CollectionLifecycleManager({
    orchestrator,
    scheduler,
    settingsRepository,
    sourceStateRepository,
    runRepository,
    defaultScopeId: MOCK_DEFAULT_SCOPE_ID,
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
    lifecycle,
    delivery: {
      dispatcher,
      outboxRepository,
    },
    fireAntAuth,
  });

  const socialTargetRegistry = new AuthorizedSocialTargetRegistry();
  const socialIngestor = new BoundedSocialEventIngestor({
    targetRegistry: socialTargetRegistry,
    persistence: persistenceService,
  });
  const telegramTokenStore = new TelegramSessionTokenStore();
  const telegramClient = new TelegramBotClient({
    tokenProvider: telegramTokenStore,
  });
  const telegramAdapter = new TelegramSourceAdapter({
    client: telegramClient,
    targetRegistry: socialTargetRegistry,
    ingestor: socialIngestor,
    checkpointRepository,
  });
  const routeTelegramMessage = createTelegramMessageHandler({
    extensionId: browser.runtime.id,
    tokenStore: telegramTokenStore,
    client: telegramClient,
    adapter: telegramAdapter,
    targetRegistry: socialTargetRegistry,
    settingsRepository,
    recordRepository,
    ensureDatabaseReady: () => initializeDatabase(database),
  });
  const routeFacebookMessage = createFacebookMessageHandler({
    extensionId: browser.runtime.id,
    targetRegistry: socialTargetRegistry,
    settingsRepository,
    recordRepository,
    ensureDatabaseReady: () => initializeDatabase(database),
  });
  const routeZaloMessage = createZaloMessageHandler({
    extensionId: browser.runtime.id,
    targetRegistry: socialTargetRegistry,
    settingsRepository,
    recordRepository,
    ensureDatabaseReady: () => initializeDatabase(database),
  });

  browser.runtime.onInstalled.addListener(() => {
    void initializeDatabase(database).then(() => lifecycle.handleStartup());
  });

  browser.runtime.onStartup.addListener(() => {
    void initializeDatabase(database).then(() =>
      Promise.all([
        lifecycle.handleStartup(),
        dispatcher.recoverInterrupted(),
      ]),
    );
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === COLLECTION_ALARM_NAME) {
      void initializeDatabase(database).then(() => lifecycle.handleAlarm());
    }
  });

  browser.downloads.onChanged.addListener((delta) => {
    const state = delta.state?.current;
    if (state === 'complete' || state === 'interrupted') {
      void initializeDatabase(database).then(() =>
        dispatcher.reconcileDownloadState(
          delta.id,
          state,
          delta.error?.current ?? null,
        ),
      );
    }
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const parsedSocial = socialDomEventMessageSchema.safeParse(message);
    if (parsedSocial.success) {
      const { source, containerId, events } = parsedSocial.data.payload;
      const fromTelegramTab =
        source === 'telegram' &&
        containerId.startsWith('-') &&
        sender.id === browser.runtime.id &&
        typeof sender.url === 'string' &&
        sender.url.startsWith('https://web.telegram.org/');
      const fromFacebookTab =
        source === 'facebook' &&
        sender.id === browser.runtime.id &&
        typeof sender.url === 'string' &&
        sender.url.startsWith('https://www.facebook.com/');
      const fromZaloTab =
        source === 'zalo' &&
        containerId.startsWith('g') &&
        sender.id === browser.runtime.id &&
        typeof sender.url === 'string' &&
        sender.url.startsWith('https://chat.zalo.me/');

      if (fromTelegramTab || fromFacebookTab || fromZaloTab) {
        void initializeDatabase(database)
          .then(() => {
            if (fromTelegramTab) {
              socialTargetRegistry.register({
                source: 'telegram',
                containerId,
                containerType: containerId.startsWith('-100')
                  ? 'channel'
                  : 'group',
                displayName: events[0]?.containerName ?? containerId,
                enabled: true,
                preferredMethod: 'dom',
                permissionStatus: 'authorized',
                collectionStatus: 'collecting',
              });
            } else if (fromZaloTab) {
              socialTargetRegistry.register({
                source: 'zalo',
                containerId,
                containerType: 'group',
                displayName: events[0]?.containerName ?? containerId,
                enabled: true,
                preferredMethod: 'dom',
                permissionStatus: 'authorized',
                collectionStatus: 'collecting',
              });
            } else {
              socialTargetRegistry.register({
                source: 'facebook',
                containerId,
                containerType: sender.url?.includes('/groups/')
                  ? 'group'
                  : 'page',
                displayName: events[0]?.containerName ?? containerId,
                enabled: true,
                preferredMethod: 'dom',
                permissionStatus: 'authorized',
                collectionStatus: 'collecting',
              });
            }
            return socialIngestor.ingest(
              events,
              source,
              'dom',
              new Date().toISOString(),
            );
          })
          .then((result) => {
            sendResponse({
              ok: true,
              data: {
                acceptedCount: result.acceptedCount,
                rejectedCount: result.rejectedCount,
                duplicateCount: result.duplicateCount,
                insertedCount: result.insertedCount,
                updatedCount: result.updatedCount,
                unchangedCount: result.unchangedCount,
              },
            });
          })
          .catch(() => {
            sendResponse({ ok: false, error: { code: 'INGEST_FAILED' } });
          });
        return true;
      }
      sendResponse({ ok: false, error: { code: 'TARGET_NOT_SUPPORTED' } });
      return false;
    }

    void routeZaloMessage(message, {
      id: sender.id,
      url: sender.url,
      tab: sender.tab ? { id: sender.tab.id } : undefined,
    }).then((zaloResponse) => {
      if (zaloResponse !== null) {
        sendResponse(zaloResponse);
        return;
      }
      void routeFacebookMessage(message, {
        id: sender.id,
        url: sender.url,
        tab: sender.tab ? { id: sender.tab.id } : undefined,
      }).then((facebookResponse) => {
        if (facebookResponse !== null) {
          sendResponse(facebookResponse);
          return;
        }
        void routeTelegramMessage(message, {
          id: sender.id,
          url: sender.url,
          tab: sender.tab ? { id: sender.tab.id } : undefined,
        }).then((telegramResponse) => {
          if (telegramResponse !== null) {
            sendResponse(telegramResponse);
            return;
          }
          void routeMessage(message, {
            id: sender.id,
            url: sender.url,
            tab: sender.tab ? { id: sender.tab.id } : undefined,
          }).then((response) => {
            sendResponse(response);
          });
        });
      });
    });
    return true;
  });
});
