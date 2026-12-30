import type { AuthorizedSocialTarget } from '@/core/contracts';
import type { TelegramBotClient, TelegramSourceAdapter } from '@/collectors/adapters/telegram';
import type { AuthorizedSocialTargetRegistry } from '@/collectors/social';
import {
  createStructuredError,
  structuredErrorSchema,
  type StructuredError,
} from '@/core/errors';
import type {
  FinancialRecordRepository,
  SettingsRepository,
} from '@/persistence';
import type { TelegramSessionTokenStore } from '../auth';
import {
  COLLECTION_DESIRED_STATE_KEY,
  desiredCollectionStateSchema,
} from '@/collectors/policies';
import {
  createErrorResponse,
  createSuccessResponse,
  isTrustedExtensionSender,
  telegramConfigPersistedSchema,
  telegramRuntimeMessageSchema,
  type MessageSenderInfo,
  type TelegramApiConnectionState,
  type TelegramConfigPersisted,
  type TelegramRunResultData,
  type TelegramStatusData,
  type TelegramTestConnectionData,
} from '../messaging';

export const TELEGRAM_CONFIG_STORAGE_KEY = 'telegram.config';

export const DEFAULT_TELEGRAM_CONFIG: TelegramConfigPersisted = {
  enabled: true,
  methodPreference: 'hybrid',
  targets: [],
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
    deps.targetRegistry.replaceSource('telegram', targets, config.enabled);
    return { ...config, targets };
  };

  const saveConfig = async (
    config: TelegramConfigPersisted,
  ): Promise<void> => {
    await deps.settingsRepository.set(TELEGRAM_CONFIG_STORAGE_KEY, config);
  };

  const buildStatus = async (): Promise<TelegramStatusData> => {
    const config = await loadConfig();
    const hasToken = await deps.tokenStore.hasToken();
    const [allTg, posts, messages] = await Promise.all([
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
    ]);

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
      recordCount: allTg,
      postCount: posts.total,
      messageCount: messages.total,
      lastSuccessfulAt: config.lastSuccessfulAt,
      lastError,
    };
  };

  return async (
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
          const config = await loadConfig();
          await saveConfig({
            ...config,
            enabled: message.payload.enabled,
          });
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

        case 'telegram.save_token': {
          await deps.tokenStore.setToken(message.payload.token);
          apiConnectionState = 'not_configured';
          botName = null;
          botUsername = null;
          lastError = null;
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.remove_token': {
          await deps.tokenStore.clearToken();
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
          const config = await loadConfig();
          const containerId = message.payload.containerId
            .trim()
            .replace(/^#/, '');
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
            permissionStatus,
            collectionStatus: message.payload.enabled
              ? permissionStatus === 'authorized'
                ? 'ready'
                : 'access_restricted'
              : 'disabled',
          };
          await saveConfig({
            ...config,
            targets: [
              ...config.targets.filter((item) => item.containerId !== containerId),
              target,
            ],
          });
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.remove_target': {
          const config = await loadConfig();
          const targetId = message.payload.containerId.trim();
          const targets = config.targets.filter(
            (item) => item.containerId !== targetId,
          );
          await saveConfig({ ...config, targets });
          return createSuccessResponse(await buildStatus());
        }

        case 'telegram.run_now': {
          const config = await loadConfig();
          const globalState = await deps.settingsRepository.getOrDefault(
            COLLECTION_DESIRED_STATE_KEY,
            desiredCollectionStateSchema,
            'running',
          );
          if (globalState !== 'running') {
            throw createStructuredError({
              code: 'COLLECTION_DISABLED',
              category: 'PERMISSION_DENIED',
              message: 'Global collection is not running.',
              sourceId: 'telegram',
              retryable: false,
            });
          }
          if (!config.enabled) {
            throw createStructuredError({
              code: 'SOURCE_DISABLED',
              category: 'PERMISSION_DENIED',
              message: 'Telegram source is disabled.',
              sourceId: 'telegram',
              retryable: false,
            });
          }
          if (!config.targets.some((target) =>
            deps.targetRegistry.isAuthorizedForMethod('telegram', target.containerId, 'official-api'),
          )) {
            throw createStructuredError({
              code: 'SCOPE_NOT_ALLOWED',
              category: 'PERMISSION_DENIED',
              message: 'No approved Telegram Bot target is enabled.',
              sourceId: 'telegram',
              retryable: false,
            });
          }
          const hasToken = await deps.tokenStore.hasToken();
          if (!hasToken) {
            throw createStructuredError({
              code: 'TELEGRAM_NOT_CONFIGURED',
              category: 'PERMISSION_DENIED',
              message: 'Telegram Bot Token is not configured.',
              sourceId: 'telegram',
              retryable: false,
            });
          }
          const result = await deps.adapter.pollUpdates();
          const finishedIso = new Date(now()).toISOString();
          lastError = result.ingestion.errors[0] ?? null;
          if (result.checkpointCommitted || result.ingestion.insertedCount > 0) {
            await saveConfig({
              ...config,
              lastSuccessfulAt: finishedIso,
            });
          }
          const data: TelegramRunResultData = {
            receivedCount: result.fetchedUpdates,
            acceptedCount: result.ingestion.acceptedCount,
            rejectedCount: result.ingestion.rejectedCount + result.skippedUpdates,
            quarantinedCount: result.ingestion.quarantinedCount,
            fetchedUpdates: result.fetchedUpdates,
            skippedUpdates: result.skippedUpdates,
            insertedCount: result.ingestion.insertedCount,
            updatedCount: result.ingestion.updatedCount,
            unchangedCount: result.ingestion.unchangedCount,
            failedCount: result.ingestion.failedCount,
            checkpointCommitted: result.checkpointCommitted,
          };
          return createSuccessResponse(data);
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
};
