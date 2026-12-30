import type { AuthorizedSocialTarget } from '@/core/contracts';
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
  isTrustedExtensionSender,
  zaloConfigPersistedSchema,
  zaloRuntimeMessageSchema,
  type MessageSenderInfo,
  type ZaloConfigPersisted,
  type ZaloStatusData,
} from '../messaging';

export const ZALO_CONFIG_STORAGE_KEY = 'zalo.config';

export const DEFAULT_ZALO_CONFIG: ZaloConfigPersisted = {
  enabled: true,
  targets: [],
  lastSuccessfulAt: null,
};

export interface ZaloHandlerDeps {
  readonly extensionId: string;
  readonly targetRegistry: AuthorizedSocialTargetRegistry;
  readonly settingsRepository: SettingsRepository;
  readonly recordRepository: FinancialRecordRepository;
  readonly ensureDatabaseReady: () => Promise<void>;
}

export const createZaloMessageHandler = (deps: ZaloHandlerDeps) => {
  let lastError: StructuredError | null = null;

  const loadConfig = async (): Promise<ZaloConfigPersisted> => {
    await deps.ensureDatabaseReady();
    const config = await deps.settingsRepository.getOrDefault(
      ZALO_CONFIG_STORAGE_KEY,
      zaloConfigPersistedSchema,
      DEFAULT_ZALO_CONFIG,
    );
    const targets = config.targets.filter((target) => target.source === 'zalo');
    deps.targetRegistry.replaceSource('zalo', targets, config.enabled);
    return { ...config, targets };
  };

  const saveConfig = async (config: ZaloConfigPersisted): Promise<void> => {
    await deps.settingsRepository.set(ZALO_CONFIG_STORAGE_KEY, config);
  };

  const buildStatus = async (): Promise<ZaloStatusData> => {
    const config = await loadConfig();
    const [recordCount,verified] = await Promise.all([deps.recordRepository.count('zalo'),deps.recordRepository.query({sourceId:'zalo',verifiedOnly:true,limit:1})]);
    return {
      enabled: config.enabled,
      officialApiStatus: 'unavailable',
      domParserStatus: 'unverified',
      targets: config.targets,
      recordCount,
      verifiedRecordCount:verified.total,
      lastSuccessfulAt: config.lastSuccessfulAt,
      lastError,
    };
  };

  return async (
    rawMessage: unknown,
    sender: MessageSenderInfo,
  ): Promise<unknown | null> => {
    const parsed = zaloRuntimeMessageSchema.safeParse(rawMessage);
    if (!parsed.success) {
      return null;
    }

    if (!isTrustedExtensionSender(sender, deps.extensionId)) {
      return createErrorResponse(
        createStructuredError({
          code: 'UNAUTHORIZED_SENDER',
          category: 'PERMISSION_DENIED',
          message: 'Untrusted sender rejected for Zalo control message.',
          retryable: false,
        }),
      );
    }

    const message = parsed.data;
    try {
      switch (message.type) {
        case 'zalo.get_status': {
          return createSuccessResponse(await buildStatus());
        }
        case 'zalo.set_enabled': {
          const config = await loadConfig();
          await saveConfig({ ...config, enabled: message.payload.enabled });
          return createSuccessResponse(await buildStatus());
        }
        case 'zalo.upsert_target': {
          const config = await loadConfig();
          const containerId = message.payload.containerId.trim();
          const existing = config.targets.find(
            (target) => target.containerId === containerId,
          );
          const permissionStatus =
            existing?.permissionStatus === 'access_restricted'
              ? 'access_restricted'
              : 'authorization_required';
          const target: AuthorizedSocialTarget = {
            source: 'zalo',
            containerId,
            containerType: 'group',
            displayName: message.payload.displayName.trim(),
            enabled: message.payload.enabled,
            scopeVerified: false,
            preferredMethod: 'dom',
            permissionStatus,
            collectionStatus: message.payload.enabled ? permissionStatus : 'disabled',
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
        case 'zalo.remove_target': {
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
            code: 'ZALO_HANDLER_ERROR',
            category: 'INTERNAL_ERROR',
            message:
              error instanceof Error
                ? error.message
                : 'Unexpected Zalo runtime error.',
            sourceId: 'zalo',
            retryable: false,
          });
      return createErrorResponse(lastError);
    }
  };
};
