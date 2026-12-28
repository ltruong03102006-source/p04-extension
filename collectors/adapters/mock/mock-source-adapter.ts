import {
  RECORD_SCHEMA_VERSION,
  financialRecordSchema,
  type FinancialRecord,
  type RawSourceRecord,
} from '@/core/contracts';
import { createValidationError } from '@/core/errors';
import { MOCK_SOURCE_ID } from '@/shared/constants/app';
import type {
  CollectionContext,
  CollectionPageResult,
  SourceAdapter,
  SourceCapabilities,
  SourceHealth,
} from '../../contracts';
import { MOCK_FIXTURE_RECORDS, mockRawPayloadSchema } from './fixtures';

const MOCK_HEALTH_CHECKED_AT = '2026-01-15T10:00:00Z';

export class MockSourceAdapter implements SourceAdapter {
  readonly id = MOCK_SOURCE_ID;
  readonly name = 'Mock Source Adapter';
  readonly capabilities: SourceCapabilities = {
    strategies: ['mock'],
    contentTypes: ['news', 'post', 'comment'],
    supportsInitial: true,
    supportsIncremental: true,
    supportsCatchUp: false,
    supportsPagination: false,
    supportsDiscovery: false,
    supportsDetailFetch: false,
  };

  async getHealth(): Promise<SourceHealth> {
    return {
      status: 'idle',
      checkedAt: MOCK_HEALTH_CHECKED_AT,
      message: 'Deterministic mock fixtures ready. No network access used.',
    };
  }

  async collect(context: CollectionContext): Promise<CollectionPageResult> {
    if (context.signal.aborted) {
      throw new DOMException('Mock collection cancelled.', 'AbortError');
    }

    const limit =
      context.limit !== null && context.limit >= 0
        ? context.limit
        : MOCK_FIXTURE_RECORDS.length;
    const rawRecords = MOCK_FIXTURE_RECORDS.slice(0, limit).map((record) => ({
      ...record,
      scopeId: context.scopeId,
      collectionMode: context.mode,
      reference: {
        ...record.reference,
        scopeId: context.scopeId,
      },
    }));

    return {
      rawRecords,
      nextCursor: null,
      hasMore: false,
    };
  }

  normalize(rawRecord: RawSourceRecord): FinancialRecord {
    const parsedPayload = mockRawPayloadSchema.safeParse(rawRecord.rawPayload);
    if (!parsedPayload.success) {
      const error = createValidationError(
        'Invalid mock raw payload.',
        parsedPayload.error,
        this.id,
      );
      throw new Error(error.message);
    }

    const payload = parsedPayload.data;
    const deterministicMockId = `${this.id}:${payload.type}:${rawRecord.scopeId}:${payload.externalId}`;

    return financialRecordSchema.parse({
      schemaVersion: RECORD_SCHEMA_VERSION,
      id: deterministicMockId,
      sourceId: this.id,
      externalId: payload.externalId,
      type: payload.type,
      title: payload.title,
      content: payload.content,
      canonicalUrl: payload.canonicalUrl,
      author: payload.author,
      parentId: payload.parentId,
      publishedAt: payload.publishedAt,
      sourceUpdatedAt: payload.sourceUpdatedAt,
      firstCollectedAt: rawRecord.collectedAt,
      lastCollectedAt: rawRecord.collectedAt,
      contentHash: payload.contentHashHint,
      version: payload.versionHint,
      metadata: {
        isMock: true,
        fixtureKey: payload.fixtureKey,
        fixtureVariant: payload.fixtureVariant,
        scopeId: rawRecord.scopeId,
        revision: payload.revision,
      },
    });
  }
}
