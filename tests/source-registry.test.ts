import { describe, expect, it } from 'vitest';
import { MockSourceAdapter } from '@/collectors/adapters/mock';
import { SourceRegistry, SourceRegistryError } from '@/collectors/registry';

describe('SourceRegistry', () => {
  it('registers, resolves, lists, and exposes capabilities', async () => {
    const registry = new SourceRegistry();
    const mockAdapter = new MockSourceAdapter();

    registry.register(mockAdapter);

    expect(registry.has('mock')).toBe(true);
    expect(registry.resolve('mock')).toBe(mockAdapter);
    expect(registry.list()).toHaveLength(1);
    expect(registry.getCapabilities('mock').strategies).toEqual(['mock']);

    const descriptors = await registry.listDescriptors();
    expect(descriptors).toHaveLength(1);
    expect(descriptors[0]?.id).toBe('mock');
    expect(descriptors[0]?.status).toBe('idle');
  });

  it('rejects duplicate source registration', () => {
    const registry = new SourceRegistry();
    registry.register(new MockSourceAdapter());

    expect(() => registry.register(new MockSourceAdapter())).toThrowError(
      SourceRegistryError,
    );
  });

  it('throws structured error when resolving an unknown source', () => {
    const registry = new SourceRegistry();

    try {
      registry.resolve('cafef');
      expect.fail('Expected SourceRegistryError to be thrown.');
    } catch (error) {
      expect(error).toBeInstanceOf(SourceRegistryError);
      if (error instanceof SourceRegistryError) {
        expect(error.details.code).toBe('SOURCE_NOT_FOUND');
        expect(error.details.category).toBe('SOURCE_UNAVAILABLE');
        expect(error.details.sourceId).toBe('cafef');
      }
    }
  });
});
