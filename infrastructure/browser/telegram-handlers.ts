import { withAutoDiscussionTargets } from './telegram-auto-discussion';
import type { AuthorizedSocialTarget } from '@/core/contracts';
import type { TelegramBotClient, TelegramSourceAdapter } from '@/collectors/adapters/telegram';
import type { AuthorizedSocialTargetRegistry, BoundedSocialEventIngestor, SocialCollectionRunRecorder } from '@/collectors/social';
import { isoUtcTimestampSchema } from '@/core/validation';
import { COLLECTION_DESIRED_STATE_KEY, desiredCollectionStateSchema, type CollectionTrigger } from '@/collectors/policies';
import { TELEGRAM_LAST_SUCCESS_KEY, TELEGRAM_NEXT_POLL_KEY, TelegramRuntime, normalizeTelegramPublicUsername, telegramAuthorizedTargets, verifyTelegramPublicPeer } from './telegram-runtime';
import {
  createStructuredError,
  structuredErrorSchema,
  type StructuredError,
} from '@/core/errors';
import type {
  FinancialRecordRepository,
  DexieCollectionRunRepository,
  SettingsRepository,
} from '@/persistence';
import type { TelegramSessionTokenStore } from '../auth';
import {
  createErrorResponse,
  createSuccessResponse,
  isTrustedExtensionSender,
  telegramConfigPersistedSchema,
  telegramRuntimeMessageSchema,
  type MessageSenderInfo,
  type TelegramApiConnectionState,
  type TelegramConfigPersisted,
  type TelegramStatusData,
  type TelegramTestConnectionData,
} from '../messaging';

export const TELEGRAM_CONFIG_STORAGE_KEY = 'telegram.config';

export const DEFAULT_TELEGRAM_CONFIG: TelegramConfigPersisted = {
  enabled: true,
  methodPreference: 'hybrid',
  targets: [],
  publicChannelUsernames: {},
  autoCommentChannels: [],
  lastSuccessfulAt: null,
};

export interface TelegramHandlerDeps {
  readonly extensionId: string;
  readonly tokenStore: TelegramSessionTokenStore;
  readonly client: TelegramBotClient;
  readonly adapter: TelegramSourceAdapter;
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly settingsRepository: SettingsRepository;
  readonly recordRepository: FinancialRecordRepository;
  readonly ensureDatabaseReady: () => Promise<void>;
  readonly now?: () => number;
  readonly ingestor?: BoundedSocialEventIngestor;
  readonly runRecorder?: SocialCollectionRunRecorder;
  readonly runRepository?: DexieCollectionRunRepository;
  readonly publicFetch?: typeof fetch;
  readonly hasHostPermission?: (origin: string) => Promise<boolean>;
  readonly reconcileSchedule?: () => Promise<unknown>;
  readonly requestImmediateDomCollection?: (containerIds: readonly string[]) => Promise<void>;
}

const mapErrorToConnectionState = (
  error: StructuredError,
): TelegramApiConnectionState => {
  if (error.code === 'TELEGRAM_NOT_CONFIGURED') {
    return 'not_configured';
  }
  if (error.code === 'TELEGRAM_INVALID_TOKEN') {
    return 'invalid_token';
  }
  if (error.code === 'TELEGRAM_ACCESS_RESTRICTED') {
    return 'access_restricted';
  }
  if (error.category === 'RATE_LIMITED') {
    return 'rate_limited';
  }
  return 'error';
};

