import { describe, expect, it } from 'vitest';
import {
  CHECKPOINT_SCHEMA_VERSION,
  RECORD_SCHEMA_VERSION,
  collectionCheckpointSchema,
  financialRecordSchema,
  rawSourceRecordSchema,
  sourceItemReferenceSchema,
  type FinancialRecord,
} from '@/core/contracts';
import {
  COLLECTION_EVENT_SCHEMA_VERSION,
  collectionEventSchema,
  systemEventSchema,
} from '@/core/events';
import {
  DELIVERY_BATCH_SCHEMA_VERSION,
  deliveryBatchSchema,
  deliveryResultSchema,
} from '@/delivery/contracts';

const createValidRecord = (): FinancialRecord => ({
  schemaVersion: RECORD_SCHEMA_VERSION,
  id: 'mock:news:mock-default:mock-news-001',
  sourceId: 'mock',
  externalId: 'mock-news-001',
  type: 'news',
  title: 'Example title',
  content: 'Example body',
  canonicalUrl: 'https://example.com/news/001',
  author: {
    externalId: 'author-1',
    displayName: 'Mock Author',
    profileUrl: 'https://example.com/authors/1',
  },
  parentId: null,
  publishedAt: '2026-01-15T08:00:00Z',
  sourceUpdatedAt: null,
  firstCollectedAt: '2026-01-15T10:00:00Z',
  lastCollectedAt: '2026-01-15T10:00:00Z',
  contentHash: 'mock-hash-001',
  version: 1,
  metadata: {
    isMock: true,
    tags: ['example'],
    nested: { count: 2 },
  },
});

