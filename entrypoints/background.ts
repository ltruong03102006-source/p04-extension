import { defineBackground } from 'wxt/utils/define-background';
import { ExistingDataAuditEngine } from '@/audit/audit-engine';
import { isVerifiedDeliveryRecord, socialSourceIdSchema } from '@/core/contracts';
import { browser } from 'wxt/browser';
import { CafefSourceAdapter } from '@/collectors/adapters/cafef';
import {
  FireAntAuthProvider,
  FireantSourceAdapter,
} from '@/collectors/adapters/fireant';
import { Money24hSourceAdapter } from '@/collectors/adapters/money24h';
import { ConcurrencyManager } from '@/collectors/concurrency';
import {
  CollectionLifecycleManager,
  CollectionOrchestrator,
} from '@/collectors/orchestrator';
import {
  COLLECTION_DESIRED_STATE_KEY,
  DEFAULT_COLLECTION_CONFIG,
  desiredCollectionStateSchema,
} from '@/collectors/policies';
import { SourceRateLimiter } from '@/collectors/rate-limit';
import { SourceRegistry } from '@/collectors/registry';
import { CollectionScheduler } from '@/collectors/scheduler';
import { SourceWorker } from '@/collectors/workers';
import { DeliveryDispatcher } from '@/delivery/dispatcher';
import { FileExportSink } from '@/delivery/sinks';
import {
  TelegramBotClient,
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
  SocialCollectionRunRecorder,
} from '@/collectors/social';
import { createMessageRouter } from '@/infrastructure/browser/background-handlers';
import { notifyRecordsChanged, recordsChangedSchema } from '@/infrastructure/browser/live-record-refresh';
import { getAutoCommentChannel, TelegramAutoDiscussionAuthorization, withAutoDiscussionTargets } from '@/infrastructure/browser/telegram-auto-discussion';
import { DomScanCoordinator } from '@/infrastructure/browser/dom-scan-coordinator';
import { approvedFacebookPageIds, resolveApprovedFacebookScope, resolveApprovedTelegramScope, resolveApprovedZaloScope, verifySocialDomScope } from '@/infrastructure/browser/social-dom-scope';
import { createFacebookMessageHandler, DEFAULT_FACEBOOK_CONFIG, FACEBOOK_CONFIG_STORAGE_KEY } from '@/infrastructure/browser/facebook-handlers';
import { createTelegramMessageHandler, DEFAULT_TELEGRAM_CONFIG, TELEGRAM_CONFIG_STORAGE_KEY } from '@/infrastructure/browser/telegram-handlers';
import { telegramAuthorizedTargets, telegramRecordAllowed } from '@/infrastructure/browser/telegram-runtime';
import { facebookScopeRequestSchema, telegramScopeRequestSchema, telegramAutoDiscussionRequestSchema, zaloScopeRequestSchema, zaloProbeResponseSchema } from '@/infrastructure/messaging/social-events';
import { createZaloMessageHandler, DEFAULT_ZALO_CONFIG, ZALO_CONFIG_STORAGE_KEY } from '@/infrastructure/browser/zalo-handlers';
import {
  facebookConfigPersistedSchema,
  socialDomEventMessageSchema,
  telegramConfigPersistedSchema,
  zaloConfigPersistedSchema,
  type MessageSenderInfo,
} from '@/infrastructure/messaging';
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
  DexieSocialQuarantineRepository,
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
  registry.register(new CafefSourceAdapter({ seedSymbols: ['MWG'] }));
  registry.register(new FireantSourceAdapter({ authProvider: fireAntAuth }));
  registry.register(new Money24hSourceAdapter());

  const database = new FinancialCollectorDatabase(DATABASE_NAME);
  const hashService = new WebCryptoHashService();
  const recordRepository = new DexieFinancialRecordRepository(database);
  const versionRepository = new DexieRecordVersionRepository(database);
  const checkpointRepository = new DexieCheckpointRepository(database);
  const sourceStateRepository = new DexieSourceStateRepository(database);
  const runRepository = new DexieCollectionRunRepository(database);
  const settingsRepository = new DexieSettingsRepository(database);
  const socialQuarantineRepository = new DexieSocialQuarantineRepository(
    database,
    hashService,
  );
  const outboxRepository = new DexieOutboxRepository(database);
  const deliveryStateRepository = new DexieDeliveryStateRepository(database);
  const exportBatchRepository = new DexieExportBatchRepository(database);
  const persistenceService = new RecordPersistenceService({
    db: database,
    hashService,
    onCommittedChange: notifyRecordsChanged,
  });

  const fileSink = new FileExportSink({ downloader, format: 'json' });
  const dispatcher = new DeliveryDispatcher({
    outboxRepository,
    deliveryStateRepository,
    exportBatchRepository,
    recordRepository,
    fileSink,
    downloader,
    excludeMock:true,
  });

  const domScans=new DomScanCoordinator({settings:settingsRepository,
    targets:async(source)=>{
      if(source==='facebook'){const config=await settingsRepository.getOrDefault(FACEBOOK_CONFIG_STORAGE_KEY,facebookConfigPersistedSchema,DEFAULT_FACEBOOK_CONFIG);return config.enabled?config.targets:[];}
      if(source==='zalo'){const config=await settingsRepository.getOrDefault(ZALO_CONFIG_STORAGE_KEY,zaloConfigPersistedSchema,DEFAULT_ZALO_CONFIG);return config.enabled?config.targets:[];}
      const config=await settingsRepository.getOrDefault(TELEGRAM_CONFIG_STORAGE_KEY,telegramConfigPersistedSchema,DEFAULT_TELEGRAM_CONFIG);return config.enabled?telegramAuthorizedTargets(await withAutoDiscussionTargets(config,settingsRepository)):[];
    },
    permitted:(origin)=>browser.permissions.contains({origins:[origin]}),
    listTabs:(origin)=>browser.tabs.query({url:origin}),
    send:(tabId,source,containerIds)=>browser.tabs.sendMessage(tabId,{type:'social.scan_requested',source,containerIds}),
  });
  const additionalNextRunAt=async():Promise<number|null>=>{
    const dates=await Promise.all([routeTelegramMessage.nextRunAt(),domScans.nextRunAt()]);const valid=dates.filter((v):v is number=>v!==null);return valid.length?Math.min(...valid):null;
  };
  const alarmScheduler = new ChromeAlarmScheduler(COLLECTION_ALARM_NAME);
  const scheduler = new CollectionScheduler({
    alarmScheduler,
    listStates: async () => (await sourceStateRepository.list()).filter((state) => registry.has(state.sourceId)),
    additionalNextRunAt,
    defaultPollingIntervalMs:
      DEFAULT_COLLECTION_CONFIG.defaultPollingIntervalMs,
  });
  const rateLimiter = new SourceRateLimiter(DEFAULT_COLLECTION_CONFIG);
  const concurrency = new ConcurrencyManager(DEFAULT_COLLECTION_CONFIG);
  const worker = new SourceWorker({
    registry,
    persistence: persistenceService,
    quarantine: socialQuarantineRepository,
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
    dispatchAdditional: async (options): Promise<void> => {
      const force=options.forceImmediate||options.ignoreDueCheck||false;
      await Promise.all([domScans.runDue(force,options.sourceIds),!options.sourceIds||options.sourceIds.includes('telegram')?routeTelegramMessage.runScheduled(force,options.trigger):Promise.resolve()]);
    }
  });
  const lifecycle = new CollectionLifecycleManager({
    orchestrator,
    scheduler,
    settingsRepository,
    sourceStateRepository,
    runRepository,
    defaultScopeId: MOCK_DEFAULT_SCOPE_ID,
    additionalNextRunAt,
    updateAdditionalSourceEnabled: async (sourceId, enabled): Promise<boolean> => {
      if (sourceId !== 'telegram') return false;
      await routeTelegramMessage.setEnabled(enabled);
      return true;
    },
  });

  const routeMessage = createMessageRouter({
    registry,
    audit:new ExistingDataAuditEngine(database,()=>new Date().toISOString(),[...registry.list().map(adapter=>adapter.id),...socialSourceIdSchema.options]),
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
  const socialRunRecorder = new SocialCollectionRunRecorder(runRepository);
  const socialIngestor = new BoundedSocialEventIngestor({
    targetRegistry: socialTargetRegistry,
    persistence: persistenceService,
    runRecorder:socialRunRecorder,
    quarantine: socialQuarantineRepository,
    authorizeAtCommit: async (record) => {
      const status = await lifecycle.getStatus();
      if (status.desiredState !== 'running') {
        return false;
      }
      if (record.source === 'zalo') {
        const config = await settingsRepository.getOrDefault(
          ZALO_CONFIG_STORAGE_KEY,
          zaloConfigPersistedSchema,
          DEFAULT_ZALO_CONFIG,
        );
        return config.enabled && config.targets.some((target) =>
          target.containerId === record.containerId && target.enabled &&
          target.scopeVerified && target.permissionStatus === 'authorized' &&
          target.preferredMethod === 'dom',
        ) && await browser.permissions.contains({ origins: ['https://chat.zalo.me/*'] });
      }
      if (record.source === 'telegram') {
        const config = await settingsRepository.getOrDefault(TELEGRAM_CONFIG_STORAGE_KEY, telegramConfigPersistedSchema, DEFAULT_TELEGRAM_CONFIG);
        const origin = record.collectionMethod === 'public-preview' ? 'https://t.me/*' : record.collectionMethod === 'dom' ? 'https://web.telegram.org/*' : 'https://api.telegram.org/*';
        return telegramRecordAllowed(await withAutoDiscussionTargets(config,settingsRepository), record) && await browser.permissions.contains({ origins: [origin] });
      }
      const config = await settingsRepository.getOrDefault(
            'facebook.config',
            facebookConfigPersistedSchema,
            { enabled: true, targets: [], lastSuccessfulAt: null },
          );
      return config.enabled && config.targets.some((target) =>
        target.containerId === record.containerId &&
        target.enabled &&
        target.scopeVerified &&
        target.permissionStatus === 'authorized' &&
        target.preferredMethod === record.collectionMethod,
      );
    },
    transactionalAuthorizationCheck: (record) => async () => {
      const globalState = await settingsRepository.getOrDefault(
        COLLECTION_DESIRED_STATE_KEY,
        desiredCollectionStateSchema,
        'running',
      );
      if (globalState !== 'running') {
        return false;
      }
      if (record.source === 'telegram') {
        const config = await settingsRepository.getOrDefault(TELEGRAM_CONFIG_STORAGE_KEY, telegramConfigPersistedSchema, DEFAULT_TELEGRAM_CONFIG);
        return telegramRecordAllowed(await withAutoDiscussionTargets(config,settingsRepository), record);
      }
      if (record.source === 'zalo') {
        const config = await settingsRepository.getOrDefault(
          ZALO_CONFIG_STORAGE_KEY,
          zaloConfigPersistedSchema,
          DEFAULT_ZALO_CONFIG,
        );
        return config.enabled && config.targets.some((target) =>
          target.containerId === record.containerId && target.enabled &&
          target.scopeVerified && target.permissionStatus === 'authorized' &&
          target.preferredMethod === 'dom',
        );
      }
      const config = await settingsRepository.getOrDefault(
            FACEBOOK_CONFIG_STORAGE_KEY,
            facebookConfigPersistedSchema,
            DEFAULT_FACEBOOK_CONFIG,
          );
      return config.enabled && config.targets.some((target) =>
        target.containerId === record.containerId &&
        target.enabled &&
        target.scopeVerified &&
        target.permissionStatus === 'authorized' &&
        target.preferredMethod === record.collectionMethod,
      );
    },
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
    ingestor: socialIngestor,
    runRecorder:socialRunRecorder,
    runRepository,
    hasHostPermission: (origin) => browser.permissions.contains({ origins: [origin] }),
    reconcileSchedule: async (): Promise<string | null> => scheduler.reconcile((await lifecycle.getStatus()).desiredState === 'running'),
    requestImmediateDomCollection: async (containerIds) => {await domScans.request('telegram',containerIds);},
    targetRegistry: socialTargetRegistry,
    settingsRepository,
    recordRepository,
    ensureDatabaseReady: () => initializeDatabase(database),
  });
  const routeFacebookMessage = createFacebookMessageHandler({
    extensionId: browser.runtime.id,
    runRepository,
    targetRegistry: socialTargetRegistry,
    settingsRepository,
    recordRepository,
    ensureDatabaseReady: () => initializeDatabase(database),
    requestImmediateCollection: async (containerIds) => {await domScans.request('facebook',containerIds);await scheduler.reconcile((await lifecycle.getStatus()).desiredState==='running');},
  });
  const routeZaloMessage = createZaloMessageHandler({
    extensionId: browser.runtime.id,
    runRepository,
    requestImmediateCollection: async (containerIds) => { await domScans.request('zalo',containerIds); },
    discoverGroups: async () => {
      if(!await browser.permissions.contains({origins:['https://chat.zalo.me/*']}))return [];
      const tabs=await browser.tabs.query({url:'https://chat.zalo.me/*'});
      const responses=await Promise.allSettled(tabs.flatMap(tab=>tab.id===undefined?[]:[browser.tabs.sendMessage(tab.id,{type:'social.zalo_probe'})]));
      return responses.flatMap(response=>{
        if(response.status!=='fulfilled')return [];
        const parsed=zaloProbeResponseSchema.safeParse(response.value);
        return parsed.success?[parsed.data.containerId]:[];
      });
    },
    reconcileSchedule: async () => { await scheduler.reconcile((await lifecycle.getStatus()).desiredState==='running'); },
    targetRegistry: socialTargetRegistry,
    settingsRepository,
    recordRepository,
    ensureDatabaseReady: () => initializeDatabase(database),
  });

  const autoDiscussionAuthorization = new TelegramAutoDiscussionAuthorization({
    settings:settingsRepository,extensionId:browser.runtime.id,
    loadConfig:()=>settingsRepository.getOrDefault(TELEGRAM_CONFIG_STORAGE_KEY,telegramConfigPersistedSchema,DEFAULT_TELEGRAM_CONFIG),
    isCollectionAllowed:async()=>await settingsRepository.getOrDefault(COLLECTION_DESIRED_STATE_KEY,desiredCollectionStateSchema,'running')==='running'&&await browser.permissions.contains({origins:['https://web.telegram.org/*']}),
    hasVerifiedPost:async(channelId,postId)=>{
      const lookup=await persistenceService.lookupPrefetchStatus({sourceId:'telegram',scopeId:channelId,externalId:postId,type:'post',canonicalUrl:null,publishedAt:null,sourceUpdatedAt:null,revision:null},{identityScope:channelId,includeCurrentRecord:true});
      const record=lookup.currentRecord;
      return Boolean(record&&record.externalId===postId&&record.metadata['containerId']===channelId&&isVerifiedDeliveryRecord(record));
    },
  });
  const currentTabSender = async(sender:MessageSenderInfo):Promise<MessageSenderInfo> => {
    if(sender.tab?.id===undefined)return sender;
    try{
      const tab=await browser.tabs.get(sender.tab.id);
      return {...sender,tab:{id:sender.tab.id,url:tab.url??sender.tab.url}};
    }catch{return {...sender,tab:undefined};}
  };

  browser.tabs.onUpdated.addListener((tabId,changeInfo,tab)=>{
    const url=changeInfo.url??(changeInfo.status==='complete'?tab.url:undefined);
    if(!url)return;
    try{
      const origin=new URL(url).origin;
      if(origin!=='https://web.telegram.org'&&origin!=='https://www.facebook.com'&&origin!=='https://chat.zalo.me')return;
      void initializeDatabase(database).then(()=>domScans.requestTab(tabId,url)).catch(()=>undefined);
    }catch{return;}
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
    if (recordsChangedSchema.safeParse(message).success) return false;
    const scopeRequest=facebookScopeRequestSchema.safeParse(message);
    if(scopeRequest.success){
      void initializeDatabase(database).then(async()=>{
        const config=await settingsRepository.getOrDefault(FACEBOOK_CONFIG_STORAGE_KEY,facebookConfigPersistedSchema,DEFAULT_FACEBOOK_CONFIG);
        const state=await settingsRepository.getOrDefault(COLLECTION_DESIRED_STATE_KEY,desiredCollectionStateSchema,'running');
        const scope=config.enabled&&state==='running'&&await browser.permissions.contains({origins:['https://www.facebook.com/*']})?resolveApprovedFacebookScope(scopeRequest.data.pageUrl,await currentTabSender(sender),browser.runtime.id,config.targets):null;
        sendResponse(scope?{ok:true,scope}:{ok:false});
      }).catch(()=>sendResponse({ok:false}));
      return true;
    }
    const autoDiscussion=telegramAutoDiscussionRequestSchema.safeParse(message);
    if(autoDiscussion.success){
      void initializeDatabase(database).then(async()=>sendResponse(await autoDiscussionAuthorization.handle(autoDiscussion.data,await currentTabSender(sender)))).catch(()=>sendResponse({ok:false}));
      return true;
    }
    const telegramScope=telegramScopeRequestSchema.safeParse(message);
    if(telegramScope.success){
      void initializeDatabase(database).then(async()=>{
        const config=await settingsRepository.getOrDefault(TELEGRAM_CONFIG_STORAGE_KEY,telegramConfigPersistedSchema,DEFAULT_TELEGRAM_CONFIG);
        const state=await settingsRepository.getOrDefault(COLLECTION_DESIRED_STATE_KEY,desiredCollectionStateSchema,'running');
        const scope=config.enabled&&state==='running'&&await browser.permissions.contains({origins:['https://web.telegram.org/*']})?resolveApprovedTelegramScope(telegramScope.data.pageUrl,await currentTabSender(sender),browser.runtime.id,telegramAuthorizedTargets(await withAutoDiscussionTargets(config,settingsRepository))):null;
        sendResponse(scope?{ok:true,scope:scope.containerType==='channel'?{...scope,autoComments:Boolean(getAutoCommentChannel(config,scope.containerId))}:scope}:{ok:false});
      }).catch(()=>sendResponse({ok:false}));
      return true;
    }
    const zaloScope=zaloScopeRequestSchema.safeParse(message);
    if(zaloScope.success){
      void initializeDatabase(database).then(async()=>{
        const config=await settingsRepository.getOrDefault(ZALO_CONFIG_STORAGE_KEY,zaloConfigPersistedSchema,DEFAULT_ZALO_CONFIG);
        const state=await settingsRepository.getOrDefault(COLLECTION_DESIRED_STATE_KEY,desiredCollectionStateSchema,'running');
        const scope=config.enabled&&state==='running'&&await browser.permissions.contains({origins:['https://chat.zalo.me/*']})?resolveApprovedZaloScope(zaloScope.data.pageUrl,zaloScope.data.containerId,await currentTabSender(sender),browser.runtime.id,config.targets):null;
        sendResponse(scope?{ok:true,scope}:{ok:false});
      }).catch(()=>sendResponse({ok:false}));
      return true;
    }
    const parsedSocial = socialDomEventMessageSchema.safeParse(message);
    if (parsedSocial.success) {
      const payload = parsedSocial.data.payload;
      {
        void initializeDatabase(database)
          .then(async () => {
            const [facebookConfig, telegramConfig, zaloConfig] = await Promise.all([
              settingsRepository.getOrDefault(
                FACEBOOK_CONFIG_STORAGE_KEY,
                facebookConfigPersistedSchema,
                DEFAULT_FACEBOOK_CONFIG,
              ),
              settingsRepository.getOrDefault(
                TELEGRAM_CONFIG_STORAGE_KEY,
                telegramConfigPersistedSchema,
                DEFAULT_TELEGRAM_CONFIG,
              ),
              settingsRepository.getOrDefault(
                ZALO_CONFIG_STORAGE_KEY,
                zaloConfigPersistedSchema,
                DEFAULT_ZALO_CONFIG,
              ),
            ]);
            const verifiedScope=verifySocialDomScope(payload,await currentTabSender(sender),browser.runtime.id,approvedFacebookPageIds(facebookConfig.targets));
            if(!verifiedScope)throw new Error('SCOPE_NOT_ALLOWED');
            const sourceEnabled =
              payload.source === 'facebook'
                ? facebookConfig.enabled
                : payload.source === 'telegram'
                  ? telegramConfig.enabled
                  : zaloConfig.enabled;
            socialTargetRegistry.replaceSource('facebook', facebookConfig.targets, facebookConfig.enabled);
            socialTargetRegistry.replaceSource('telegram', telegramAuthorizedTargets(await withAutoDiscussionTargets(telegramConfig,settingsRepository)), telegramConfig.enabled);
            socialTargetRegistry.replaceSource('zalo', zaloConfig.targets, zaloConfig.enabled);
            const globalStatus = await lifecycle.getStatus();
            if (globalStatus.desiredState !== 'running') {
              throw new Error('COLLECTION_DISABLED');
            }
            if (!sourceEnabled) {
              throw new Error('SOURCE_DISABLED');
            }
            const originPattern =
              payload.source === 'facebook'
                ? 'https://www.facebook.com/*'
                : payload.source === 'telegram'
                  ? 'https://web.telegram.org/*'
                  : 'https://chat.zalo.me/*';
            if (
              !(await browser.permissions.contains({
                origins: [originPattern],
              }))
            ) {
              throw new Error('BROWSER_PERMISSION_REQUIRED');
            }
            const target = socialTargetRegistry.get(
              payload.source,
              payload.containerId,
            );
            if (
              !target ||
              (verifiedScope.containerType !== null && target.containerType !== verifiedScope.containerType) ||
              !socialTargetRegistry.isAuthorizedForMethod(payload.source, payload.containerId, 'dom')
            ) {
              throw new Error('SCOPE_NOT_ALLOWED');
            }
            return socialIngestor.ingest(
              payload.events,
              payload.source,
              'dom',
              new Date().toISOString(),
              payload.containerId,
            );
          })
          .then((result) => {
            if (
              result.failedCount > 0 ||
              result.errors.some((error) =>
                error.category === 'PERMISSION_DENIED' || error.retryable,
              )
            ) {
              sendResponse({ ok: false, error: { code: 'INGEST_FAILED' } });
              return;
            }
            notifyRecordsChanged();
            sendResponse({
              ok: true,
              data: {
                receivedCount: result.receivedCount,
                acceptedCount: result.acceptedCount,
                rejectedCount: result.rejectedCount,
                quarantinedCount: result.quarantinedCount,
                duplicateCount: result.duplicateCount,
                insertedCount: result.insertedCount,
                updatedCount: result.updatedCount,
                unchangedCount: result.unchangedCount,
                failedCount: result.failedCount,
              },
            });
          })
          .catch((error: unknown) => {
            sendResponse({
              ok: false,
              error: {
                code:
                  error instanceof Error &&
                  (error.message === 'COLLECTION_DISABLED' ||
                    error.message === 'SCOPE_NOT_ALLOWED' ||
                    error.message === 'SOURCE_DISABLED' ||
                    error.message === 'BROWSER_PERMISSION_REQUIRED')
                    ? error.message
                    : 'INGEST_FAILED',
              },
            });
          });
        return true;
      }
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
