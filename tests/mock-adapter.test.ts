import { describe, expect, it, vi } from 'vitest';
import { financialRecordSchema } from '@/core/contracts';
import { MockSourceAdapter } from '@/collectors/adapters/mock';
import { MOCK_DEFAULT_SCOPE_ID } from '@/shared/constants/app';

describe('MockSourceAdapter', () => {
  it('returns deterministic mock fixtures matching FinancialRecord schema without network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const adapter = new MockSourceAdapter();
    const controller = new AbortController();

    const firstPage = await adapter.collect({
      scopeId: MOCK_DEFAULT_SCOPE_ID,
      checkpoint: null,
      cursor: null,
      limit: null,
      mode: 'initial',
      signal: controller.signal,
    });
    const secondPage = await adapter.collect({
      scopeId: MOCK_DEFAULT_SCOPE_ID,
      checkpoint: null,
      cursor: null,
      limit: null,
      mode: 'initial',
      signal: controller.signal,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    expect(firstPage.rawRecords.length).toBe(8);
    expect(firstPage.hasMore).toBe(false);
    expect(firstPage.nextCursor).toBeNull();

    const firstNormalized = firstPage.rawRecords.map((raw) =>
      financialRecordSchema.parse(adapter.normalize(raw)),
    );
    const secondNormalized = secondPage.rawRecords.map((raw) =>
      financialRecordSchema.parse(adapter.normalize(raw)),
    );

    expect(firstNormalized).toEqual(secondNormalized);

    const newsCount = firstNormalized.filter((r) => r.type === 'news').length;
    const postCount = firstNormalized.filter((r) => r.type === 'post').length;
    const commentCount = firstNormalized.filter(
      (r) => r.type === 'comment',
    ).length;

    expect(newsCount).toBe(4);
    expect(postCount).toBe(2);
    expect(commentCount).toBe(2);
    expect(
      firstNormalized.every((r) => r.canonicalUrl?.startsWith('https://example.com/')),
    ).toBe(true);
    expect(firstNormalized.every((r) => r.metadata['isMock'] === true)).toBe(true);
  });

  it('preserves identity for duplicate and updated fixtures', async () => {
    const adapter = new MockSourceAdapter();
    const page = await adapter.collect({
      scopeId: MOCK_DEFAULT_SCOPE_ID,
      checkpoint: null,
      cursor: null,
      limit: null,
      mode: 'initial',
      signal: new AbortController().signal,
    });
    const records = page.rawRecords.map((raw) => adapter.normalize(raw));

    const duplicatePair = records.filter((r) => r.externalId === 'mock-news-001');
    expect(duplicatePair).toHaveLength(2);
    expect(duplicatePair[0]?.id).toBe(duplicatePair[1]?.id);
    expect(duplicatePair[0]?.contentHash).toBe(duplicatePair[1]?.contentHash);

    const updatedPair = records.filter((r) => r.externalId === 'mock-news-002');
    expect(updatedPair).toHaveLength(2);
    expect(updatedPair[0]?.id).toBe(updatedPair[1]?.id);
    expect(updatedPair[0]?.contentHash).not.toBe(updatedPair[1]?.contentHash);
    expect(updatedPair[1]?.version).toBeGreaterThan(
      updatedPair[0]?.version ?? 0,
    );
  });

  it('respects AbortSignal cancellation', async () => {
    const adapter = new MockSourceAdapter();
    const controller = new AbortController();
    controller.abort();

    await expect(
      adapter.collect({
        scopeId: MOCK_DEFAULT_SCOPE_ID,
        checkpoint: null,
        cursor: null,
        limit: null,
        mode: 'initial',
        signal: controller.signal,
      }),
    ).rejects.toThrow(/cancelled/i);
  });
});
