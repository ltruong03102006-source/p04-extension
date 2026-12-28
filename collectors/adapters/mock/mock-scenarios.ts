import { z } from 'zod';
import type { ContentType, Author } from '@/core/contracts';
import type { JsonObject } from '@/core/validation';
import { MOCK_SOURCE_ID } from '@/shared/constants/app';

export const mockScenarioSchema = z.enum([
  'initial',
  'duplicate',
  'additional',
  'updated',
]);

export type MockScenario = z.infer<typeof mockScenarioSchema>;

export interface MockScenarioRecordInput {
  readonly sourceId: string;
  readonly externalId: string | null;
  readonly identityScope: string | null;
  readonly type: ContentType;
  readonly title: string | null;
  readonly content: string | null;
  readonly canonicalUrl: string | null;
  readonly author: Author | null;
  readonly parentId: string | null;
  readonly publishedAt: string | null;
  readonly sourceUpdatedAt: string | null;
  readonly collectedAt: string;
  readonly metadata: JsonObject;
  readonly stableContentMetadata: JsonObject;
}

const makeRecord = (overrides: {
  externalId: string;
  title: string | null;
  content: string;
  publishedAt: string;
  sourceUpdatedAt: string | null;
  collectedAt: string;
  type?: ContentType;
  parentId?: string | null;
  variant: string;
}): MockScenarioRecordInput => ({
  sourceId: MOCK_SOURCE_ID,
  externalId: overrides.externalId,
  identityScope: null,
  type: overrides.type ?? 'news',
  title: overrides.title,
  content: overrides.content,
  canonicalUrl: `https://example.com/mock/records/${overrides.externalId}`,
  author: {
    externalId: 'mock-author-desk',
    displayName: 'Mock Financial Desk',
    profileUrl: 'https://example.com/mock/authors/desk',
  },
  parentId: overrides.parentId ?? null,
  publishedAt: overrides.publishedAt,
  sourceUpdatedAt: overrides.sourceUpdatedAt,
  collectedAt: overrides.collectedAt,
  metadata: {
    isMock: true,
    scenarioVariant: overrides.variant,
  },
  stableContentMetadata: {
    isMock: true,
  },
});

export const buildMockScenarioRecords = (
  scenario: MockScenario,
  collectedAt: string,
): readonly MockScenarioRecordInput[] => {
  const recordA = makeRecord({
    externalId: 'mock-record-a',
    title:
      scenario === 'updated'
        ? '[MOCK] Scenario Record A (Revised)'
        : '[MOCK] Scenario Record A',
    content:
      scenario === 'updated'
        ? '[MOCK DATA] Updated content for Record A retaining identical record ID.'
        : '[MOCK DATA] Initial content for Record A.',
    publishedAt: '2026-01-15T08:00:00Z',
    sourceUpdatedAt: scenario === 'updated' ? '2026-01-15T11:00:00Z' : null,
    collectedAt,
    variant: scenario === 'updated' ? 'updated' : 'original',
  });

  const recordB = makeRecord({
    externalId: 'mock-record-b',
    title: '[MOCK] Scenario Record B',
    content: '[MOCK DATA] Initial content for Record B.',
    publishedAt: '2026-01-15T08:10:00Z',
    sourceUpdatedAt: null,
    collectedAt,
    type: 'post',
    variant: 'original',
  });

  const recordC = makeRecord({
    externalId: 'mock-record-c',
    title: null,
    content: '[MOCK DATA] Initial comment content for Record C.',
    publishedAt: '2026-01-15T08:20:00Z',
    sourceUpdatedAt: null,
    collectedAt,
    type: 'comment',
    parentId: 'mock-record-b',
    variant: 'original',
  });

  if (scenario === 'initial' || scenario === 'duplicate') {
    return [recordA, recordB, recordC];
  }

  const recordD = makeRecord({
    externalId: 'mock-record-d',
    title: '[MOCK] Scenario Record D',
    content: '[MOCK DATA] Additional record introduced after initial load.',
    publishedAt: '2026-01-15T08:30:00Z',
    sourceUpdatedAt: null,
    collectedAt,
    variant: 'additional',
  });

  return [recordA, recordB, recordC, recordD];
};
