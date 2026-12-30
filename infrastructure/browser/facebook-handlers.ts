import type { AuthorizedSocialTarget } from '@/core/contracts';
import type { AuthorizedSocialTargetRegistry } from '@/collectors/social';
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

export const DEFAULT_FACEBOOK_CONFIG: FacebookConfigPersisted = {
  enabled: true,
  targets: [],
  lastSuccessfulAt: null,
};

export interface FacebookHandlerDeps {
  readonly extensionId: string;
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly settingsRepository: SettingsRepository;
  readonly recordRepository: FinancialRecordRepository;
  readonly runRepository?: DexieCollectionRunRepository;
  readonly ensureDatabaseReady: () => Promise<void>;
  readonly requestImmediateCollection?: (containerIds: readonly string[]) => Promise<void>;
}

export const createFacebookMessageHandler = (deps: FacebookHandlerDeps) => {
  let lastError: StructuredError | null = null;

  const loadConfig = async (): Promise<FacebookConfigPersisted> => {
    await deps.ensureDatabaseReady();
    const config = await deps.settingsRepository.getOrDefault(
      FACEBOOK_CONFIG_STORAGE_KEY,
      facebookConfigPersistedSchema,
      DEFAULT_FACEBOOK_CONFIG,
    );
    const targets = config.targets.filter((target) => target.source === 'facebook');
    deps.targetRegistry.replaceSource('facebook', targets, config.enabled);
    return { ...config, targets };
  };

  const saveConfig = async (
    config: FacebookConfigPersisted,
  ): Promise<void> => {
    await deps.settingsRepository.set(FACEBOOK_CONFIG_STORAGE_KEY, config);
  };

  const buildStatus = async (): Promise<FacebookStatusData> => {
    const config = await loadConfig();
    const [recordCount,verified,latest] = await Promise.all([deps.recordRepository.count('facebook'),deps.recordRepository.query({sourceId:'facebook',verifiedOnly:true,limit:1}),deps.runRepository?.latestAccepted('facebook')]);
    return {
      enabled: config.enabled,
      officialApiStatus: 'unavailable',
      targets: config.targets,
      recordCount,
      verifiedRecordCount:verified.total,
      lastSuccessfulAt: latest?.completedAt ?? config.lastSuccessfulAt,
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
          const status = await buildStatus();
          if (message.payload.enabled) {
            const authorizedTargets = status.targets.filter((target) =>
              target.enabled && target.scopeVerified && target.permissionStatus === 'authorized',
            );
            await deps.requestImmediateCollection?.(authorizedTargets.map((target) => target.containerId));
          }
          return createSuccessResponse(status);
        }
        case 'facebook.upsert_target': {
          const config = await loadConfig();
          const containerId = message.payload.containerId.trim();
          const existing = config.targets.find(
            (target) => target.containerId === containerId,
          );
          const permissionStatus =
            existing?.permissionStatus === 'access_restricted'
              ? 'access_restricted'
              : 'authorized';
          const target: AuthorizedSocialTarget = {
            source: 'facebook',
            containerId,
            containerType: message.payload.containerType,
            displayName: message.payload.displayName.trim(),
            enabled: message.payload.enabled,
            scopeVerified: true,
            preferredMethod: 'dom',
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
          if (config.enabled && target.enabled) {
            await deps.requestImmediateCollection?.([containerId]);
          }
          return createSuccessResponse(await buildStatus());
        }
        case 'facebook.remove_target': {
          const config = await loadConfig();
          const targetId = message.payload.containerId.trim();
          const targets = config.targets.filter(
            (item) => item.containerId !== targetId,
          );
          await saveConfig({ ...config, targets });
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