export const createTelegramMessageHandler = (deps: TelegramHandlerDeps) => {
  const now = deps.now ?? (() => Date.now());
  let apiConnectionState: TelegramApiConnectionState = 'not_configured';
  let botName: string | null = null;
  let botUsername: string | null = null;
  let lastError: StructuredError | null = null;

  const loadConfig = async (): Promise<TelegramConfigPersisted> => {
    await deps.ensureDatabaseReady();
    const config = await deps.settingsRepository.getOrDefault(
      TELEGRAM_CONFIG_STORAGE_KEY,
      telegramConfigPersistedSchema,
      DEFAULT_TELEGRAM_CONFIG,
    );
    const targets = config.targets.filter((target) => target.source === 'telegram');
    deps.targetRegistry.replaceSource('telegram', telegramAuthorizedTargets(await withAutoDiscussionTargets({ ...config, targets },deps.settingsRepository)), config.enabled);
    return { ...config, targets };
  };

  const saveConfig = async (
    config: TelegramConfigPersisted,
  ): Promise<void> => {
    await deps.settingsRepository.set(TELEGRAM_CONFIG_STORAGE_KEY, config);
    await deps.reconcileSchedule?.();
  };

  const runtime = new TelegramRuntime({
    loadConfig, hasToken: () => deps.tokenStore.hasToken(), client: deps.client, adapter: deps.adapter,
    targetRegistry: deps.targetRegistry, settings: deps.settingsRepository, now,
    ...(deps.ingestor ? { ingestor: deps.ingestor } : {}),
    ...(deps.runRecorder ? {runRecorder:deps.runRecorder} : {}),
    ...(deps.publicFetch ? { publicFetch: deps.publicFetch } : {}),
    ...(deps.hasHostPermission ? { hasHostPermission: deps.hasHostPermission } : {}),
  });

  const setEnabled = async (enabled: boolean): Promise<void> => {
    const config = await loadConfig();
    if (enabled) {
      await deps.settingsRepository.set(TELEGRAM_NEXT_POLL_KEY, now());
    }
    await saveConfig({ ...config, enabled });
    if (enabled) {
      const updated = await loadConfig();
      const domTargets = updated.targets.filter((target) =>
        target.enabled && target.scopeVerified && target.permissionStatus === 'authorized' && target.preferredMethod === 'dom',
      );
      await deps.requestImmediateDomCollection?.(domTargets.map((target) => target.containerId));
    }
  };

  const buildStatus = async (): Promise<TelegramStatusData> => {
    const config = await loadConfig();
    const hasToken = await deps.tokenStore.hasToken();
    const [allTg, posts, messages, verified, verifiedPosts, verifiedMessages, latest] = await Promise.all([
      deps.recordRepository.count('telegram'),
      deps.recordRepository.query({
        sourceId: 'telegram',
        type: 'post',
        offset: 0,
        limit: 1,
      }),
      deps.recordRepository.query({
        sourceId: 'telegram',
        type: 'message',
        offset: 0,
        limit: 1,
      }),
      deps.recordRepository.query({sourceId:'telegram',verifiedOnly:true,limit:1}),
      deps.recordRepository.query({sourceId:'telegram',type:'post',verifiedOnly:true,limit:1}),
      deps.recordRepository.query({sourceId:'telegram',type:'message',verifiedOnly:true,limit:1}),
      deps.runRepository?.latestAccepted('telegram'),
    ]);
    const lastPollSuccess = await deps.settingsRepository.getOrDefault(TELEGRAM_LAST_SUCCESS_KEY, isoUtcTimestampSchema.nullable(), config.lastSuccessfulAt);

    const effectiveConnectionState: TelegramApiConnectionState = !hasToken
      ? 'not_configured'
      : apiConnectionState === 'not_configured'
        ? 'error'
        : apiConnectionState;

    return {
      enabled: config.enabled,
      methodPreference: config.methodPreference,
      hasToken,
      apiConnectionState: !hasToken ? 'not_configured' : effectiveConnectionState,
      botName: hasToken ? botName : null,
      botUsername: hasToken ? botUsername : null,
      targets: config.targets,
      publicChannelUsernames: config.publicChannelUsernames,
      autoCommentChannels: config.autoCommentChannels ?? [],
      recordCount: allTg,
      verifiedRecordCount:verified.total,
      verifiedPostCount:verifiedPosts.total,
      verifiedMessageCount:verifiedMessages.total,
      postCount: posts.total,
      messageCount: messages.total,
      lastSuccessfulAt: [lastPollSuccess,latest?.completedAt??null].filter((v):v is string=>v!==null).sort().at(-1)??null,
      lastError,
    };
  };

  const handler = async (
    rawMessage: unknown,
    sender: MessageSenderInfo,
  ): Promise<unknown | null> => {
    const parsed = telegramRuntimeMessageSchema.safeParse(rawMessage);
    if (!parsed.success) {
      return null;
    }

    if (!isTrustedExtensionSender(sender, deps.extensionId)) {
      return createErrorResponse(
        createStructuredError({
          code: 'UNAUTHORIZED_SENDER',
          category: 'PERMISSION_DENIED',
          message: 'Untrusted sender rejected for Telegram control message.',
          retryable: false,
        }),
      );
    }

    const message = parsed.data;
    try {
      switch (message.type) {
        case 'telegram.get_status': {
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.set_enabled': {
          await setEnabled(message.payload.enabled);
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.set_method': {
          const config = await loadConfig();
          await saveConfig({
            ...config,
            methodPreference: message.payload.methodPreference,
          });
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.set_auto_comments': {
          const config = await loadConfig();
          const { containerId, enabled } = message.payload;
          const target = config.targets.find(t=>t.containerId===containerId && t.containerType==='channel' && t.preferredMethod==='dom' && t.enabled && t.scopeVerified && t.permissionStatus==='authorized');
          if (enabled && !target) throw createStructuredError({code:'TELEGRAM_COMMENT_CHANNEL_NOT_AUTHORIZED',category:'PERMISSION_DENIED',message:'Enable a verified Web DOM channel before automatic comments.',sourceId:'telegram',retryable:false});
          const autoCommentChannels = [...new Set((config.autoCommentChannels ?? []).filter(id=>id!==containerId).concat(enabled?[containerId]:[]))];
          await saveConfig({...config,autoCommentChannels});
          if(enabled && config.enabled) await deps.requestImmediateDomCollection?.([containerId]);
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.save_token': {
          await deps.tokenStore.setToken(message.payload.token);
          await deps.reconcileSchedule?.();
          apiConnectionState = 'not_configured';
          botName = null;
          botUsername = null;
          lastError = null;
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.remove_token': {
          await deps.tokenStore.clearToken();
          await deps.reconcileSchedule?.();
          apiConnectionState = 'not_configured';
          botName = null;
          botUsername = null;
          lastError = null;
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.test_connection': {
          const hasToken = await deps.tokenStore.hasToken();
          if (!hasToken) {
            apiConnectionState = 'not_configured';
            botName = null;
            botUsername = null;
            const err = createStructuredError({
              code: 'TELEGRAM_NOT_CONFIGURED',
              category: 'PERMISSION_DENIED',
              message: 'Telegram Bot Token is not configured.',
              sourceId: 'telegram',
              retryable: false,
            });
            lastError = err;
            const data: TelegramTestConnectionData = {
              connected: false,
              apiConnectionState: 'not_configured',
              botName: null,
              botUsername: null,
              error: err,
            };
            return createSuccessResponse(data);
          }

          try {
            const info = await deps.client.getMe();
            apiConnectionState = 'connected';
            botName = info.first_name;
            botUsername = info.username ?? null;
            lastError = null;
            const data: TelegramTestConnectionData = {
              connected: true,
              apiConnectionState: 'connected',
              botName,
              botUsername,
              error: null,
            };
            return createSuccessResponse(data);
          } catch (error) {
            const structuredParsed = structuredErrorSchema.safeParse(error);
            const err = structuredParsed.success
              ? structuredParsed.data
              : createStructuredError({
                  code: 'TELEGRAM_TEST_FAILED',
                  category: 'SOURCE_UNAVAILABLE',
                  message: 'Unable to connect to Telegram Bot API.',
                  sourceId: 'telegram',
                  retryable: true,
                });
            apiConnectionState = mapErrorToConnectionState(err);
            botName = null;
            botUsername = null;
            lastError = err;
            const data: TelegramTestConnectionData = {
              connected: false,
              apiConnectionState,
              botName: null,
              botUsername: null,
              error: err,
            };
            return createSuccessResponse(data);
          }
        }

        case 'telegram.upsert_target': {
          let publicUsername: string | null = null;
          let containerId = message.payload.containerId.trim().replace(/^#/, '');
          if (message.payload.preferredMethod === 'public-preview') {
            publicUsername = normalizeTelegramPublicUsername(containerId);
            if (message.payload.containerType !== 'channel' || publicUsername === null || !await deps.tokenStore.hasToken() ||
              (deps.hasHostPermission && !await deps.hasHostPermission('https://api.telegram.org/*'))) {
              throw createStructuredError({ code: 'TELEGRAM_PUBLIC_IDENTITY_UNVERIFIED', category: 'PERMISSION_DENIED', message: 'Public Preview requires a public channel username and Bot identity verification.', sourceId: 'telegram', retryable: false });
            }
            containerId = await verifyTelegramPublicPeer(deps.client, publicUsername);
          }
          const config = await loadConfig();
          const isThread = message.payload.containerType === 'thread';
          const parentContainerId = message.payload.parentContainerId?.trim();
          const parentExternalId = message.payload.parentExternalId?.trim();
          if (isThread && (
            message.payload.preferredMethod !== 'dom' ||
            !/^-\d+_[1-9]\d*$/.test(containerId) ||
            !parentContainerId || !/^-\d+$/.test(parentContainerId) ||
            !parentExternalId || !/^[1-9]\d*$/.test(parentExternalId) ||
            !config.targets.some((target) => target.containerId === parentContainerId && target.containerType === 'channel' && target.enabled && target.scopeVerified && target.permissionStatus === 'authorized' && target.preferredMethod === 'dom')
          )) {
            throw createStructuredError({ code: 'TELEGRAM_DISCUSSION_SCOPE_UNVERIFIED', category: 'PERMISSION_DENIED', message: 'A discussion thread requires an exact group/thread ID and original post ID in an already authorized DOM channel.', sourceId: 'telegram', retryable: false });
          }
          const existing = config.targets.find(
            (target) => target.containerId === containerId,
          );
          const permissionStatus =
            existing?.permissionStatus === 'access_restricted'
              ? 'access_restricted'
              : 'authorized';
          const target: AuthorizedSocialTarget = {
            source: 'telegram',
            containerId,
            containerType: message.payload.containerType,
            displayName: message.payload.displayName.trim(),
            enabled: message.payload.enabled,
            scopeVerified: true,
            preferredMethod: message.payload.preferredMethod,
            ...(isThread && parentContainerId && parentExternalId ? { parentContainerId, parentExternalId } : {}),
            permissionStatus,
            collectionStatus: message.payload.enabled
              ? permissionStatus === 'authorized'
                ? 'ready'
                : 'access_restricted'
              : 'disabled',
          };
          const publicChannelUsernames = { ...config.publicChannelUsernames };
          if (publicUsername !== null) publicChannelUsernames[containerId] = publicUsername;
          else delete publicChannelUsernames[containerId];
          await saveConfig({
            ...config, publicChannelUsernames,
            autoCommentChannels: (config.autoCommentChannels ?? []).filter(id=>id!==containerId || (target.containerType==='channel' && target.preferredMethod==='dom' && target.enabled && target.permissionStatus==='authorized')),
            targets: [
              ...config.targets.filter((item) => item.containerId !== containerId),
              target,
            ],
          });
          if (config.enabled && target.enabled && target.preferredMethod === 'dom') {
            await deps.requestImmediateDomCollection?.([containerId]);
          }
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.remove_target': {
          const config = await loadConfig();
          const targetId = message.payload.containerId.trim();
          const targets = config.targets.filter(
            (item) => item.containerId !== targetId,
          );
          const publicChannelUsernames = { ...config.publicChannelUsernames };
          delete publicChannelUsernames[targetId];
          await saveConfig({ ...config, targets, publicChannelUsernames, autoCommentChannels:(config.autoCommentChannels ?? []).filter(id=>id!==targetId) });
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.run_now': {
          const config=await loadConfig();
          const domTargets=telegramAuthorizedTargets(config).filter(t=>t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod==='dom');
          const hasPolling=telegramAuthorizedTargets(config).some(t=>t.enabled&&t.scopeVerified&&t.permissionStatus==='authorized'&&t.preferredMethod!=='dom');
          let domScanRequested=false;
          if(domTargets.length&&deps.requestImmediateDomCollection&&await deps.settingsRepository.getOrDefault(COLLECTION_DESIRED_STATE_KEY,desiredCollectionStateSchema,'running')==='running'){
            await deps.requestImmediateDomCollection(domTargets.map(t=>t.containerId));domScanRequested=true;
            if(!hasPolling||!await deps.tokenStore.hasToken()){
              lastError=null;await deps.reconcileSchedule?.();
              return createSuccessResponse({receivedCount:0,acceptedCount:0,rejectedCount:0,quarantinedCount:0,fetchedUpdates:0,skippedUpdates:0,insertedCount:0,updatedCount:0,unchangedCount:0,failedCount:0,checkpointCommitted:false,domScanRequested:true});
            }
          }
          const outcome = await runtime.run();
          lastError = outcome.error;
          await deps.reconcileSchedule?.();
          return createSuccessResponse({...outcome.result,domScanRequested});
        }
      }
    } catch (error) {
      const parsedError = structuredErrorSchema.safeParse(error);
      const structured = parsedError.success
        ? parsedError.data
        : createStructuredError({
            code: 'TELEGRAM_HANDLER_ERROR',
            category: 'INTERNAL_ERROR',
            message:
              error instanceof Error
                ? error.message
                : 'Unexpected Telegram runtime error.',
            sourceId: 'telegram',
            retryable: false,
          });
      lastError = structured;
      return createErrorResponse(structured);
    }
  };
  return Object.assign(handler, {
    setEnabled,
    nextRunAt: () => runtime.nextRunAt(),
    runScheduled: async (force = false, trigger:CollectionTrigger = 'scheduled_alarm'): Promise<void> => {
      const due = await runtime.nextRunAt();
      if (due === null || (!force && due > now())) return;
      try {
        const outcome = await runtime.run(trigger);
        lastError = outcome.error;
      } catch (failure) {
        const parsed = structuredErrorSchema.safeParse(failure);
        if (parsed.success) lastError = parsed.data;
      }
    },
  });
};
