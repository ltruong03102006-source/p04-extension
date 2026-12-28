import { describe, expect, it } from 'vitest';
import { MockSourceAdapter } from '@/collectors/adapters/mock';
import { SourceRegistry } from '@/collectors/registry';
import { createMessageRouter } from '@/infrastructure/browser/background-handlers';
import {
  listSourcesDataSchema,
  mockCollectionDataSchema,
  systemStatusDataSchema,
} from '@/infrastructure/messaging';

const TEST_EXTENSION_ID = 'test-extension-id';

const createTestRouter = () => {
  const registry = new SourceRegistry();
  registry.register(new MockSourceAdapter());
  return createMessageRouter({
    registry,
    extensionId: TEST_EXTENSION_ID,
    now: () => '2026-01-15T10:00:00Z',
  });
};

describe('Runtime messaging router', () => {
  it('handles system.get_status', async () => {
    const route = createTestRouter();
    const response = await route(
      { type: 'system.get_status' },
      { id: TEST_EXTENSION_ID },
    );

    expect(response.ok).toBe(true);
    if (response.ok) {
      const parsed = systemStatusDataSchema.parse(response.data);
      expect(parsed.collectionMode).toBe('mock');
      expect(parsed.environment).toBe('local');
      expect(parsed.registeredSourceCount).toBe(1);
    }
  });

  it('handles sources.list', async () => {
    const route = createTestRouter();
    const response = await route(
      { type: 'sources.list' },
      { id: TEST_EXTENSION_ID },
    );

    expect(response.ok).toBe(true);
    if (response.ok) {
      const parsed = listSourcesDataSchema.parse(response.data);
      expect(parsed.sources).toHaveLength(1);
      expect(parsed.sources[0]?.id).toBe('mock');
    }
  });

  it('handles collection.mock_run and honors limit', async () => {
    const route = createTestRouter();
    const response = await route(
      { type: 'collection.mock_run', payload: { limit: 3 } },
      { id: TEST_EXTENSION_ID },
    );

    expect(response.ok).toBe(true);
    if (response.ok) {
      const parsed = mockCollectionDataSchema.parse(response.data);
      expect(parsed.isMock).toBe(true);
      expect(parsed.count).toBe(3);
      expect(parsed.records).toHaveLength(3);
    }
  });

  it('rejects unknown message type and invalid payload', async () => {
    const route = createTestRouter();

    const unknownResponse = await route(
      { type: 'unknown.action' },
      { id: TEST_EXTENSION_ID },
    );
    expect(unknownResponse.ok).toBe(false);
    if (!unknownResponse.ok) {
      expect(unknownResponse.error.category).toBe('VALIDATION_ERROR');
    }

    const invalidPayloadResponse = await route(
      { type: 'collection.mock_run', payload: { limit: -5 } },
      { id: TEST_EXTENSION_ID },
    );
    expect(invalidPayloadResponse.ok).toBe(false);
    if (!invalidPayloadResponse.ok) {
      expect(invalidPayloadResponse.error.category).toBe('VALIDATION_ERROR');
    }
  });

  it('rejects unauthorized sender from external origin or webpage tab', async () => {
    const route = createTestRouter();

    const wrongExtension = await route(
      { type: 'system.get_status' },
      { id: 'other-extension-id' },
    );
    expect(wrongExtension.ok).toBe(false);
    if (!wrongExtension.ok) {
      expect(wrongExtension.error.category).toBe('PERMISSION_DENIED');
    }

    const webTabSender = await route(
      { type: 'collection.mock_run' },
      {
        id: TEST_EXTENSION_ID,
        tab: { id: 10 },
        url: 'https://example.com/untrusted',
      },
    );
    expect(webTabSender.ok).toBe(false);
    if (!webTabSender.ok) {
      expect(webTabSender.error.category).toBe('PERMISSION_DENIED');
    }
  });
});
