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

const DEFAULT_ZALO_CONFIG: ZaloConfigPersisted = {
  enabled: false,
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
  let hydrated = false;

  const loadConfig = async (): Promise<ZaloConfigPersisted> => {
    await deps.ensureDatabaseReady();
    const config = await deps.settingsRepository.getOrDefault(
      ZALO_CONFIG_STORAGE_KEY,
      zaloConfigPersistedSchema,
      DEFAULT_ZALO_CONFIG,
    );
    if (!hydrated) {
      for (const target of config.targets) {
        deps.targetRegistry.register(target);
      }
      hydrated = true;
    }
    return config;
  };

  const saveConfig = async (config: ZaloConfigPersisted): Promise<void> => {
    await deps.settingsRepository.set(ZALO_CONFIG_STORAGE_KEY, config);
  };

  const buildStatus = async (): Promise<ZaloStatusData> => {
    const config = await loadConfig();
    const recordCount = await deps.recordRepository.count('zalo');
    return {
      enabled: config.enabled,
      officialApiStatus: 'unavailable',
      domParserStatus: 'unverified',
      targets: config.targets,
      recordCount,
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
          const existing = deps.targetRegistry.get('zalo', containerId);
          deps.targetRegistry.register({
            source: 'zalo',
            containerId,
            containerType: 'group',
            displayName: message.payload.displayName.trim(),
            enabled: message.payload.enabled,
            preferredMethod: 'dom',
            permissionStatus:
              existing?.permissionStatus ?? 'authorized',
            collectionStatus: message.payload.enabled ? 'ready' : 'disabled',
          });
          await saveConfig({
            ...config,
            targets: [...deps.targetRegistry.list('zalo')],
          });
          return createSuccessResponse(await buildStatus());
        }
        case 'zalo.remove_target': {
          const config = await loadConfig();
          const targetId = message.payload.containerId.trim();
          const remaining = deps.targetRegistry
            .list('zalo')
            .filter((item) => item.containerId !== targetId);
          await saveConfig({ ...config, targets: remaining });
          const remainingIds = new Set(remaining.map((item) => item.containerId));
          for (const target of deps.targetRegistry.list('zalo')) {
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
