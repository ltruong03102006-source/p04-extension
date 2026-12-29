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
import {
  createErrorResponse,
  createSuccessResponse,
  facebookConfigPersistedSchema,
  facebookRuntimeMessageSchema,
  isTrustedExtensionSender,
  type FacebookConfigPersisted,
  type FacebookStatusData,
  type MessageSenderInfo,
} from '../messaging';

export const FACEBOOK_CONFIG_STORAGE_KEY = 'facebook.config';

const DEFAULT_FACEBOOK_CONFIG: FacebookConfigPersisted = {
  enabled: false,
  targets: [],
  lastSuccessfulAt: null,
};

export interface FacebookHandlerDeps {
  readonly extensionId: string;
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly settingsRepository: SettingsRepository;
  readonly recordRepository: FinancialRecordRepository;
  readonly ensureDatabaseReady: () => Promise<void>;
}

export const createFacebookMessageHandler = (deps: FacebookHandlerDeps) => {
  let lastError: StructuredError | null = null;
  let hydrated = false;

  const loadConfig = async (): Promise<FacebookConfigPersisted> => {
    await deps.ensureDatabaseReady();
    const config = await deps.settingsRepository.getOrDefault(
      FACEBOOK_CONFIG_STORAGE_KEY,
      facebookConfigPersistedSchema,
      DEFAULT_FACEBOOK_CONFIG,
    );
    if (!hydrated) {
      for (const target of config.targets) {
        deps.targetRegistry.register(target);
      }
      hydrated = true;
    }
    return config;
  };

  const saveConfig = async (
    config: FacebookConfigPersisted,
  ): Promise<void> => {
    await deps.settingsRepository.set(FACEBOOK_CONFIG_STORAGE_KEY, config);
  };

  const buildStatus = async (): Promise<FacebookStatusData> => {
    const config = await loadConfig();
    const recordCount = await deps.recordRepository.count('facebook');
    return {
      enabled: config.enabled,
      officialApiStatus: 'unavailable',
      targets: [...deps.targetRegistry.list('facebook')],
      recordCount,
      lastSuccessfulAt: config.lastSuccessfulAt,
      lastError,
    };
  };

  return async (
    rawMessage: unknown,
    sender: MessageSenderInfo,
  ): Promise<unknown | null> => {
    const parsed = facebookRuntimeMessageSchema.safeParse(rawMessage);
    if (!parsed.success) {
      return null;
    }

    if (!isTrustedExtensionSender(sender, deps.extensionId)) {
      return createErrorResponse(
        createStructuredError({
          code: 'UNAUTHORIZED_SENDER',
          category: 'PERMISSION_DENIED',
          message: 'Untrusted sender rejected for Facebook control message.',
          retryable: false,
        }),
      );
    }

    const message = parsed.data;
    try {
      switch (message.type) {
        case 'facebook.get_status': {
          return createSuccessResponse(await buildStatus());
        }
        case 'facebook.set_enabled': {
          const config = await loadConfig();
          await saveConfig({ ...config, enabled: message.payload.enabled });
          return createSuccessResponse(await buildStatus());
        }
        case 'facebook.upsert_target': {
          const config = await loadConfig();
          const containerId = message.payload.containerId.trim();
          const existing = deps.targetRegistry.get('facebook', containerId);
          deps.targetRegistry.register({
            source: 'facebook',
            containerId,
            containerType: message.payload.containerType,
            displayName: message.payload.displayName.trim(),
            enabled: message.payload.enabled,
            preferredMethod: 'dom',
            permissionStatus:
              existing?.permissionStatus ?? 'authorization_required',
            collectionStatus: message.payload.enabled
              ? existing?.permissionStatus === 'authorized'
                ? 'ready'
                : 'authorization_required'
              : 'disabled',
          });
          await saveConfig({
            ...config,
            targets: [...deps.targetRegistry.list('facebook')],
          });
          return createSuccessResponse(await buildStatus());
        }
        case 'facebook.remove_target': {
          const config = await loadConfig();
          const targetId = message.payload.containerId.trim();
          const remaining = deps.targetRegistry
            .list('facebook')
            .filter((item) => item.containerId !== targetId);
          await saveConfig({ ...config, targets: remaining });
          const remainingIds = new Set(remaining.map((item) => item.containerId));
          for (const target of deps.targetRegistry.list('facebook')) {
            if (!remainingIds.has(target.containerId)) {
              deps.targetRegistry.register({
                ...target,
                enabled: false,
                collectionStatus: 'disabled',
              });
            }
          }
          return createSuccessResponse(await buildStatus());
        }
      }
    } catch (error) {
      const parsedErr = structuredErrorSchema.safeParse(error);
      lastError = parsedErr.success
        ? parsedErr.data
        : createStructuredError({
            code: 'FACEBOOK_HANDLER_ERROR',
            category: 'INTERNAL_ERROR',
            message:
              error instanceof Error
                ? error.message
                : 'Unexpected Facebook runtime error.',
            sourceId: 'facebook',
            retryable: false,
          });
      return createErrorResponse(lastError);
    }
  };
};
