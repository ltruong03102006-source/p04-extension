import { createStructuredError, type StructuredError } from '@/core/errors';
import type {
  SourceAdapter,
  SourceCapabilities,
  SourceDescriptor,
} from '../contracts';

export class SourceRegistryError extends Error {
  readonly details: StructuredError;

  constructor(details: StructuredError) {
    super(details.message);
    this.name = 'SourceRegistryError';
    this.details = details;
  }
}

export class SourceRegistry {
  private readonly adapters = new Map<string, SourceAdapter>();

  register(adapter: SourceAdapter): void {
    if (this.adapters.has(adapter.id)) {
      throw new SourceRegistryError(
        createStructuredError({
          code: 'SOURCE_ALREADY_REGISTERED',
          category: 'VALIDATION_ERROR',
          message: `Source adapter "${adapter.id}" is already registered.`,
          sourceId: adapter.id,
          retryable: false,
        }),
      );
    }
    this.adapters.set(adapter.id, adapter);
  }

  has(sourceId: string): boolean {
    return this.adapters.has(sourceId);
  }

  resolve(sourceId: string): SourceAdapter {
    const adapter = this.adapters.get(sourceId);
    if (!adapter) {
      throw new SourceRegistryError(
        createStructuredError({
          code: 'SOURCE_NOT_FOUND',
          category: 'SOURCE_UNAVAILABLE',
          message: `Source adapter "${sourceId}" is not registered.`,
          sourceId,
          retryable: false,
        }),
      );
    }
    return adapter;
  }

  getCapabilities(sourceId: string): SourceCapabilities {
    return this.resolve(sourceId).capabilities;
  }

  list(): readonly SourceAdapter[] {
    return Array.from(this.adapters.values());
  }

  async listDescriptors(): Promise<readonly SourceDescriptor[]> {
    const adapters = this.list();
    return Promise.all(
      adapters.map(async (adapter) => {
        const health = await adapter.getHealth();
        return {
          id: adapter.id,
          name: adapter.name,
          capabilities: adapter.capabilities,
          status: health.status,
          healthMessage: health.message,
        };
      }),
    );
  }
}
