import { financialRecordSchema } from '@/core/contracts';
import { createStructuredError, createValidationError } from '@/core/errors';
import { SourceRegistry, SourceRegistryError } from '@/collectors/registry';
import {
  APP_COLLECTION_MODE,
  APP_ENVIRONMENT,
  APP_NAME,
  APP_VERSION,
  MOCK_DEFAULT_SCOPE_ID,
  MOCK_SOURCE_ID,
} from '@/shared/constants/app';
import {
  createErrorResponse,
  createSuccessResponse,
  isTrustedExtensionSender,
  runtimeMessageSchema,
  type ListSourcesData,
  type MessageResponse,
  type MessageSenderInfo,
  type MockCollectionData,
  type SystemStatusData,
} from '../messaging';

export type AnyMessageResponse = MessageResponse<
  SystemStatusData | ListSourcesData | MockCollectionData
>;

export interface MessageRouterDependencies {
  readonly registry: SourceRegistry;
  readonly extensionId: string | undefined;
  readonly now?: () => string;
}

export const createMessageRouter = (deps: MessageRouterDependencies) => {
  const getNow = deps.now ?? (() => new Date().toISOString());

  return async (
    rawMessage: unknown,
    sender: MessageSenderInfo,
  ): Promise<AnyMessageResponse> => {
    if (!isTrustedExtensionSender(sender, deps.extensionId)) {
      return createErrorResponse(
        createStructuredError({
          code: 'UNAUTHORIZED_SENDER',
          category: 'PERMISSION_DENIED',
          message: 'Untrusted message sender rejected.',
          retryable: false,
        }),
      );
    }

    const parsedMessage = runtimeMessageSchema.safeParse(rawMessage);
    if (!parsedMessage.success) {
      return createErrorResponse(
        createValidationError('Invalid runtime message.', parsedMessage.error),
      );
    }

    const message = parsedMessage.data;

    try {
      switch (message.type) {
        case 'system.get_status': {
          const data: SystemStatusData = {
            name: APP_NAME,
            version: APP_VERSION,
            environment: APP_ENVIRONMENT,
            collectionMode: APP_COLLECTION_MODE,
            status: 'idle',
            registeredSourceCount: deps.registry.list().length,
            checkedAt: getNow(),
          };
          return createSuccessResponse(data);
        }

        case 'sources.list': {
          const sources = await deps.registry.listDescriptors();
          const data: ListSourcesData = { sources: [...sources] };
          return createSuccessResponse(data);
        }

        case 'collection.mock_run': {
          const adapter = deps.registry.resolve(MOCK_SOURCE_ID);
          const controller = new AbortController();
          const page = await adapter.collect({
            scopeId: MOCK_DEFAULT_SCOPE_ID,
            checkpoint: null,
            cursor: null,
            limit: message.payload?.limit ?? null,
            mode: 'initial',
            signal: controller.signal,
          });
          const records = page.rawRecords.map((rawRecord) =>
            financialRecordSchema.parse(adapter.normalize(rawRecord)),
          );
          const data: MockCollectionData = {
            sourceId: adapter.id,
            scopeId: MOCK_DEFAULT_SCOPE_ID,
            collectedAt: getNow(),
            isMock: true,
            count: records.length,
            records,
          };
          return createSuccessResponse(data);
        }
      }
    } catch (error) {
      if (error instanceof SourceRegistryError) {
        return createErrorResponse(error.details);
      }
      if (error instanceof DOMException && error.name === 'AbortError') {
        return createErrorResponse(
          createStructuredError({
            code: 'COLLECTION_CANCELLED',
            category: 'CANCELLED',
            message: 'Collection was cancelled.',
            retryable: false,
          }),
        );
      }
      const messageText =
        error instanceof Error
          ? error.message
          : 'Unexpected internal error while handling runtime message.';
      return createErrorResponse(
        createStructuredError({
          code: 'INTERNAL_HANDLER_ERROR',
          category: 'INTERNAL_ERROR',
          message: messageText,
          retryable: false,
        }),
      );
    }
  };
};