describe('Domain contract validation', () => {
  it('accepts a valid FinancialRecord', () => {
    const result = financialRecordSchema.safeParse(createValidRecord());
    expect(result.success).toBe(true);
  });

  it('accepts nullable optional domain fields', () => {
    const record: FinancialRecord = {
      ...createValidRecord(),
      externalId: null,
      title: null,
      content: null,
      canonicalUrl: null,
      author: null,
      parentId: null,
      publishedAt: null,
      sourceUpdatedAt: null,
    };
    expect(financialRecordSchema.safeParse(record).success).toBe(true);
  });

  it('rejects missing required fields', () => {
    const partial = {
      id: 'mock:news:mock-default:mock-news-001',
      sourceId: 'mock',
    };
    expect(financialRecordSchema.safeParse(partial).success).toBe(false);
  });

  it('rejects invalid content type', () => {
    const invalid = {
      ...createValidRecord(),
      type: 'unsupported_type',
    };
    expect(financialRecordSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects invalid or non-UTC timestamps', () => {
    expect(
      financialRecordSchema.safeParse({
        ...createValidRecord(),
        firstCollectedAt: '2026-01-15T10:00:00+07:00',
      }).success,
    ).toBe(false);

    expect(
      financialRecordSchema.safeParse({
        ...createValidRecord(),
        publishedAt: '2026-02-31T08:00:00Z',
      }).success,
    ).toBe(false);
  });

  it('rejects invalid schemaVersion and record version', () => {
    expect(
      financialRecordSchema.safeParse({
        ...createValidRecord(),
        schemaVersion: 0,
      }).success,
    ).toBe(false);

    expect(
      financialRecordSchema.safeParse({
        ...createValidRecord(),
        version: -1,
      }).success,
    ).toBe(false);
  });

  it('rejects non-JSON-safe metadata values', () => {
    expect(
      financialRecordSchema.safeParse({
        ...createValidRecord(),
        metadata: { badDate: new Date() },
      }).success,
    ).toBe(false);

    expect(
      financialRecordSchema.safeParse({
        ...createValidRecord(),
        metadata: { badNumber: Number.NaN },
      }).success,
    ).toBe(false);

    expect(
      financialRecordSchema.safeParse({
        ...createValidRecord(),
        metadata: { badInfinity: Number.POSITIVE_INFINITY },
      }).success,
    ).toBe(false);
  });

  it('rejects sensitive unexpected fields on Author', () => {
    expect(
      financialRecordSchema.safeParse({
        ...createValidRecord(),
        author: {
          externalId: 'a1',
          displayName: 'Name',
          profileUrl: null,
          accessToken: 'secret',
        },
      }).success,
    ).toBe(false);
  });

  it('validates SourceItemReference and RawSourceRecord', () => {
    const reference = {
      sourceId: 'mock',
      scopeId: 'mock-default',
      externalId: 'mock-news-001',
      type: 'news',
      canonicalUrl: 'https://example.com/news/001',
      publishedAt: '2026-01-15T08:00:00Z',
      sourceUpdatedAt: null,
      revision: 'r1',
    };
    expect(sourceItemReferenceSchema.safeParse(reference).success).toBe(true);
    expect(
      rawSourceRecordSchema.safeParse({
        sourceId: 'mock',
        scopeId: 'mock-default',
        collectedAt: '2026-01-15T10:00:00Z',
        collectionMode: 'initial',
        reference,
        rawPayload: { title: 'Raw mock title' },
      }).success,
    ).toBe(true);
  });

  it('validates CollectionCheckpoint', () => {
    expect(
      collectionCheckpointSchema.safeParse({
        schemaVersion: CHECKPOINT_SCHEMA_VERSION,
        sourceId: 'mock',
        scopeId: 'mock-default',
        cursor: null,
        highWatermark: '2026-01-15T08:00:00Z',
        lastSeenExternalId: 'mock-news-001',
        lastSuccessfulCollectedAt: '2026-01-15T10:00:00Z',
      }).success,
    ).toBe(true);
  });

  it('rejects CollectionEvent with mismatched recordId or recordVersion', () => {
    const record = createValidRecord();
    expect(
      collectionEventSchema.safeParse({
        eventId: 'evt-1',
        schemaVersion: COLLECTION_EVENT_SCHEMA_VERSION,
        eventType: 'record.created',
        recordId: 'wrong-id',
        recordVersion: 1,
        occurredAt: '2026-01-15T10:00:00Z',
        payload: record,
      }).success,
    ).toBe(false);

    expect(
      collectionEventSchema.safeParse({
        eventId: 'evt-2',
        schemaVersion: COLLECTION_EVENT_SCHEMA_VERSION,
        eventType: 'record.updated',
        recordId: record.id,
        recordVersion: 2,
        occurredAt: '2026-01-15T10:00:00Z',
        payload: record,
      }).success,
    ).toBe(false);
  });

  it('validates DeliveryBatch recordCount matches events length', () => {
    const record = createValidRecord();
    const validEvent = {
      eventId: 'evt-1',
      schemaVersion: COLLECTION_EVENT_SCHEMA_VERSION,
      eventType: 'record.created' as const,
      recordId: record.id,
      recordVersion: record.version,
      occurredAt: '2026-01-15T10:00:00Z',
      payload: record,
    };

    expect(
      deliveryBatchSchema.safeParse({
        schemaVersion: DELIVERY_BATCH_SCHEMA_VERSION,
        batchId: 'batch-1',
        createdAt: '2026-01-15T10:01:00Z',
        recordCount: 1,
        events: [validEvent],
      }).success,
    ).toBe(true);

    expect(
      deliveryBatchSchema.safeParse({
        schemaVersion: DELIVERY_BATCH_SCHEMA_VERSION,
        batchId: 'batch-1',
        createdAt: '2026-01-15T10:01:00Z',
        recordCount: 2,
        events: [validEvent],
      }).success,
    ).toBe(false);
  });

  it('supports partial delivery in DeliveryResult and typed SystemEvents', () => {
    expect(
      deliveryResultSchema.safeParse({
        sinkId: 'backend-api',
        batchId: 'batch-1',
        status: 'failed',
        acceptedEventIds: ['evt-1'],
        rejectedEventIds: ['evt-2'],
        retryableFailures: [
          {
            eventId: 'evt-2',
            error: {
              code: 'TEMP_UNAVAILABLE',
              category: 'DELIVERY_ERROR',
              message: 'Temporary failure',
              sourceId: null,
              retryable: true,
              context: {},
            },
          },
        ],
        nonRetryableFailures: [],
        error: null,
      }).success,
    ).toBe(true);

    expect(
      systemEventSchema.safeParse({
        eventType: 'source.status_changed',
        occurredAt: '2026-01-15T10:00:00Z',
        payload: {
          sourceId: 'mock',
          previousStatus: 'idle',
          nextStatus: 'collecting',
        },
      }).success,
    ).toBe(true);
  });
});
